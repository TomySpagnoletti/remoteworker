import { readFile } from "node:fs/promises"
import { lstatSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { login, shoot } from "../support/fixture/shoot"
import { FIXTURE_TAILSCALE_DOWN, inRootfs } from "../support/fixture/paths"
import { LONG_NAME, takeRequests, updateProject, writeHost } from "../support/fixture/world"
import { INSTRUCTION_FILES, REPO_PATH_FILE } from "@/lib/worker/commands"

const NAME = "alpha"
const SLOW_CONTAINER_MS = 700
const DRAFT = "Draft kept through every re-render"
const RESET = { execDelayMs: undefined, readDelayMs: undefined, unreadable: undefined, instanceUnreadable: undefined, status: "Running" } as const
const SETTLED = { timeout: 10 * SLOW_CONTAINER_MS }

test.beforeEach(async ({ page }) => {
  await login(page)
  for (const project of [NAME, LONG_NAME]) updateProject(project, { execDelayMs: SLOW_CONTAINER_MS })
})

test.afterEach(() => {
  for (const project of [NAME, LONG_NAME]) updateProject(project, RESET)
  rmSync(FIXTURE_TAILSCALE_DOWN, { force: true })
})

async function rerender(page: Page, project: string, tab: string) {
  await page.getByTestId("tab-overview").click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project}\\?tab=overview$`))
  await page.getByTestId(`tab-${tab}`).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project}\\?tab=${tab}$`))
  await expect(page.getByTestId(`panel-${tab}`).getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
}

function answerDialogs(page: Page, accept: boolean): string[] {
  const seen: string[] = []
  page.on("dialog", async (dialog) => {
    seen.push(`${dialog.type()}:${dialog.message()}`)
    await (accept ? dialog.accept() : dialog.dismiss())
  })
  return seen
}

const editor = (page: Page, agent: "claude" | "codex" = "claude") => page.getByTestId(`instructions-${agent}`)
const save = (page: Page) => editor(page).getByRole("button", { name: fr.instructions.save })
async function fillEditor(page: Page, text: string) {
  await expect(editor(page)).toHaveAttribute("data-hydrated", "true")
  await editor(page).getByRole("textbox").fill(text)
  await expect(editor(page).getByRole("textbox")).toHaveValue(text)
}

const back = (page: Page) => page.getByRole("main").getByRole("link", { name: fr.project.back })

async function typeDraft(page: Page) {
  await page.goto(`/projects/${NAME}?tab=guidance`)
  await fillEditor(page, DRAFT)
  await expect(save(page)).toBeEnabled()
}

test("keeps an instruction draft through an unreadable file, an unreadable project and a stopped container, marked as the last version read and unsaveable meanwhile", async ({ page }) => {
  await typeDraft(page)
  const draft = editor(page).getByRole("textbox")
  const stale = page.getByTestId("panel-guidance").getByTestId("retained-stale")

  updateProject(NAME, { unreadable: [INSTRUCTION_FILES.claude] })
  await rerender(page, NAME, "guidance")
  await expect(page.getByTestId("instructions-claude-unreadable")).toBeVisible()
  await expect(stale).toHaveCount(1)
  await expect(stale).toHaveText(fr.retained.stale)
  await expect(save(page)).toBeDisabled()
  await expect(draft).toHaveValue(DRAFT)

  const jobs = page.getByTestId("panel-operations").getByTestId("job-list")
  const listed = await jobs.count()
  updateProject(NAME, { unreadable: undefined, instanceUnreadable: true })
  await rerender(page, NAME, "guidance")
  await expect(page.getByTestId("project-header-error")).toBeVisible()
  await expect(page.getByTestId("panel-guidance").getByTestId("project-read-error")).toHaveCount(2)
  await expect(stale).toHaveCount(2)
  await expect(save(page)).toBeDisabled()
  await expect(draft).toHaveValue(DRAFT)
  await expect(jobs).toHaveCount(listed)
  await expect(page.getByTestId("history-read-error")).toHaveCount(0)

  updateProject(NAME, { instanceUnreadable: undefined, status: "Stopped" })
  await rerender(page, NAME, "guidance")
  await expect(page.getByTestId("panel-guidance").getByText(fr.project.stopped)).toHaveCount(2)
  await expect(stale).toHaveCount(2)
  await expect(save(page)).toBeDisabled()
  await expect(draft).toHaveValue(DRAFT)

  updateProject(NAME, { status: "Running" })
  await rerender(page, NAME, "guidance")
  await expect(stale).toHaveCount(0)
  await expect(draft).toHaveValue(DRAFT)
  await expect(save(page)).toBeEnabled()
  await expect(editor(page).getByText(fr.instructions.unsaved)).toBeVisible()
})

