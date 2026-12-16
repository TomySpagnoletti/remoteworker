import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { expect, request, test, type APIResponse, type BrowserContext, type Page, type Response } from "@playwright/test"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { E2E_PASSWORD, E2E_TAILSCALE_LOGIN } from "../support/e2e"
import { certificate } from "../support/certificate"
import { FIXTURE_DIR, FIXTURE_TAILNET, FIXTURE_TAILSCALE_DOWN, SCREENSHOT_PORT } from "../support/fixture/paths"
import { cspViolations, login, shoot, trackCspViolations, VIEWPORTS } from "../support/fixture/shoot"
import { tailscaleName } from "../support/fixture/world"
import { framingProblems } from "../support/framing"
import { headerValues, sessionCookie } from "../support/http"
import { forwardWithIdentity } from "../support/identity-proxy-server.mjs"
import { SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/session"
import { TAILNET_DOMAIN_MAX_AGE_MS } from "@/lib/site"
import { vncSocketSource } from "@/lib/worker/commands"

const IMAGE = "/_next/image?url=%2Fapple-icon.png&w=64&q=75"

const markDocument = (page: Page) => page.evaluate(() => Object.defineProperty(window, "sameDocument", { value: true }))
const sameDocument = (page: Page) => page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument === true)

const policies = async (response: Response | null) => headerValues(await response!.headersArray(), "content-security-policy")

async function expectFramingForbidden(response: Response | APIResponse, status: number, label: string) {
  expect(response.status(), label).toBe(status)
  expect(framingProblems(await response.headersArray()), label).toEqual([])
}

async function expectSession(context: BrowserContext) {
  const cookies = await context.cookies()
  expect(cookies.map((cookie) => cookie.name)).not.toContain("admin_session")
  const session = cookies.find((cookie) => cookie.name === SESSION_COOKIE)!
  expect(session).toMatchObject({ domain: "127.0.0.1", path: "/", secure: true, httpOnly: true, sameSite: "Strict" })
  expect(session.expires - Date.now() / 1000).toBeGreaterThan(SESSION_TTL_SECONDS - 60)
}

async function logout(page: Page) {
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitem", { name: fr.nav.logout }).click()
  await expect(page.getByLabel(fr.login.password)).toBeVisible()
  expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain(SESSION_COOKIE)
}

test("answers the image endpoint only through the identity and the session, like every page", async ({ page }) => {
  const direct = await request.newContext({ baseURL: `http://127.0.0.1:${SCREENSHOT_PORT}` })
  expect((await direct.get(IMAGE, { maxRedirects: 0 })).status()).toBe(403)
  await direct.dispose()
  expect((await page.request.get(IMAGE, { maxRedirects: 0 })).status()).toBe(307)
})

test("forbids framing on every kind of response, through the proxy and on the routes it skips", async ({ page }) => {
  const direct = await request.newContext({ baseURL: `http://127.0.0.1:${SCREENSHOT_PORT}` })
  await expectFramingForbidden(await direct.get("/login"), 403, "403 without identity")
  await direct.dispose()
  await expectFramingForbidden(await page.request.get("/", { maxRedirects: 0 }), 307, "redirect to the login page")
  await expectFramingForbidden(await page.request.get("/api/jobs/00000000-0000-4000-8000-000000000000"), 401, "API without a session")
  await expectFramingForbidden(await page.request.get("/api/files/alpha?path=%2Fetc%2Fworker%2Frepo"), 401, "file transfer without a session")
  await expectFramingForbidden((await page.goto("/login"))!, 200, "login page")
  const script = await page.locator('script[src^="/_next/static/"]').first().getAttribute("src")
  await expectFramingForbidden(await page.request.get(script!), 200, "static asset")
  await expectFramingForbidden(await page.request.get("/icon.svg"), 200, "app icon")
  await login(page)
  const session = await sessionCookie(page.context())
  for (const [path, status, label] of [
    ["/projects/alpha", 200, "page"],
    ["/api/jobs/00000000-0000-4000-8000-000000000000", 404, "API"],
    ["/api/files/alpha?path=%2Fetc%2Fworker%2Frepo", 200, "file download"],
    ["/api/files/alpha?path=%2Fno%2Fsuch%2Ffile", 404, "missing file download"],
  ] as const)
    await expectFramingForbidden(await page.request.get(path, { headers: session, maxRedirects: 0 }), status, `${label} with a session`)
  const missing = (await page.goto("/projects/no-such-project"))!
  await expect(page.getByRole("heading", { level: 1, name: fr.notFound.title })).toBeVisible()
  expect(framingProblems(await missing.headersArray()), "not-found page").toEqual([])
})

