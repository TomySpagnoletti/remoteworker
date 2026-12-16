import { expect, type Locator, type Page } from "@playwright/test"

async function box(locator: Locator) {
  await expect(locator).toBeVisible()
  return (await locator.boundingBox())!
}

async function chips(page: Page) {
  return { repo: await box(page.getByTestId("project-header-repo")), tailscale: await box(page.getByTestId("project-header-tailscale")) }
}

export async function expectHeaderChipsOnOneLine(page: Page) {
  const { repo, tailscale } = await chips(page)
  expect(tailscale.x, "the Tailscale name sits beside the repository").toBeGreaterThan(repo.x + repo.width)
}

export async function expectHeaderChipsApart(page: Page) {
  const title = await box(page.getByTestId("project-title"))
  const { repo, tailscale } = await chips(page)
  expect(tailscale.x >= repo.x + repo.width || tailscale.y >= repo.y + repo.height, "the Tailscale name follows the repository on its line or wraps below it, never over it").toBe(true)
  expect(Math.max(repo.x + repo.width, tailscale.x + tailscale.width), "the repository and the Tailscale name stay inside the title block").toBeLessThanOrEqual(title.x + title.width)
}

export async function expectReasonUnderActions(page: Page) {
  const actions = await box(page.getByTestId("project-actions"))
  const reason = await box(page.getByTestId("disabled-reason"))
  expect(reason.y, "the reason starts below the action buttons").toBeGreaterThanOrEqual(actions.y + actions.height)
  expect(Math.abs(reason.x + reason.width - (actions.x + actions.width)), "the reason shares the right edge of the action buttons").toBeLessThan(1)
}