test("shows a first read that fails as a notice alone, with no editor and no action, the same as after a re-render that fails", async ({ page }) => {
  updateProject(NAME, { unreadable: [INSTRUCTION_FILES.claude] })
  await page.goto(`/projects/${NAME}?tab=guidance`)
  await expect(page.getByTestId("instructions-claude-unreadable")).toBeVisible()
  await expect(editor(page)).toHaveCount(0)
  await expect(page.getByTestId("panel-guidance").getByTestId("retained-stale")).toHaveCount(0)
  await expect(editor(page, "codex").getByRole("textbox")).toBeVisible()
})

test("reads only what the visible tab shows, and shows a hidden kept tab as loading, not as outdated, when it opens", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=operations`)
  await expect(page.getByTestId("panel-operations")).toBeVisible()
  takeRequests(NAME)
  await page.reload()
  await expect(page.getByTestId("panel-guidance").getByTestId("panel-not-loaded")).toHaveCount(2)
  await expect(page.getByTestId("panel-files").getByTestId("panel-not-loaded")).toHaveCount(1)
  expect(takeRequests(NAME)).toEqual(["exec tailscale status --json --peers=false"])

  await page.getByTestId("tab-guidance").click()
  await expect(page.getByTestId("panel-guidance").getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
  expect(takeRequests(NAME).sort()).toEqual(["exec tailscale status --json --peers=false", `read ${INSTRUCTION_FILES.claude}`, `read ${INSTRUCTION_FILES.codex}`].sort())
  await fillEditor(page, DRAFT)
  await page.getByTestId("tab-operations").click()
  await expect(page.getByTestId("panel-guidance").getByTestId("panel-not-loaded")).toHaveCount(2, SETTLED)
  await page.getByTestId("tab-guidance").click()
  await expect(page.getByTestId("panel-guidance").getByTestId("panel-not-loaded")).toHaveCount(2)
  await expect(page.getByTestId("panel-guidance").getByTestId("retained-stale")).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  await expect(page.getByTestId("panel-guidance").getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
  await expect(save(page)).toBeEnabled()
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

test("stays on the page the admin went to when a job action answers after the click away", async ({ page }) => {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === `/projects/${LONG_NAME}`,
    async (route) => {
      if (route.request().method() === "POST" && route.request().headers()["next-action"]) await held
      await route.continue()
    }
  )
  await page.goto(`/projects/${LONG_NAME}?tab=overview`)
  await page.getByRole("button", { name: fr.updates.agents }).click()
  await back(page).click()
  release()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await page.waitForTimeout(3 * SLOW_CONTAINER_MS)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
})

test("keeps the project usable with an unreadable tailnet domain: list, project, draft, and an explicit refusal of uploads and creation", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=guidance`)
  const original = await editor(page).getByRole("textbox").inputValue()
  await fillEditor(page, DRAFT)
  writeFileSync(FIXTURE_TAILSCALE_DOWN, "")
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.locales.en }).click()
  const banner = page.getByTestId("tailnet-domain-unreadable")
  await expect(banner).toBeVisible(SETTLED)
  await expect(page.getByTestId("project-header-tailscale").getByTestId("tailscale-name")).toHaveCount(0)
  await expect(page.getByTestId("project-header-tailscale")).toHaveText(`${en.project.tailscale} ${en.projects.none}`)
  await expect(page.getByText("tailscaled is not running")).toHaveCount(1)
  await expect(page.getByRole("button", { name: en.updates.agents })).toBeVisible()
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await expect(page.getByTestId("panel-guidance").getByTestId("retained-stale")).toHaveCount(0)

  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: fr.locales.fr }).click()
  await expect(page.getByRole("button", { name: fr.updates.agents })).toBeVisible(SETTLED)
  await fillEditor(page, original)
  await page.goto(`/projects/${LONG_NAME}?tab=files`)
  await expect(page.getByTestId("file-README.md")).toBeVisible()
  await page.getByTestId("files-upload-input").setInputFiles({ name: "refused.txt", mimeType: "text/plain", buffer: Buffer.from("refused") })
  await expect(page.getByTestId("files")).toContainText(fr.errors.tailnetDomainUnreadable, SETTLED)

  await page.goto("/")
  await expect(banner).toBeVisible()
  await expect(page.getByTestId(`project-${NAME}`).getByRole("cell").last()).toHaveText(fr.projects.none)
  await page.goto("/projects/new")
  await expect(page.getByTestId("tailnet-domain-unreadable-create")).toContainText(fr.errors.tailnetDomainUnreadable)
})

