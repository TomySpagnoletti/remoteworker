import { createHash, randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { request as httpRequest, type ClientRequest, type OutgoingHttpHeaders } from "node:http"
import { expect, test, type Page } from "@playwright/test"
import fr from "../../messages/fr.json" with { type: "json" }
import { sessionCookie } from "../support/http"
import { E2E_PASSWORD, E2E_PORT, E2E_TAILSCALE_LOGIN } from "../support/e2e"
import { testIncus } from "../support/incus"
import { routeRfb, stubBrowserOn, stubMissingBrowserUnits, stubTailscaleName, vncPassword } from "../support/screen-stub"
import { removeThrowaways, throwawayName, throwawayProject } from "../support/throwaway"
import { UPLOAD_AREA } from "@/lib/container-paths"
import { adminServices, adminServiceUrl, tailnetDomain, TEMPLATE_IMAGE } from "@/lib/site"
import { INSTRUCTION_FILES, PROJECT_PROFILES, REPO_PATH_FILE, vncSocketUrl, waitTailscaled } from "@/lib/worker/commands"

const NAME = throwawayName()
const REPO = "/home/dev/src/e2e-repo"
const PASSWORD = vncPassword()
const README = `readme of ${NAME}\n`
const incus = testIncus()
let host: string
let adminOrigin: string

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  await incus.createFromImage(NAME, TEMPLATE_IMAGE, PROJECT_PROFILES, throwawayProject(NAME, `octocat/${NAME}`))
  await incus.changeState(NAME, "start")
  expect((await incus.run(NAME, waitTailscaled)).exitCode).toBe(0)
  host = await stubTailscaleName(incus, NAME)
  await stubMissingBrowserUnits(incus, NAME)
  const names = await adminServices()
  if ("error" in names) throw new Error(names.error)
  const tailnet = await tailnetDomain()
  if ("error" in tailnet) throw new Error(tailnet.error)
  adminOrigin = adminServiceUrl(tailnet.domain, names.services, "admin")
  const setup = await incus.run(NAME, { argv: ["sh", "-c", 'set -e; mkdir -p "$1/docs"; printf "%s" "$2" > "$1/README.md"; chown -R dev:dev /home/dev/src; install -d -m 755 /etc/worker; printf "%s\\n" "$1" > "$3"', "sh", REPO, README, REPO_PATH_FILE] })
  expect(setup.exitCode, setup.stderr).toBe(0)
})

test.afterAll(async () => {
  await removeThrowaways(incus)
})

async function login(page: Page) {
  await page.goto("/login")
  await page.getByLabel(fr.login.password).fill(E2E_PASSWORD)
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
}

const row = (page: Page, name: string) => page.getByTestId(`file-${name}`)

async function asAdminUi(page: Page) {
  await page.route("**/api/files/**", async (route) => {
    if (route.request().method() !== "POST") return route.continue()
    await route.fulfill({ response: await route.fetch({ headers: { ...(await route.request().allHeaders()), origin: adminOrigin } }) })
  })
}

async function sessionHeaders(page: Page): Promise<OutgoingHttpHeaders> {
  return { "tailscale-user-login": E2E_TAILSCALE_LOGIN, ...(await sessionCookie(page.context())) }
}

function open(path: string, headers: OutgoingHttpHeaders): { request: ClientRequest; response: Promise<{ status: number; body: string }> } {
  const request = httpRequest({ host: "127.0.0.1", port: E2E_PORT, method: "POST", path, headers })
  const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
    request.on("response", (incoming) => {
      let body = ""
      incoming.on("data", (chunk) => (body += chunk))
      incoming.on("end", () => resolve({ status: incoming.statusCode!, body }))
    })
    request.on("error", reject)
  })
  return { request, response }
}

function post(path: string, headers: OutgoingHttpHeaders, body: Buffer) {
  const { request, response } = open(path, { ...headers, "content-length": String(body.length) })
  request.end(body)
  return response
}

const temps = async () => (await incus.run(NAME, { argv: ["sh", "-c", '[ -d "$1" ] || { echo 0; exit; }; ls -A "$1" | wc -l', "sh", `/${UPLOAD_AREA}`] })).stdout.trim()

