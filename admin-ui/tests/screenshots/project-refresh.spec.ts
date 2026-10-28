import { expect, test, type ElementHandle, type Page } from "@playwright/test"
import fr from "../../messages/fr.json" with { type: "json" }
import { login } from "../support/fixture/shoot"
import { LONG_NAME, updateProject } from "../support/fixture/world"

const NAME = "alpha"
const SLOW_CONTAINER_MS = 700

test.beforeEach(async ({ page }) => {
  await login(page)
  for (const project of [NAME, LONG_NAME]) updateProject(project, { execDelayMs: SLOW_CONTAINER_MS })
})

test.afterEach(() => {
  for (const project of [NAME, LONG_NAME]) updateProject(project, { execDelayMs: undefined })
})

const newest = (page: Page) => page.getByTestId("job-list").locator(":scope > li").first()

async function newestJob(page: Page): Promise<ElementHandle<Node> | null> {
  await expect(page.getByTestId("panel-operations")).toBeAttached()
  return (await newest(page).count()) === 0 ? null : await newest(page).elementHandle()
}

async function jobAfter(page: Page, before: ElementHandle<Node> | null) {
  await expect.poll(() => page.evaluate((previous: Node | null) => document.querySelector('[data-testid="job-list"] > li') !== previous, before), { timeout: 10 * SLOW_CONTAINER_MS }).toBe(true)
  return newest(page)
}

test("lists a job started while a slow page refresh is in flight, then clears the busy state when it ends", async ({ page }) => {
  await page.goto(`/projects/${NAME}`)
  const before = await newestJob(page)
  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.setupRun }).click()
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  const started = await jobAfter(page, before)
  await expect(started).toHaveAttribute("data-testid", "job-provision")
  await expect(started).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await page.getByTestId("tab-connections").click()
  await page.getByTestId("agent-claude").getByRole("button", { name: fr.agents.reconnect }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=operations$`))
  const login = page.getByTestId("job-claudeLogin").first()
  await expect(login).toHaveAttribute("data-state", "running", { timeout: 10 * SLOW_CONTAINER_MS })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-busy", "")
  await expect(page.getByRole("button", { name: fr.updates.agents })).toBeDisabled()
  await login.getByRole("button", { name: fr.jobs.cancel }).click()
  await expect(login).toHaveAttribute("data-state", "cancelled", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).not.toHaveAttribute("data-busy", "", { timeout: 10 * SLOW_CONTAINER_MS })
  await expect(page.getByRole("button", { name: fr.updates.agents })).toBeEnabled()
})

test("lists a job started from the operations tab itself", async ({ page }) => {
  await page.goto(`/projects/${NAME}?tab=operations`)
  const before = await newestJob(page)
  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.setupRun }).click()
  const started = await jobAfter(page, before)
  await expect(started).toHaveAttribute("data-testid", "job-provision")
  await expect(started).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).not.toHaveAttribute("data-busy", "", { timeout: 10 * SLOW_CONTAINER_MS })
})

test.describe("regression guards", () => {
  test("keeps the last of quick successive tab clicks and the draft of a kept tab, in the address and on screen", async ({ page }) => {
    await page.goto(`/projects/${NAME}?tab=guidance`)
    const draft = page.getByTestId("instructions-claude").getByRole("textbox")
    await expect(page.getByTestId("instructions-claude")).toHaveAttribute("data-hydrated", "true")
    await draft.fill("Draft kept across tab changes")
    await expect(draft).toHaveValue("Draft kept across tab changes")
    for (const tab of ["connections", "files", "screen", "operations", "guidance", "overview"]) await page.getByTestId(`tab-${tab}`).click()
    await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=overview$`))
    await expect(page.getByTestId("tab-overview")).toHaveAttribute("data-state", "active")
    await expect(page.getByTestId("panel-overview")).toBeVisible()
    await page.getByTestId("tab-guidance").click()
    await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=guidance$`))
    await expect(draft).toHaveValue("Draft kept across tab changes")
  })

  test("opens the operations tab on a failed job that started elsewhere, with the page state of its end", async ({ page }) => {
    await page.goto(`/projects/${LONG_NAME}?tab=overview`)
    await page.getByRole("button", { name: fr.browser.turnOn }).click()
    const job = page.getByTestId("job-browserOn").first()
    await expect(job).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
    await expect(page).toHaveURL(new RegExp(`/projects/${LONG_NAME}\\?tab=operations$`))
    await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
    await expect(page.getByTestId("tab-operations")).not.toHaveAttribute("data-busy", "", { timeout: 10 * SLOW_CONTAINER_MS })
    await expect(page.getByRole("button", { name: fr.updates.agents })).toBeEnabled()
  })
})