test("asks before leaving the project with an unsaved draft, by link, by logging out or by unloading the page", async ({ page }) => {
  await typeDraft(page)
  await page.getByTestId("tab-files").click()
  await page.getByTestId("tab-guidance").click()
  const refused = answerDialogs(page, false)
  await back(page).click()
  await page.getByRole("link", { name: fr.nav.backups }).first().click()
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitem", { name: fr.nav.logout }).click()
  expect(refused).toEqual([`confirm:${fr.leave.confirm}`, `confirm:${fr.leave.confirm}`, `confirm:${fr.leave.confirm}`])
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => refused.length).toBe(4)
  expect(refused[3]).toMatch(/^beforeunload:/)
  expect(page.isClosed()).toBe(false)
})

test("downloads a file and follows a vnc link without asking while a draft is unsaved, the identity added by a proxy as tailscale serve does", async ({ page }) => {
  await typeDraft(page)
  const asked = answerDialogs(page, false)
  await page.getByTestId("tab-files").click()
  const readme = page.getByTestId("file-README.md")
  await expect(readme).toBeVisible(SETTLED)
  const [download] = await Promise.all([page.waitForEvent("download"), readme.getByRole("button", { name: fr.files.download.replace("{name}", "README.md") }).click()])
  expect(await download.failure()).toBeNull()
  expect((await readFile(await download.path(), "utf8")).length).toBeGreaterThan(0)
  await page.getByTestId("tab-overview").click()
  await page.getByTestId("vnc-link").click()
  await page.waitForTimeout(SLOW_CONTAINER_MS)
  expect(asked).toEqual([])
  await page.getByTestId("tab-guidance").click()
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

async function openFromList(page: Page, project = NAME, tab = "guidance") {
  await page.goto("/")
  await openFromListShown(page, project, tab)
}

async function openFromListShown(page: Page, project = NAME, tab = "guidance") {
  await page.getByTestId(`project-${project}`).getByRole("link", { name: project }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project}$`))
  await page.getByTestId(`tab-${tab}`).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${project}\\?tab=${tab}$`))
  await expect(page.getByTestId(`panel-${tab}`).getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
}

test("asks before the browser back button leaves the project with an unsaved draft, keeping the page untouched on cancel", async ({ page }) => {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  const refused = answerDialogs(page, false)
  await page.goBack()
  await expect.poll(() => refused).toEqual([`confirm:${fr.leave.confirm}`])
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(page.getByTestId("tab-guidance")).toHaveAttribute("data-state", "active")
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await page.getByTestId("tab-files").click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=files$`))
  await expect(page.getByTestId("panel-files").getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
  await page.getByTestId("tab-guidance").click()
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await page.goBack()
  await expect.poll(() => refused).toHaveLength(2)
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  page.removeAllListeners("dialog")
  const accepted = answerDialogs(page, true)
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(accepted).toEqual([`confirm:${fr.leave.confirm}`])
})

async function delayReturns(page: Page, delay: number) {
  await page.evaluate((ms) => {
    const traverseTo = window.navigation.traverseTo.bind(window.navigation)
    window.navigation.traverseTo = (key, options) => {
      const result = new Promise<NavigationResult>((resolve) => setTimeout(() => resolve(traverseTo(key, options)), ms))
      return { committed: result.then((started) => started.committed!), finished: result.then((started) => started.finished!) }
    }
  }, delay)
}

const entryIndex = (page: Page) => page.evaluate(() => window.navigation.currentEntry!.index)

test("asks again at a second back made while the cancelled first one is still returning to the page, keeping the draft", async ({ page }) => {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  const top = await entryIndex(page)
  await delayReturns(page, 4 * SLOW_CONTAINER_MS)
  const asked: string[] = []
  page.on("dialog", async (dialog) => {
    asked.push(dialog.message())
    await dialog.dismiss()
    if (asked.length === 1) await page.evaluate(() => void setTimeout(() => window.history.back(), 200))
  })
  await page.goBack()
  await expect.poll(() => asked).toEqual([fr.leave.confirm, fr.leave.confirm])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(page.getByTestId("tab-guidance")).toHaveAttribute("data-state", "active")
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await page.goBack()
  await expect.poll(() => asked).toHaveLength(3)
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

test("asks before a jump of two entries back from the history menu, staying on the page with its draft on cancel and reaching the earlier page on accept", async ({ page }) => {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  const top = await entryIndex(page)
  const refused = answerDialogs(page, false)
  await page.evaluate(() => window.history.go(-2))
  await expect.poll(() => refused).toEqual([`confirm:${fr.leave.confirm}`])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  page.removeAllListeners("dialog")
  const accepted = answerDialogs(page, true)
  await page.evaluate(() => window.history.go(-2))
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await expect(page).toHaveURL(/\/$/)
  expect(await entryIndex(page)).toBe(top - 2)
  expect(accepted).toEqual([`confirm:${fr.leave.confirm}`])
})

test("asks at a jump of two entries back and at a second back on a session that reached the project from the login page without loading another document", async ({ page }) => {
  await openFromListShown(page)
  await fillEditor(page, DRAFT)
  const top = await entryIndex(page)
  await delayReturns(page, 4 * SLOW_CONTAINER_MS)
  const asked: string[] = []
  page.on("dialog", async (dialog) => {
    asked.push(dialog.message())
    await dialog.dismiss()
    if (asked.length === 2) await page.evaluate(() => void setTimeout(() => window.history.back(), 200))
  })
  await page.evaluate(() => window.history.go(-2))
  await expect.poll(() => asked).toEqual([fr.leave.confirm])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await page.goBack()
  await expect.poll(() => asked).toEqual([fr.leave.confirm, fr.leave.confirm, fr.leave.confirm])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

test("keeps the earlier page's entry when a server render commits while a cancelled jump of two entries is returning to the page", async ({ page }) => {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  const top = await entryIndex(page)
  const listUrl = await page.evaluate((index) => window.navigation.entries()[index].url, top - 2)
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.searchParams.has("_rsc") && url.searchParams.get("tab") === "files",
    async (route) => {
      await held
      await route.continue()
    }
  )
  await delayReturns(page, 6 * SLOW_CONTAINER_MS)
  const asked: string[] = []
  page.once("dialog", async (dialog) => {
    asked.push(dialog.message())
    release()
    await dialog.dismiss()
  })
  await page.getByTestId("tab-files").click()
  await page.evaluate(() => window.history.go(-2))
  await expect.poll(() => asked).toEqual([fr.leave.confirm])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await showsTab(page, "files")
  expect(await page.evaluate((index) => window.navigation.entries()[index].url, top - 2)).toBe(listUrl)
  const accepted = answerDialogs(page, true)
  await page.evaluate(() => window.history.go(-2))
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(page.url()).toBe(listUrl)
  expect(accepted).toEqual([`confirm:${fr.leave.confirm}`])
})

test("goes back in one step without asking once the draft is undone", async ({ page }) => {
  await openFromList(page)
  const original = await editor(page).getByRole("textbox").inputValue()
  await fillEditor(page, DRAFT)
  await fillEditor(page, original)
  await fillEditor(page, `${DRAFT} again`)
  await fillEditor(page, original)
  const asked = answerDialogs(page, false)
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(asked).toEqual([])
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
})

async function showsTab(page: Page, tab: "files" | "guidance") {
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=${tab}$`), SETTLED)
  await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute("data-state", "active")
  await expect(page.getByTestId(`panel-${tab}`)).toBeVisible()
  await expect(tab === "files" ? page.getByTestId("file-README.md") : editor(page)).toBeVisible(SETTLED)
}