test("browses the container from the repository, downloads and uploads files", async ({ page, browser }) => {
  await asAdminUi(page)
  await login(page)
  const repoFile = await incus.readFile(NAME, REPO_PATH_FILE)
  expect((await incus.run(NAME, { argv: ["rm", REPO_PATH_FILE] })).exitCode).toBe(0)
  await page.goto(`/projects/${NAME}?tab=files`)
  await expect(page.getByTestId("files-unavailable")).toHaveText(fr.files.repoMissing.replace("{path}", REPO_PATH_FILE))
  await expect(page.getByTestId("files")).toHaveCount(0)
  await incus.writeFile(NAME, REPO_PATH_FILE, repoFile!, { uid: 0, gid: 0, mode: "0644" })
  await page.reload()
  const path = page.getByTestId("files-path")
  await expect(path).toHaveAttribute("data-path", REPO)
  await expect(row(page, "docs")).toHaveAttribute("data-type", "directory")
  await expect(row(page, "README.md")).toContainText(String(README.length))

  await row(page, "docs").getByRole("button").click()
  await expect(path).toHaveAttribute("data-path", `${REPO}/docs`)
  await expect(page.getByText(fr.files.empty)).toBeVisible()
  await page.getByTestId("files-parent").click()
  await expect(path).toHaveAttribute("data-path", REPO)
  await path.getByRole("button", { name: "/", exact: true }).click()
  await expect(path).toHaveAttribute("data-path", "/")
  await expect(row(page, "bin")).toHaveAttribute("data-type", "symlink")
  await expect(row(page, "bin")).toContainText("/usr/bin")
  await expect(page.getByTestId("files-parent")).toHaveCount(0)
  for (const name of ["home", "dev", "src", "e2e-repo"]) await row(page, name).getByRole("button").click()
  await expect(path).toHaveAttribute("data-path", REPO)

  await page.getByTestId("tab-guidance").click()
  const draft = page.getByTestId("instructions-claude").getByRole("textbox")
  const instructions = await draft.inputValue()
  await draft.fill("Unsaved draft while downloading")
  const asked: string[] = []
  page.on("dialog", async (dialog) => {
    asked.push(dialog.type())
    await dialog.dismiss()
  })
  await page.getByTestId("tab-files").click()
  await expect(path).toHaveAttribute("data-path", REPO)
  await expect(page.getByTestId("panel-files").getByTestId("retained-stale")).toHaveCount(0)
  const [download] = await Promise.all([page.waitForEvent("download"), row(page, "README.md").getByRole("button", { name: fr.files.download.replace("{name}", "README.md") }).click()])
  expect(download.suggestedFilename()).toBe("README.md")
  expect(asked).toEqual([])
  await page.getByTestId("tab-guidance").click()
  await draft.fill(instructions)
  await page.getByTestId("tab-files").click()
  await expect(page.getByTestId("panel-files").getByTestId("retained-stale")).toHaveCount(0)
  expect(await readFile(await download.path(), "utf8")).toBe(README)

  const big = randomBytes(12 * 1024 * 1024 + 7)
  await page.getByTestId("files-upload-input").setInputFiles({ name: "upload é.bin", mimeType: "application/octet-stream", buffer: big })
  await expect(row(page, "upload é.bin")).toBeVisible({ timeout: 120000 })
  const stat = await incus.run(NAME, { argv: ["sh", "-c", 'stat -c "%U %a %s" "$1" && sha256sum "$1" | cut -d" " -f1', "sh", `${REPO}/upload é.bin`] })
  expect(stat.stdout).toBe(`dev 644 ${big.length}\n${createHash("sha256").update(big).digest("hex")}\n`)

  await row(page, "docs").getByRole("button").click()
  await expect(path).toHaveAttribute("data-path", `${REPO}/docs`)
  await page.getByTestId("files-upload-input").setInputFiles({ name: "kept.bin", mimeType: "application/octet-stream", buffer: randomBytes(8 * 1024 * 1024) })
  await page.getByTestId("tab-overview").click()
  await page.getByTestId("tab-files").click()
  await expect(path).toHaveAttribute("data-path", `${REPO}/docs`)
  await expect(row(page, "kept.bin")).toBeVisible({ timeout: 120000 })
  await page.getByTestId("files-parent").click()
  await expect(path).toHaveAttribute("data-path", REPO)
  await expect(row(page, "README.md")).toBeVisible()
  await expect(page.getByTestId("files").locator("[aria-busy=true]")).toHaveCount(0)

  await page.getByTestId("files-upload-input").setInputFiles({ name: "README.md", mimeType: "text/markdown", buffer: Buffer.from("replaced") })
  await expect(page.getByTestId("files").getByRole("alert")).toContainText(fr.errors.fileExists)
  expect(await incus.readFile(NAME, `${REPO}/README.md`)).toBe(README)

  expect((await incus.run(NAME, { argv: ["sh", "-c", 'printf late > "$1"', "sh", `${REPO}/late.txt`] })).exitCode).toBe(0)
  await page.getByTestId("files-upload-input").setInputFiles({ name: "late.txt", mimeType: "text/plain", buffer: Buffer.from("mine") })
  await expect(row(page, "late.txt")).toBeVisible()
  await expect(page.getByTestId("files").getByRole("alert")).toContainText(fr.errors.fileExists)
  expect(await incus.readFile(NAME, `${REPO}/late.txt`)).toBe("late")

  const call = (url: string, method: string, body?: string) => page.evaluate(async ({ url, method, body }) => {
    const response = await fetch(url, { method, body })
    return { status: response.status, code: response.headers.get("x-files-error"), body: method === "HEAD" ? null : await response.text() }
  }, { url, method, body })
  expect(await call(`/api/files/${NAME}?path=${encodeURIComponent(`${REPO}/missing`)}`, "HEAD")).toEqual({ status: 404, code: "pathNotFound", body: null })
  expect(await call(`/api/files/${NAME}?path=${encodeURIComponent(`${REPO}/docs`)}`, "GET")).toMatchObject({ status: 400, code: "notFile" })
  expect(await call("/api/files/no-such-project?path=%2Fetc%2Fhostname", "GET")).toMatchObject({ status: 404, code: "notFound" })
  expect(await call(`/api/files/${NAME}?directory=${encodeURIComponent(REPO)}&name=README.md`, "POST", "x")).toEqual({ status: 409, code: "fileExists", body: JSON.stringify({ ok: false, error: "fileExists" }) })

  for (const headers of [{ "Tailscale-User-Login": E2E_TAILSCALE_LOGIN }, {}] as Record<string, string>[]) {
    const context = await browser.newContext({ extraHTTPHeaders: headers })
    const url = `http://127.0.0.1:${E2E_PORT}/api/files/${NAME}`
    expect((await context.request.get(`${url}?path=${encodeURIComponent(`${REPO}/README.md`)}`)).status()).toBe(401)
    expect((await context.request.post(`${url}?directory=${encodeURIComponent(REPO)}&name=intruder.txt`, { data: Buffer.from("x") })).status()).toBe(401)
    await context.close()
  }
  expect(await incus.readFile(NAME, `${REPO}/intruder.txt`)).toBeNull()
  expect(await temps()).toBe("0")
})