test("sends a single content security policy, with a fresh nonce, the login page already allowing the VNC bridge of the tailnet", async ({ page }) => {
  const [first, second] = [await policies(await page.goto("/login")), await policies(await page.goto("/login"))]
  expect(first).toHaveLength(1)
  expect(first[0]).toContain("default-src 'self'")
  expect(first[0]).toContain(`connect-src 'self' ${vncSocketSource(FIXTURE_TAILNET)};`)
  expect(first[0].match(/'nonce-[^']+'/g)).toHaveLength(2)
  expect(first[0].match(/'nonce-[^']+'/)![0]).not.toBe(second[0].match(/'nonce-[^']+'/)![0])
})

test("opens the screen right after signing in, through client navigations only, with a real WebSocket the policy of the login document allows", async ({ page }) => {
  await trackCspViolations(page)
  await page.goto("/login")
  await markDocument(page)
  await page.getByLabel(fr.login.password).fill(E2E_PASSWORD)
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
  await page.getByTestId("project-alpha").getByRole("link", { name: "alpha", exact: true }).click()
  await page.getByTestId("tab-screen").click()
  await expect(page.getByTestId("screen-state")).toHaveAttribute("data-state", /failed|closed/)
  expect(await sameDocument(page)).toBe(true)
  expect(await cspViolations(page)).toEqual([])
  await page.evaluate(() => new WebSocket("wss://elsewhere.example:6080/"))
  await expect.poll(() => cspViolations(page)).toEqual([expect.stringMatching(/^connect-src wss:\/\/elsewhere\.example:6080\//)])
})

test("keeps the nonce of the document for injected styles across the server renders of the page", async ({ page }) => {
  await trackCspViolations(page)
  await login(page)
  await markDocument(page)
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: fr.locales.en }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(page.getByRole("heading", { level: 1, name: en.projects.title })).toBeVisible()
  await expect(page.getByRole("button", { name: en.nav.menu })).not.toHaveAttribute("aria-busy")
  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.theme.dark }).click()
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.theme.system }).click()
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
  expect(await sameDocument(page)).toBe(true)
  expect(await cspViolations(page)).toEqual([])
})

test.afterEach(() => rmSync(FIXTURE_TAILSCALE_DOWN, { force: true }))

