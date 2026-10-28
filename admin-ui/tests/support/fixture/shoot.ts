import { join } from "node:path"
import { expect, type BrowserContext, type Page } from "@playwright/test"
import fr from "../../../messages/fr.json" with { type: "json" }
import { E2E_PASSWORD } from "../e2e"

export const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } } as const

export type Viewport = keyof typeof VIEWPORTS

const OUT = join(import.meta.dirname, "../../../test-results/screenshots")

export async function login(page: Page) {
  await page.goto("/login")
  await page.getByLabel(fr.login.password).fill(E2E_PASSWORD)
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
}

export async function trackCspViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const violations: string[] = []
    Object.defineProperty(window, "cspViolations", { value: violations })
    document.addEventListener("securitypolicyviolation", (event) => violations.push(`${event.effectiveDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`))
  })
}

export const cspViolations = (page: Page) => page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations)

export async function shoot(context: BrowserContext, name: string, open: (page: Page, viewport: Viewport) => Promise<void>, { fullPage = true, only }: { fullPage?: boolean; only?: Viewport } = {}) {
  for (const [viewport, size] of Object.entries(VIEWPORTS) as [Viewport, (typeof VIEWPORTS)[Viewport]][]) {
    if (only && only !== viewport) continue
    const page = await context.newPage()
    await trackCspViolations(page)
    await page.setViewportSize(size)
    await open(page, viewport)
    expect.soft(await cspViolations(page), `${name} breaks the content security policy at ${viewport} width`).toEqual([])
    await page.screenshot({ path: join(OUT, `${viewport}-${name}.png`), fullPage, animations: "disabled" })
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways at ${viewport} width`).toBe(0)
    await page.close()
  }
}