test("lets exactly one of two concurrent saves of the instructions win in the container, the other told the file changed", async ({ page, context }) => {
  await login(page)
  const other = await context.newPage()
  const editor = (shot: Page) => shot.getByTestId("instructions-claude")
  for (const shot of [page, other]) await shot.goto(`/projects/${NAME}?tab=guidance`)
  await editor(page).getByRole("textbox").fill("# From the first page\n")
  await editor(other).getByRole("textbox").fill("# From the second page\n")
  await Promise.all([page, other].map((shot) => editor(shot).getByRole("button", { name: fr.instructions.save }).click()))
  const outcomes = await Promise.all(
    [page, other].map(async (shot) => {
      await expect(editor(shot).getByText(fr.instructions.saved, { exact: true }).or(editor(shot).getByRole("alert"))).toBeVisible()
      return (await editor(shot).getByRole("alert").count()) === 0 ? await editor(shot).getByRole("textbox").inputValue() : null
    })
  )
  const winners = outcomes.filter((outcome) => outcome !== null)
  expect(winners).toHaveLength(1)
  expect(await incus.readFile(NAME, INSTRUCTION_FILES.claude)).toBe(winners[0])
  await expect(editor(outcomes[0] === null ? page : other).getByRole("alert")).toContainText(fr.errors.instructionsChanged)
  await other.close()
})

test("refuses an upload that does not come from the administration interface, even with the session", async ({ page }) => {
  await login(page)
  const headers = await sessionHeaders(page)
  const target = `/api/files/${NAME}?directory=${encodeURIComponent(REPO)}&name=forged.txt`
  for (const origin of [`https://${host}`, "null", "http://127.0.0.1:3101", undefined]) {
    const response = await post(target, { ...headers, "content-type": "text/plain", ...(origin === undefined ? {} : { origin }) }, Buffer.from("forged"))
    expect(response, String(origin)).toEqual({ status: 403, body: JSON.stringify({ ok: false, error: "crossOrigin" }) })
  }
  expect(await incus.readFile(NAME, `${REPO}/forged.txt`)).toBeNull()
  expect(await post(target, { ...headers, "content-type": "text/plain", origin: adminOrigin }, Buffer.from("genuine"))).toMatchObject({ status: 200 })
  expect(await incus.readFile(NAME, `${REPO}/forged.txt`)).toBe("genuine")
  expect((await incus.run(NAME, { argv: ["rm", `${REPO}/forged.txt`] })).exitCode).toBe(0)
})