test("states why the screen stays closed while the tailnet domain is unreadable, and asks for a reload when the page's policy predates its return", async ({ page, context }) => {
  test.setTimeout(240000)
  await login(page)
  writeFileSync(FIXTURE_TAILSCALE_DOWN, "")
  await expect.poll(async () => (await policies(await page.goto("/login")))[0], { timeout: TAILNET_DOMAIN_MAX_AGE_MS + 30000, intervals: [5000] }).toContain("connect-src 'self';")
  await shoot(context, "project-screen-tailnet-unreadable", async (shot) => {
    expect((await policies(await shot.goto("/projects/alpha?tab=screen")))[0]).toContain("connect-src 'self';")
    await expect(shot.getByRole("heading", { level: 1, name: "alpha" })).toBeVisible()
    await expect(shot.getByTestId("tailnet-domain-unreadable")).toBeVisible()
    await expect(shot.getByTestId("tailnet-domain-unreadable")).toContainText("tailscaled is not running")
    await expect(shot.getByTestId("screen-unavailable")).toHaveAttribute("data-state", "tailnet-domain-unreadable")
    await expect(shot.getByTestId("screen-unavailable")).toHaveText(fr.screen.tailnetDomainUnreadable)
    await expect(shot.getByTestId("project-header-tailscale")).toHaveText(`${fr.project.tailscale} ${fr.projects.none}`)
    await expect(shot.getByText("tailscaled is not running")).toHaveCount(1)
  })

  const shots = await Promise.all(
    Object.entries(VIEWPORTS).map(async ([viewport, size]) => {
      const shot = await context.newPage()
      await trackCspViolations(shot)
      await shot.setViewportSize(size)
      expect((await policies(await shot.goto("/projects/alpha?tab=overview")))[0]).toContain("connect-src 'self';")
      await markDocument(shot)
      return { viewport, shot }
    })
  )
  rmSync(FIXTURE_TAILSCALE_DOWN)
  for (const { viewport, shot } of shots) {
    await shot.getByTestId("tab-screen").click()
    const blocked = shot.getByTestId("screen-state")
    await expect(blocked).toHaveAttribute("data-state", "blocked")
    await expect(blocked).toHaveAttribute("role", "alert")
    await expect(blocked).toContainText(fr.screen.blocked)
    await expect(shot.getByRole("button", { name: fr.screen.reconnect })).toHaveCount(0)
    await expect(shot.getByTestId("vnc-frame")).toBeHidden()
    expect(await sameDocument(shot)).toBe(true)
    expect(await cspViolations(shot)).toEqual([expect.stringMatching(new RegExp(`^connect-src wss://${tailscaleName("alpha").replaceAll(".", "\\.")}:`))])
    await shot.screenshot({ path: join(import.meta.dirname, `../../test-results/screenshots/${viewport}-project-screen-blocked.png`), fullPage: true, animations: "disabled" })
    expect(await shot.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    const reloaded = shot.waitForResponse((response) => response.request().isNavigationRequest() && response.request().frame() === shot.mainFrame())
    await blocked.getByRole("button", { name: fr.screen.reload }).click()
    expect((await policies(await reloaded))[0]).toContain(`connect-src 'self' ${vncSocketSource(FIXTURE_TAILNET)};`)
    expect(await sameDocument(shot)).toBe(false)
    await expect(shot.getByTestId("screen-state")).toHaveAttribute("data-state", /failed|closed/)
    expect(await cspViolations(shot)).toEqual([])
    await shot.close()
  }
})

test("renders a missing path under the file transfers and the static assets as not found, never as a failed render", async ({ page }) => {
  await login(page)
  for (const path of ["/api/files/alpha/x", "/_next/static/missing.js"]) expect((await page.goto(path))!.status(), path).toBe(404)
})

test("keeps the __Host- session over the plain http of this harness and behind an HTTPS front like tailscale serve", async ({ page, browser }) => {
  await login(page)
  await expectSession(page.context())
  await logout(page)

  const dir = join(FIXTURE_DIR, "https-front")
  mkdirSync(dir)
  certificate(dir, "front", "localhost")
  const front = createServer({ key: readFileSync(join(dir, "front.key")), cert: readFileSync(join(dir, "front.crt")) }, forwardWithIdentity(SCREENSHOT_PORT, E2E_TAILSCALE_LOGIN))
  let context: BrowserContext | undefined
  try {
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve))
    context = await browser.newContext({ baseURL: `https://127.0.0.1:${(front.address() as AddressInfo).port}`, ignoreHTTPSErrors: true, locale: "fr-FR" })
    const secure = await context.newPage()
    await login(secure)
    await expectSession(context)
    await secure.goto("/projects/alpha")
    await expect(secure.getByRole("heading", { level: 1, name: "alpha" })).toBeVisible()
    await logout(secure)
  } finally {
    await context?.close()
    front.closeAllConnections()
    if (front.listening) await new Promise((resolve) => front.close(resolve))
  }
})
