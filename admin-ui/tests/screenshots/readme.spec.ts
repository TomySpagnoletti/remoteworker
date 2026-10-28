import { expect, test } from "@playwright/test"
import en from "../../messages/en.json" with { type: "json" }
import { LOCALE_COOKIE } from "@/i18n/locales"
import { login, shoot, VIEWPORTS } from "../support/fixture/shoot"

const NAME = "alpha"
const BOTTOM_MARGIN = 48

test("captures the English project page in light and dark for the README", async ({ page, context, baseURL }) => {
  await login(page)
  await context.addCookies([{ name: LOCALE_COOKIE, value: "en", url: baseURL! }])
  for (const colorScheme of ["light", "dark"] as const) {
    await shoot(
      context,
      `readme-project-${colorScheme}`,
      async (shot) => {
        await shot.emulateMedia({ colorScheme })
        await shot.goto(`/projects/${NAME}?tab=overview`)
        await expect(shot.getByTestId("panel-overview")).toBeVisible()
        await expect(shot.getByRole("tab", { name: en.project.tabs.overview })).toHaveAttribute("data-state", "active")
        await expect(shot.locator("html")).toHaveClass(new RegExp(`\\b${colorScheme}\\b`))
        const panel = (await shot.getByTestId("panel-overview").boundingBox())!
        await shot.setViewportSize({ width: VIEWPORTS.desktop.width, height: Math.ceil(panel.y + panel.height + BOTTOM_MARGIN) })
      },
      { fullPage: false, only: "desktop" }
    )
  }
})