async function stepBackDuringRender(page: Page) {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.searchParams.has("_rsc") && url.searchParams.get("tab") === "files",
    async (route) => {
      await held
      await route.continue()
    }
  )
  await delayReturns(page, 6 * SLOW_CONTAINER_MS)
  const asked: string[] = []
  page.once("dialog", async (dialog) => {
    asked.push(dialog.message())
    release()
    await dialog.dismiss()
  })
  const top = await entryIndex(page)
  await page.getByTestId("tab-files").click()
  await page.goBack()
  await expect.poll(() => asked).toEqual([fr.leave.confirm])
  await expect.poll(() => entryIndex(page), SETTLED).toBe(top)
  await expect(page.getByTestId("panel-files").getByTestId("panel-not-loaded")).toHaveCount(0, SETTLED)
  await showsTab(page, "files")
}

test("keeps asking at the next back when a server render commits while the step back to the page is still in progress, the address following that render", async ({ page }) => {
  await stepBackDuringRender(page)
  const asked = answerDialogs(page, false)
  await page.getByTestId("tab-guidance").click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  await page.goBack()
  await expect.poll(() => asked).toEqual([`confirm:${fr.leave.confirm}`])
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

test("shows the tab of its address when coming back by back, forward and a return from another document after a server render committed while the step back to the page was in progress", async ({ page }) => {
  await stepBackDuringRender(page)
  const asked = answerDialogs(page, true)
  await back(page).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await page.goBack()
  await showsTab(page, "files")
  await page.goBack()
  await showsTab(page, "files")
  await page.goForward()
  await showsTab(page, "files")
  await page.goForward()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await page.goBack()
  await showsTab(page, "files")
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await page.goBack()
  await showsTab(page, "files")
  expect(await page.evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type)).toBe("back_forward")
  expect(asked).toEqual([`confirm:${fr.leave.confirm}`])
})

test("asks before the browser back button leaves the project while an upload runs, then goes back in one step once it ends", async ({ page }) => {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname.startsWith("/api/files/"),
    async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      await held
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) })
    }
  )
  await openFromList(page, LONG_NAME, "files")
  await expect(page.getByTestId("file-README.md")).toBeVisible()
  await page.getByTestId("files-upload-input").setInputFiles({ name: "held.txt", mimeType: "text/plain", buffer: Buffer.from("held") })
  const uploading = page.getByTestId("files-uploading")
  await expect(uploading).toBeVisible()
  const asked = answerDialogs(page, false)
  await page.goBack()
  await expect.poll(() => asked).toEqual([`confirm:${fr.leave.confirm}`])
  await expect(page).toHaveURL(new RegExp(`/projects/${LONG_NAME}\\?tab=files$`))
  await expect(uploading).toBeVisible()
  release()
  await expect(uploading).toBeHidden()
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(asked).toHaveLength(1)
})

