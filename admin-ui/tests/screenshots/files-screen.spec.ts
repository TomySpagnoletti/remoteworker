import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import fr from "../../messages/fr.json" with { type: "json" }
import { login, shoot } from "../support/fixture/shoot"
import { LONG_NAME, tailscaleName, updateProject, VNC_FIXTURE_PASSWORD } from "../support/fixture/world"
import { routeRfb, type RfbStub } from "../support/screen-stub"

const SCREEN = { width: 1920, height: 1080 }

async function connected(page: Page): Promise<RfbStub> {
  const rfb = await routeRfb(page, tailscaleName("alpha"), VNC_FIXTURE_PASSWORD, SCREEN)
  await page.goto("/projects/alpha?tab=screen")
  await expect(page.getByTestId("screen-state")).toHaveAttribute("data-state", "connected")
  expect(rfb.authenticated).toBe(1)
  await expect.poll(async () => (await page.getByTestId("vnc-screen").locator("canvas").boundingBox())?.height ?? 0).toBeGreaterThan(0)
  return rfb
}

test("captures the files and screen tabs at desktop and mobile width, each width from its first render", async ({ page, context }) => {
  await login(page)

  await shoot(context, "project-files", async (shot) => {
    await shot.goto(`/projects/${LONG_NAME}?tab=files`)
    await expect(shot.getByTestId("file-README.md")).toBeVisible()
    await expect(shot.getByTestId("files-path")).toContainText(LONG_NAME.slice(0, 20))
    expect(await shot.getByTestId("files-path").evaluate((nav) => [...nav.querySelectorAll("button")].filter((crumb) => crumb.getBoundingClientRect().right > nav.getBoundingClientRect().right + 0.5).length)).toBe(0)
  })
  await shoot(context, "project-files-error", async (shot) => {
    await shot.goto(`/projects/${LONG_NAME}?tab=files`)
    await expect(shot.getByTestId("file-README.md")).toBeVisible()
    await shot.getByTestId("files-upload-input").setInputFiles({ name: "README.md", mimeType: "text/markdown", buffer: Buffer.from("x") })
    await expect(shot.getByTestId("files").getByRole("alert")).toBeVisible()
  })
  await shoot(context, "project-files-root", async (shot) => {
    await shot.goto(`/projects/${LONG_NAME}?tab=files`)
    await shot.getByTestId("files-path").getByRole("button", { name: "/", exact: true }).click()
    await expect(shot.getByTestId("file-bin")).toBeVisible()
  })

  await shoot(context, "project-screen-off", async (shot, viewport) => {
    await shot.goto(`/projects/${LONG_NAME}?tab=screen`)
    await expect(shot.getByTestId("screen-unavailable")).toBeVisible()
    await expect(shot.getByTestId("screen-unavailable")).toHaveAttribute("data-state", "off")
    if (viewport === "mobile") for (const edge of ["tabs-more-start", "tabs-more-end"]) await expect(shot.getByTestId(edge)).toBeVisible()
  })
  updateProject("alpha", { reportedName: "proj-alpha.attacker.example" })
  await shoot(context, "project-screen-name-drift", async (shot) => {
    const sockets: string[] = []
    shot.on("websocket", (socket) => sockets.push(socket.url()))
    await shot.goto("/projects/alpha?tab=overview")
    await expect(shot.getByTestId("tailscale-divergence")).toBeVisible()
    await expect(shot.getByRole("button", { name: fr.browser.showPassword })).toBeVisible()
    await expect(shot.getByTestId("vnc-link")).toHaveCount(0)
    await shot.getByTestId("tab-screen").click()
    await expect(shot.getByTestId("screen-unavailable")).toHaveAttribute("data-state", "name-drift")
    expect(sockets).toEqual([])
  })
  updateProject("alpha", { reportedName: undefined })
  const fitsViewport = (shot: Page) => expect.poll(() => shot.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)).toBe(0)
  await shoot(context, "project-screen", async (shot) => {
    await connected(shot)
    await fitsViewport(shot)
  })
  await shoot(context, "project-screen-disconnected", async (shot) => {
    const rfb = await connected(shot)
    rfb.closeAll()
    await expect(shot.getByTestId("screen-state")).toHaveAttribute("data-state", /closed|failed/)
    await fitsViewport(shot)
  })

  const short = await context.newPage()
  await short.setViewportSize({ width: 1280, height: 360 })
  await connected(short)
  const frame = (await short.getByTestId("vnc-frame").boundingBox())!
  expect(frame.height).toBeGreaterThanOrEqual(240)
  await short.mouse.wheel(0, 2000)
  await expect.poll(async () => (await short.getByTestId("vnc-frame").boundingBox())!.y + frame.height).toBeLessThanOrEqual(360)
  expect((await short.getByTestId("vnc-frame").boundingBox())!.height).toBe(frame.height)
  await short.evaluate(() => window.scrollTo(0, 0))
  await short.screenshot({ path: join(import.meta.dirname, "../../test-results/screenshots/short-project-screen.png"), fullPage: true, animations: "disabled" })
  await short.close()
})