test("keeps the file of a concurrent upload that succeeded when another upload to the same name is interrupted", async ({ page }) => {
  await login(page)
  const headers = { ...(await sessionHeaders(page)), origin: adminOrigin, "content-type": "application/octet-stream" }
  const target = `/api/files/${NAME}?directory=${encodeURIComponent(REPO)}&name=race.bin`
  const interrupted = open(target, { ...headers, "content-length": String(20 * 1024 * 1024) })
  interrupted.response.catch(() => undefined)
  interrupted.request.write(randomBytes(2 * 1024 * 1024))
  await expect.poll(temps, { timeout: 60000 }).toBe("1")
  expect(await post(target, headers, Buffer.from("small"))).toEqual({ status: 200, body: JSON.stringify({ ok: true, path: `${REPO}/race.bin` }) })
  interrupted.request.destroy()
  await expect.poll(temps, { timeout: 60000 }).toBe("0")
  expect(await incus.readFile(NAME, `${REPO}/race.bin`)).toBe("small")
  expect((await incus.run(NAME, { argv: ["rm", `${REPO}/race.bin`] })).exitCode).toBe(0)
})

test("connects the screen tab to the agents' browser, with keyboard and mouse, across the viewport width", async ({ page }) => {
  await login(page)
  await page.goto(`/projects/${NAME}?tab=screen`)
  const unavailable = page.getByTestId("screen-unavailable")
  await expect(unavailable).toHaveAttribute("data-state", "off")
  await expect(unavailable).toContainText(fr.screen.off)
  await expect(unavailable.getByRole("button", { name: fr.browser.turnOn })).toBeVisible()

  await stubBrowserOn(incus, NAME, PASSWORD)
  const rfb = await routeRfb(page, host, PASSWORD)
  await page.reload()
  const state = page.getByTestId("screen-state")
  await expect(state).toHaveAttribute("data-state", "connected")
  expect(rfb.authenticated).toBe(1)
  expect(rfb.urls).toEqual([vncSocketUrl(host)])
  expect(page.url()).not.toContain(PASSWORD)
  const screen = page.getByTestId("vnc-screen")
  const viewport = page.viewportSize()!
  const fits = async () => {
    const frame = (await page.getByTestId("vnc-frame").boundingBox())!
    const canvas = (await screen.locator("canvas").boundingBox())!
    const clientWidth = await page.evaluate(() => document.documentElement.clientWidth)
    expect(frame.x).toBeCloseTo(0, 0)
    expect(frame.width).toBeCloseTo(clientWidth, 0)
    expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.height)
    expect(canvas.y + canvas.height).toBeLessThanOrEqual(frame.y + frame.height + 1)
    expect(canvas.width / canvas.height).toBeCloseTo(64 / 48, 1)
    expect(Math.max(frame.width - canvas.width, frame.height - canvas.height)).toBeGreaterThanOrEqual(0)
    expect(Math.min(frame.width - canvas.width, frame.height - canvas.height)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    return canvas
  }
  await expect.poll(async () => (await screen.locator("canvas").boundingBox())?.height ?? 0).toBeGreaterThan(0)
  const canvas = await fits()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => (await screen.locator("canvas").boundingBox())!.width).toBeLessThan(391)
  await fits()
  await page.setViewportSize(viewport)
  await expect.poll(async () => (await screen.locator("canvas").boundingBox())!.width).toBeCloseTo(canvas.width, 0)

  await screen.locator("canvas").click()
  await expect.poll(() => rfb.pointer.some((event) => event.mask === 1 && Math.abs(event.x - 32) <= 1 && Math.abs(event.y - 24) <= 1)).toBe(true)
  await page.keyboard.type("a")
  await expect.poll(() => rfb.keys).toContain(0x61)
  expect(rfb.unexpected).toEqual([])

  rfb.closeAll()
  await expect(state).toHaveAttribute("data-state", /closed|failed/)
  await state.getByRole("button", { name: fr.screen.reconnect }).click()
  await expect(state).toHaveAttribute("data-state", "connected")
  expect(rfb.connections).toBe(2)

  expect(rfb.open()).toBe(1)
  await page.getByTestId("tab-overview").click()
  await expect.poll(() => rfb.open()).toBe(0)
  await page.getByTestId("tab-screen").click()
  await expect(state).toHaveAttribute("data-state", "connected")
  expect(rfb.connections).toBe(3)
  expect(rfb.rejected).toBe(0)
})
