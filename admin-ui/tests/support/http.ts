import type { BrowserContext } from "@playwright/test"

export type HeaderList = { name: string; value: string }[]

export const headerValues = (headers: HeaderList, name: string) => headers.filter((header) => header.name.toLowerCase() === name).map((header) => header.value)

export async function sessionCookie(context: BrowserContext): Promise<{ cookie: string }> {
  return { cookie: (await context.cookies()).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") }
}