test("adds no guard entry on a page opened as the first entry of its tab, leaving the step back to the browser prompt, and keeps switching to Operations on a failed job", async ({ context }) => {
  const page = await context.newPage()
  await page.goto(`/projects/${LONG_NAME}?tab=guidance`)
  await fillEditor(page, DRAFT)
  const asked = answerDialogs(page, false)
  expect(await page.evaluate(() => window.navigation.entries().length)).toBe(1)
  await page.goBack({ timeout: 3 * SLOW_CONTAINER_MS }).catch(() => null)
  await expect.poll(() => asked).toEqual([expect.stringMatching(/^beforeunload:/)])
  await expect(page).toHaveURL(new RegExp(`/projects/${LONG_NAME}\\?tab=guidance$`))
  expect(await page.evaluate(() => window.navigation.entries().length)).toBe(1)
  await page.getByTestId("tab-overview").click()
  await page.getByRole("button", { name: fr.browser.turnOn }).click()
  await expect(page.getByTestId("job-browserOn").first()).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active", SETTLED)
  await page.getByTestId("tab-guidance").click()
  await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
})

test("comes back to the project after leaving it by a link with an unsaved draft, stepping back through its entries without asking", async ({ page }) => {
  await openFromList(page)
  await fillEditor(page, DRAFT)
  const asked = answerDialogs(page, true)
  await back(page).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(asked).toEqual([`confirm:${fr.leave.confirm}`])
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await expect(page.getByRole("heading", { level: 1, name: NAME })).toBeVisible(SETTLED)
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
  await page.goBack()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  expect(asked).toHaveLength(1)
})

