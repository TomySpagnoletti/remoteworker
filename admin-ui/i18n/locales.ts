export const LOCALES = ["fr", "en"] as const

export type Locale = (typeof LOCALES)[number]

export const DEFAULT_LOCALE: Locale = "en"

export const LOCALE_COOKIE = "locale"

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value)
}

export function parseAcceptLanguage(header: string | null): string[] {
  if (!header) return []
  return header
    .split(",")
    .map((entry, index) => {
      const [tag, ...parameters] = entry.trim().split(";")
      const quality = parameters.map((parameter) => parameter.trim().match(/^q=([01](?:\.\d{0,3})?)$/)).find(Boolean)
      return { tag: tag.trim(), quality: quality ? Number(quality[1]) : 1, index }
    })
    .filter((entry) => entry.tag !== "" && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
    .map((entry) => entry.tag)
}

export function resolveLocale(chosen: string | undefined, preferences: readonly string[]): Locale {
  if (isLocale(chosen)) return chosen
  return preferences.map((tag) => tag.split("-")[0].toLowerCase()).find(isLocale) ?? DEFAULT_LOCALE
}
