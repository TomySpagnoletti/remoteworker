import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createTranslator } from "next-intl"
import { describe, expect, it } from "vitest"
import { LOCALES, parseAcceptLanguage, resolveLocale } from "@/i18n/locales"
import { BACKUP_MESSAGES } from "@/lib/backups"

type Catalog = { [key: string]: string | Catalog }

const directory = join(import.meta.dirname, "../../messages")
const catalogs = Object.fromEntries(LOCALES.map((locale) => [locale, JSON.parse(readFileSync(join(directory, `${locale}.json`), "utf8")) as Catalog]))

function flatten(catalog: Catalog, prefix = ""): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === "string") entries.set(path, value)
    else for (const [nested, text] of flatten(value, path)) entries.set(nested, text)
  }
  return entries
}

function argumentNames(elements: MessageFormatElement[]): string[] {
  return elements.flatMap((element) => [...("value" in element && element.type !== TYPE.literal && element.type !== TYPE.tag ? [element.value] : []), ...("options" in element ? Object.values(element.options).flatMap((option) => argumentNames(option.value)) : []), ...("children" in element ? argumentNames(element.children) : [])])
}

function placeholders(text: string): string[] {
  return [...new Set(argumentNames(parse(text, { ignoreTag: false })))].sort()
}

describe("message catalogs", () => {
  it("has one catalog per locale and no other", () => {
    expect(readdirSync(directory).sort()).toEqual(LOCALES.map((locale) => `${locale}.json`).sort())
  })

  const [reference, ...others] = LOCALES
  const referenceEntries = flatten(catalogs[reference])

  it.each(others)(`%s has exactly the keys of ${reference}`, (locale) => {
    const entries = flatten(catalogs[locale])
    expect([...entries.keys()].filter((key) => !referenceEntries.has(key))).toEqual([])
    expect([...referenceEntries.keys()].filter((key) => !entries.has(key))).toEqual([])
  })

  it.each(others)(`%s uses the same placeholders as ${reference}`, (locale) => {
    const entries = flatten(catalogs[locale])
    for (const [key, text] of referenceEntries) expect(placeholders(entries.get(key) ?? ""), key).toEqual(placeholders(text))
  })

  it.each(LOCALES)("%s formats every message with its placeholders and <code> as its only tag", (locale) => {
    const t = createTranslator({
      locale,
      messages: catalogs[locale],
      onError: (error) => {
        throw error
      },
    })
    for (const [key, text] of flatten(catalogs[locale])) {
      expect([...text.matchAll(/<\/?(\w+)>/g)].map((match) => match[1]).filter((tag) => tag !== "code"), key).toEqual([])
      const values = Object.fromEntries([...text.matchAll(/\{(\w+)\s*[,}]/g)].map((match) => [match[1], 1]))
      const format = () => (text.includes("<code>") ? (t.rich as (key: string, values: object) => unknown)(key, { ...values, code: (chunks: unknown) => chunks }) : (t as (key: string, values: object) => string)(key, values))
      expect(format, key).not.toThrow()
    }
  })

  it.each(LOCALES)("%s has no empty message", (locale) => {
    for (const [key, text] of flatten(catalogs[locale])) expect(text.trim(), key).not.toBe("")
  })

  it.each(LOCALES)("%s names every step of scripts/worker-backup that reports a failure of a run, and no other", (locale) => {
    const script = readFileSync(join(import.meta.dirname, "../../worker-scripts/worker-backup"), "utf8")
    const steps = [...new Set([...script.matchAll(/"\$MODE:([a-z-]+)"/g)].map((match) => match[1]))].sort()
    expect(steps.length).toBeGreaterThan(5)
    expect(Object.keys((catalogs[locale].backups as Catalog).step).sort()).toEqual(steps)
  })

  it.each(LOCALES)("%s translates every backup message code of worker-backup-helper with exactly its arguments, and no other code", (locale) => {
    const translated = (catalogs[locale].backups as Catalog).message as Record<string, string>
    expect(Object.keys(translated).sort()).toEqual(Object.keys(BACKUP_MESSAGES).sort())
    for (const [code, names] of Object.entries(BACKUP_MESSAGES)) expect(placeholders(translated[code]), code).toEqual([...names].sort())
  })
})

describe("locale resolution", () => {
  it("keeps the language chosen with the switcher over the browser preferences", () => {
    expect(resolveLocale("fr", parseAcceptLanguage("en-US,en;q=0.9"))).toBe("fr")
    expect(resolveLocale("en", parseAcceptLanguage("fr-FR"))).toBe("en")
  })

  it("takes the first supported language of Accept-Language by quality, then order", () => {
    expect(resolveLocale(undefined, parseAcceptLanguage("de-DE,fr-FR;q=0.8,en;q=0.9"))).toBe("en")
    expect(resolveLocale(undefined, parseAcceptLanguage("fr-CA,en;q=0.5"))).toBe("fr")
    expect(resolveLocale(undefined, parseAcceptLanguage("en;q=0,FR"))).toBe("fr")
  })

  it("uses English, the documented default, for any other language, a missing header or an unknown cookie", () => {
    expect(resolveLocale(undefined, parseAcceptLanguage("de-DE,es;q=0.8"))).toBe("en")
    expect(resolveLocale(undefined, parseAcceptLanguage(null))).toBe("en")
    expect(resolveLocale("de", parseAcceptLanguage("de"))).toBe("en")
  })

  it("reads browser language lists as given", () => {
    expect(resolveLocale(undefined, ["fr-FR", "en-US"])).toBe("fr")
  })
})