test("leaves without asking once the draft is undone", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=guidance`)
  const draft = editor(page).getByRole("textbox")
  const original = await draft.inputValue()
  await fillEditor(page, DRAFT)
  await fillEditor(page, original)
  const asked = answerDialogs(page, false)
  await back(page).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
  expect(asked).toEqual([])
})

test("keeps an upload in progress through tab changes, an unreadable project and repository path, with browsing disabled meanwhile, and asks before leaving until it ends", async ({ page }) => {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname.startsWith("/api/files/"),
    async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      await held
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) })
    }
  )
  await page.goto(`/projects/${LONG_NAME}?tab=files`)
  await expect(page.getByTestId("file-README.md")).toBeVisible()
  await page.getByTestId("files-upload-input").setInputFiles({ name: "held.txt", mimeType: "text/plain", buffer: Buffer.from("held") })
  const uploading = page.getByTestId("files-uploading")
  const reload = page.getByTestId("files").getByRole("button", { name: fr.files.reload })
  await expect(uploading).toBeVisible()

  await rerender(page, LONG_NAME, "files")
  await expect(uploading).toBeVisible()
  updateProject(LONG_NAME, { instanceUnreadable: true })
  await rerender(page, LONG_NAME, "files")
  await expect(page.getByTestId("project-header-error")).toBeVisible()
  await expect(page.getByTestId("panel-files").getByTestId("project-read-error")).toBeVisible()
  await expect(page.getByTestId("panel-files").getByTestId("retained-stale")).toBeVisible()
  await expect(uploading).toBeVisible()
  updateProject(LONG_NAME, { instanceUnreadable: undefined, unreadable: [REPO_PATH_FILE] })
  await rerender(page, LONG_NAME, "files")
  await expect(page.getByTestId("files-unavailable")).toBeVisible()
  await expect(uploading).toBeVisible()

  const asked = answerDialogs(page, false)
  await back(page).click()
  expect(asked).toEqual([`confirm:${fr.leave.confirm}`])
  release()
  await expect(uploading).toBeHidden()
  await expect(page.getByTestId("panel-files").locator('[aria-busy="false"]')).toHaveCount(1, SETTLED)
  await expect(reload).toBeDisabled()
  await expect(page.getByTestId("file-README.md").getByRole("button").first()).toBeDisabled()
  updateProject(LONG_NAME, { unreadable: undefined })
  await rerender(page, LONG_NAME, "files")
  await expect(page.getByTestId("panel-files").getByTestId("retained-stale")).toHaveCount(0)
  await expect(reload).toBeEnabled()
  await back(page).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
  expect(asked).toHaveLength(1)
})

test("lets a navigation away finish when a failed job ends meanwhile, instead of opening the operations tab", async ({ page }) => {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.has("_rsc"),
    async (route) => {
      await held
      await route.continue()
    }
  )
  await page.goto(`/projects/${LONG_NAME}?tab=overview`)
  await page.getByRole("button", { name: fr.browser.turnOn }).click()
  const job = page.getByTestId("job-browserOn").first()
  await expect(job).toHaveAttribute("data-state", "running", SETTLED)
  await back(page).click()
  await expect(job).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await page.waitForTimeout(2 * SLOW_CONTAINER_MS)
  release()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible(SETTLED)
  await expect(page).toHaveURL(/\/$/)
})

test("resumes the automatic switch to Operations once a logout that fails has left the admin on the project", async ({ page }) => {
  let failing = false
  await page.route(
    (url) => url.pathname === `/projects/${LONG_NAME}`,
    (route) => (failing && route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue())
  )
  await page.goto(`/projects/${LONG_NAME}?tab=overview`)
  failing = true
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitem", { name: fr.nav.logout }).click()
  await page.getByRole("button", { name: fr.errorPage.retry }).click()
  failing = false
  await expect(page.getByRole("heading", { level: 1, name: LONG_NAME })).toBeVisible(SETTLED)
  await page.getByRole("button", { name: fr.browser.turnOn }).click()
  await expect(page.getByTestId("job-browserOn").first()).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active", SETTLED)
})

async function withInstructions(change: (file: string) => Promise<void>) {
  const file = inRootfs(NAME, INSTRUCTION_FILES.claude)
  const original = readFileSync(file, "utf8")
  try {
    await change(file)
  } finally {
    writeFileSync(file, original)
  }
}

test("adopts a newer version of the file read after a failed read when nothing is being edited", async ({ page }) => {
  await withInstructions(async (file) => {
    await page.goto(`/projects/${NAME}?tab=guidance`)
    await expect(editor(page).getByRole("textbox")).toHaveValue(readFileSync(file, "utf8"))
    updateProject(NAME, { unreadable: [INSTRUCTION_FILES.claude] })
    await rerender(page, NAME, "guidance")
    await expect(page.getByTestId("instructions-claude-unreadable")).toBeVisible()
    writeFileSync(file, "# Changed in the container\n")
    updateProject(NAME, { unreadable: undefined })
    await rerender(page, NAME, "guidance")
    await expect(editor(page).getByRole("textbox")).toHaveValue("# Changed in the container\n")
    await expect(page.getByTestId("instructions-claude-changed")).toHaveCount(0)
    await expect(save(page)).toBeDisabled()
  })
})

test("keeps a draft when the file changed since it was read, and lets the admin reload the file or save the draft in its place", async ({ page }) => {
  await withInstructions(async (file) => {
    await typeDraft(page)
    writeFileSync(file, "# Changed in the container\n")
    await rerender(page, NAME, "guidance")
    const changed = page.getByTestId("instructions-claude-changed")
    await expect(changed).toContainText(fr.instructions.changed)
    await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
    await expect(save(page)).toBeDisabled()
    await changed.getByRole("button", { name: fr.instructions.keepDraft }).click()
    await expect(changed).toHaveCount(0)
    await save(page).click()
    await expect(editor(page).getByText(fr.instructions.saved, { exact: true })).toBeVisible()
    expect(readFileSync(file, "utf8")).toBe(DRAFT)

    await fillEditor(page, `${DRAFT} again`)
    writeFileSync(file, "# Changed once more\n")
    await rerender(page, NAME, "guidance")
    await changed.getByRole("button", { name: fr.instructions.reload }).click()
    await expect(editor(page).getByRole("textbox")).toHaveValue("# Changed once more\n")
    await expect(save(page)).toBeDisabled()
  })
})

test("refuses to save over a file that changed without any re-render, then shows the choice", async ({ page }) => {
  await withInstructions(async (file) => {
    await typeDraft(page)
    writeFileSync(file, "# Changed in the container\n")
    await save(page).click()
    await expect(editor(page).getByRole("alert")).toContainText(fr.errors.instructionsChanged)
    await expect(page.getByTestId("instructions-claude-changed")).toBeVisible(SETTLED)
    expect(readFileSync(file, "utf8")).toBe("# Changed in the container\n")
    await expect(editor(page).getByRole("textbox")).toHaveValue(DRAFT)
  })
})

test("shows and clears the tailnet banner and the service links with plain tab changes", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=overview`)
  const banner = page.getByTestId("tailnet-domain-unreadable")
  const signoz = page.getByRole("navigation", { name: fr.nav.services }).getByRole("link", { name: fr.services.signoz })
  await expect(signoz).toBeVisible()
  writeFileSync(FIXTURE_TAILSCALE_DOWN, "")
  await rerender(page, NAME, "operations")
  await expect(banner).toBeVisible(SETTLED)
  await expect(signoz).toHaveCount(0)
  rmSync(FIXTURE_TAILSCALE_DOWN)
  await rerender(page, NAME, "operations")
  await expect(banner).toHaveCount(0, SETTLED)
  await expect(signoz).toBeVisible()
})

