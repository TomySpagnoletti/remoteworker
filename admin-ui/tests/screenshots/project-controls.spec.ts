import { expect, test, type Page } from "@playwright/test"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { login, shoot } from "../support/fixture/shoot"
import { LONG_NAME, updateProject, VNC_FIXTURE_PASSWORD } from "../support/fixture/world"
import { VNC_PASSWORD_PATH } from "@/lib/worker/commands"

const NAME = "alpha"

async function failServerActions(page: Page) {
  await page.route("**/*", (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort("connectionreset") : route.fallback()))
}

test("resets the agent browser only after confirmation, keeps the dialog open on a failure, and closes it once the job starts", async ({ page, context }) => {
  await login(page)
  await shoot(context, "project-browser-reset", async (shot) => {
    await shot.goto(`/projects/${NAME}`)
    await shot.getByRole("button", { name: fr.browser.reset, exact: true }).click()
    await expect(shot.getByRole("alertdialog")).toContainText(fr.browser.resetTitle)
  })

  await page.goto(`/projects/${NAME}`)
  const jobs = page.getByTestId("job-browserReset")
  const before = await jobs.count()
  const dialog = page.getByRole("alertdialog")
  await page.getByRole("button", { name: fr.browser.reset, exact: true }).click()
  await expect(dialog).toContainText(fr.browser.resetDescription)
  await dialog.getByRole("button", { name: fr.browser.cancel }).click()
  await expect(dialog).toHaveCount(0)
  await expect(jobs).toHaveCount(before)

  updateProject(NAME, { instanceUnreadable: true })
  try {
    await page.getByRole("button", { name: fr.browser.reset, exact: true }).click()
    await dialog.getByRole("button", { name: fr.browser.resetConfirm }).click()
    await expect(dialog.getByRole("alert")).toContainText(fr.errors.incusFailed)
    await expect(dialog).toBeVisible()
    await expect(jobs).toHaveCount(before)
  } finally {
    updateProject(NAME, { instanceUnreadable: undefined })
  }
  await dialog.getByRole("button", { name: fr.browser.resetConfirm }).click()
  await expect(dialog).toHaveCount(0)
  await expect(jobs).toHaveCount(before + 1)
})

test("shows the VNC password on request only, copies it, hides it, and states a read failure", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL })
  await login(page)
  await shoot(context, "project-vnc-password", async (shot) => {
    await shot.goto(`/projects/${NAME}`)
    await shot.getByRole("button", { name: fr.browser.showPassword }).click()
    await expect(shot.getByTestId("vnc-password")).toHaveText(VNC_FIXTURE_PASSWORD)
  })

  await page.goto(`/projects/${NAME}`)
  await expect(page.getByTestId("vnc-password")).toHaveCount(0)
  await page.getByRole("button", { name: fr.browser.showPassword }).click()
  await expect(page.getByTestId("vnc-password")).toHaveText(VNC_FIXTURE_PASSWORD)
  const copy = page.getByRole("button", { name: fr.jobs.copy.replace("{item}", fr.browser.passwordItem) })
  await copy.click()
  await expect(page.getByRole("button", { name: fr.jobs.copied })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(VNC_FIXTURE_PASSWORD)
  await page.getByRole("button", { name: fr.browser.hidePassword }).click()
  await expect(page.getByTestId("vnc-password")).toHaveCount(0)

  updateProject(NAME, { unreadable: [VNC_PASSWORD_PATH] })
  try {
    await page.getByRole("button", { name: fr.browser.showPassword }).click()
    await expect(page.getByTestId("agent-browser").getByRole("alert")).toContainText(fr.errors.incusFailed)
    await expect(page.getByTestId("vnc-password")).toHaveCount(0)
  } finally {
    updateProject(NAME, { unreadable: undefined })
  }
})

test("says so when the browser refuses the clipboard", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"))
  })
  await login(page)
  await page.goto(`/projects/${NAME}`)
  await page.getByRole("button", { name: fr.browser.showPassword }).click()
  await page.getByRole("button", { name: fr.jobs.copy.replace("{item}", fr.browser.passwordItem) }).click()
  await expect(page.getByRole("button", { name: fr.jobs.copyFailed.replace("{item}", fr.browser.passwordItem) })).toBeVisible()
  await expect(page.getByRole("button", { name: fr.jobs.copy.replace("{item}", fr.browser.passwordItem) })).toBeVisible({ timeout: 5000 })
})

test("switches the login page to English before any session, and keeps that choice", async ({ page }) => {
  await page.goto("/login")
  await expect(page.locator("html")).toHaveAttribute("lang", "fr")
  await page.getByRole("button", { name: fr.nav.languageCurrent.replace("{name}", fr.locales.fr) }).click()
  await page.getByRole("menuitemradio", { name: en.locales.en }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(page.getByLabel(en.login.password)).toBeVisible()
  await expect(page.getByRole("button", { name: en.nav.languageCurrent.replace("{name}", en.locales.en) })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel(en.login.password)).toBeVisible()
})

test("states a request that never reached the server instead of an Incus failure", async ({ page }) => {
  await login(page)
  await failServerActions(page)
  await page.goto(`/projects/${NAME}?tab=connections`)
  await expect(page.getByTestId("panel-connections").getByRole("alert").filter({ hasText: fr.errors.requestFailed })).toBeVisible()
  await page.goto(`/projects/${NAME}?tab=screen`)
  await expect(page.getByTestId("screen-state")).toHaveAttribute("data-state", "failed")
  await expect(page.getByTestId("panel-screen").getByRole("alert")).toContainText(fr.errors.requestFailed)
  await page.unrouteAll({ behavior: "ignoreErrors" })

  await page.goto(`/projects/${NAME}?tab=files`)
  await expect(page.getByTestId("file-README.md")).toBeVisible()
  await page.route("**/api/files/**", (route) => (route.request().method() === "HEAD" ? route.abort("connectionreset") : route.fallback()))
  await page.getByRole("button", { name: fr.files.download.replace("{name}", "README.md") }).click()
  await expect(page.getByTestId("files").getByRole("alert")).toContainText(fr.errors.requestFailed)
})

test("shows a transitional Incus state as in progress and a state Incus never reports as an error, in the list and on the project", async ({ page, context }) => {
  await login(page)
  updateProject(NAME, { status: "Starting" })
  updateProject(LONG_NAME, { status: "Bogus" })
  try {
    await shoot(context, "projects-states", async (shot) => {
      await shot.goto("/")
      await expect(shot.getByTestId(`project-${NAME}`).locator('[data-status="Starting"]')).toBeVisible()
      await expect(shot.getByTestId(`project-${NAME}`).locator('[data-status="Starting"]')).toHaveText(fr.status.Starting)
      await expect(shot.getByTestId(`project-${LONG_NAME}`).locator('[data-status="Bogus"]')).toHaveText(fr.status.unknown.replace("{status}", "Bogus"))
    })
    await shoot(context, "project-state-unknown", async (shot) => {
      await shot.goto(`/projects/${LONG_NAME}`)
      await expect(shot.locator('[data-status="Bogus"]')).toBeVisible()
      await expect(shot.locator('[data-status="Bogus"]')).toHaveClass(/text-destructive/)
    })
  } finally {
    updateProject(NAME, { status: "Running" })
    updateProject(LONG_NAME, { status: "Running" })
  }
})
