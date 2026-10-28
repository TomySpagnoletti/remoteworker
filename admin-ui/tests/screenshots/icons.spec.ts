import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "@playwright/test"

const APP = join(import.meta.dirname, "../../app")

test("links the app icons from the login page and serves them without a session", async ({ page, request }) => {
  await page.goto("/login")
  const icon = await page.locator('head link[rel="icon"][type="image/svg+xml"]').getAttribute("href")
  const apple = await page.locator('head link[rel="apple-touch-icon"]').getAttribute("href")
  expect(await page.locator('head link[href^="/favicon.ico"]').count()).toBe(0)
  for (const [href, type, file] of [[icon, "image/svg+xml", "icon.svg"], [apple, "image/png", "apple-icon.png"]] as const) {
    expect(href, file).toMatch(new RegExp(`^/${file.replace(".", "\\.")}\\?`))
    const response = await request.get(href!, { maxRedirects: 0 })
    expect(response.status(), file).toBe(200)
    expect(response.headers()["content-type"], file).toContain(type)
    expect(Buffer.compare(await response.body(), readFileSync(join(APP, file))), file).toBe(0)
  }
})