test("shows an unreadable repository path in the Happier section instead of hiding the session folder", async ({ page }) => {
  updateProject(NAME, { unreadable: [REPO_PATH_FILE] })
  await page.goto(`/projects/${NAME}?tab=connections`)
  await expect(page.getByTestId("happier-repo-unreadable")).toContainText(REPO_PATH_FILE)
  await expect(page.getByTestId("happier-session-dir")).toHaveCount(0)
})

test("follows a file restored to the version before a save, adopting it without a draft and asking with one", async ({ page }) => {
  await withInstructions(async (file) => {
    await page.goto(`/projects/${NAME}?tab=guidance`)
    const text = editor(page).getByRole("textbox")
    const original = await text.inputValue()
    await fillEditor(page, "# Saved version\n")
    await save(page).click()
    await expect(editor(page).getByText(fr.instructions.saved, { exact: true })).toBeVisible()
    writeFileSync(file, original)
    await rerender(page, NAME, "guidance")
    await expect(text).toHaveValue(original)
    await expect(page.getByTestId("instructions-claude-changed")).toHaveCount(0)

    await fillEditor(page, "# Saved again\n")
    await save(page).click()
    await expect(editor(page).getByText(fr.instructions.saved, { exact: true })).toBeVisible()
    writeFileSync(file, original)
    await fillEditor(page, DRAFT)
    await rerender(page, NAME, "guidance")
    await expect(page.getByTestId("instructions-claude-changed")).toBeVisible()
    await expect(text).toHaveValue(DRAFT)
    await page.getByTestId("instructions-claude-changed").getByRole("button", { name: fr.instructions.reload }).click()
    await expect(text).toHaveValue(original)
  })
})

test("ignores a read that started before a save and arrived after it, keeping the saved text", async ({ page }) => {
  await withInstructions(async (file) => {
    updateProject(NAME, { execDelayMs: undefined })
    await page.goto(`/projects/${NAME}?tab=guidance`)
    const text = editor(page).getByRole("textbox")
    const original = await text.inputValue()
    await fillEditor(page, "# Saved while a read was on its way\n")
    updateProject(NAME, { readDelayMs: 1500 })
    await page.getByRole("button", { name: fr.nav.menu }).click()
    await page.getByRole("menuitemradio", { name: en.locales.en }).click()
    await page.waitForTimeout(300)
    await save(page).click()
    await expect(editor(page).getByText(fr.instructions.saved, { exact: true })).toBeVisible()
    expect(readFileSync(file, "utf8")).toBe("# Saved while a read was on its way\n")
    await expect(page.getByRole("button", { name: en.instructions.save }).first()).toBeVisible(SETTLED)
    await page.waitForTimeout(500)
    await expect(text).toHaveValue("# Saved while a read was on its way\n")
    await expect(text).not.toHaveValue(original)
    await expect(page.getByTestId("instructions-claude-changed")).toHaveCount(0)
    await expect(editor(page).getByText(en.instructions.saved, { exact: true })).toBeVisible()
    updateProject(NAME, { readDelayMs: undefined })
  })
})

test("lets exactly one of two saves from the same version win, the other told the file changed", async ({ page, context }) => {
  await withInstructions(async (file) => {
    const other = await context.newPage()
    for (const shot of [page, other]) await shot.goto(`/projects/${NAME}?tab=guidance`)
    await fillEditor(page, "# From the first page\n")
    await fillEditor(other, "# From the second page\n")
    await Promise.all([save(page).click(), save(other).click()])
    const outcomes = await Promise.all(
      [page, other].map(async (shot) => {
        await expect(editor(shot).getByText(fr.instructions.saved, { exact: true }).or(editor(shot).getByRole("alert"))).toBeVisible(SETTLED)
        return (await editor(shot).getByRole("alert").count()) === 0 ? await editor(shot).getByRole("textbox").inputValue() : null
      })
    )
    const winners = outcomes.filter((outcome) => outcome !== null)
    expect(winners).toHaveLength(1)
    expect(readFileSync(file, "utf8")).toBe(winners[0])
    const loser = outcomes[0] === null ? page : other
    await expect(editor(loser).getByRole("alert")).toContainText(fr.errors.instructionsChanged)
    await other.close()
  })
})

test("follows the installation time zone on each page render, banner and dates formatted in the browser together", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=operations`)
  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.setupRun }).click()
  const started = page.getByTestId("job-started").first()
  await expect(started).toBeVisible(SETTLED)
  await expect(started).not.toContainText("UTC")
  try {
    writeHost("noTimezone")
    await rerender(page, NAME, "operations")
    await expect(page.getByTestId("zone-unknown")).toBeVisible(SETTLED)
    await expect(started).toContainText("UTC")
  } finally {
    writeHost("fresh")
  }
  await rerender(page, NAME, "operations")
  await expect(page.getByTestId("zone-unknown")).toHaveCount(0, SETTLED)
  await expect(started).not.toContainText("UTC")
})

test("refuses to save through a file that became a link after it was read, writing nothing", async ({ page }) => {
  await withInstructions(async (file) => {
    await typeDraft(page)
    const original = readFileSync(file, "utf8")
    renameSync(file, `${file}.copy`)
    symlinkSync(`${file}.copy`, file)
    try {
      await save(page).click()
      await expect(editor(page).getByRole("alert")).toContainText(fr.errors.instructionsNotRegular)
      expect(lstatSync(file).isSymbolicLink()).toBe(true)
      expect(readFileSync(`${file}.copy`, "utf8")).toBe(original)
    } finally {
      rmSync(file)
      renameSync(`${file}.copy`, file)
    }
  })
})

test("captures the kept and failing states of a project and of the tailnet", async ({ context }) => {
  const keptDraft = (change: Parameters<typeof updateProject>[1]) => async (shot: Page) => {
    updateProject(NAME, RESET)
    updateProject(NAME, { execDelayMs: SLOW_CONTAINER_MS })
    await shot.goto(`/projects/${NAME}?tab=guidance`)
    await fillEditor(shot, DRAFT)
    updateProject(NAME, change)
    await rerender(shot, NAME, "guidance")
    await expect(shot.getByTestId("panel-guidance").getByTestId("retained-stale").first()).toBeVisible()
  }
  await shoot(context, "project-guidance-draft-unreadable", keptDraft({ unreadable: [INSTRUCTION_FILES.claude] }))
  await shoot(context, "project-read-failure", keptDraft({ instanceUnreadable: true }))
  await shoot(context, "project-stopped-kept", keptDraft({ status: "Stopped" }))
  updateProject(NAME, RESET)
  await withInstructions(async (file) => {
    await shoot(context, "project-guidance-changed", async (shot) => {
      writeFileSync(file, readFileSync(file, "utf8").replace("# Changed in the container\n", ""))
      await shot.goto(`/projects/${NAME}?tab=guidance`)
      await fillEditor(shot, DRAFT)
      writeFileSync(file, `# Changed in the container\n${readFileSync(file, "utf8")}`)
      await rerender(shot, NAME, "guidance")
      await expect(shot.getByTestId("instructions-claude-changed")).toBeVisible()
    })
  })
  updateProject(NAME, { unreadable: [REPO_PATH_FILE] })
  await shoot(context, "project-happier-repo-unreadable", async (shot) => {
    await shot.goto(`/projects/${NAME}?tab=connections`)
    await expect(shot.getByTestId("happier-repo-unreadable")).toBeVisible()
    await expect(shot.locator('[data-testid^="cli-"] [data-state="loading"]')).toHaveCount(0)
  })
  updateProject(NAME, RESET)
  writeFileSync(FIXTURE_TAILSCALE_DOWN, "")
  await shoot(context, "tailnet-down-projects", async (shot) => {
    await shot.goto("/")
    await expect(shot.getByTestId("tailnet-domain-unreadable")).toBeVisible()
  })
  await shoot(context, "tailnet-down-project", async (shot) => {
    await shot.goto(`/projects/${NAME}`)
    await expect(shot.getByTestId("tailnet-domain-unreadable")).toBeVisible()
    await expect(shot.getByRole("heading", { level: 1, name: NAME })).toBeVisible()
    await expect(shot.getByTestId("project-header-tailscale")).toHaveText(`${fr.project.tailscale} ${fr.projects.none}`)
  })
})
