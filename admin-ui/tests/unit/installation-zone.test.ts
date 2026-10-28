import { createFormatter, createTranslator } from "next-intl"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { AUTOMATION_FILE } from "@/lib/site"
import { describe, expect, it } from "vitest"
import { parseInstallationZone } from "@/lib/installation-zone"
import { formatWhen, UNKNOWN_ZONE } from "@/lib/when"

describe("installation time zone", () => {
  it("is the timezone the automation report carries", () => {
    expect(parseInstallationZone('{"generated":"2026-10-06T23:03:32+02:00","timezone":"Europe/Paris","mechanisms":[]}')).toEqual({ zone: "Europe/Paris" })
    expect(parseInstallationZone('{"timezone":"Etc/UTC"}')).toEqual({ zone: "Etc/UTC" })
  })

  it.each([
    ['{"generated":"2026-10-06T23:03:32+02:00","mechanisms":[]}', { error: "missing" }],
    ['{"timezone":""}', { error: "missing" }],
    ['{"timezone":42}', { error: "missing" }],
    ['{"timezone":null}', { error: "unreadableOnHost" }],
    ['{"timezone":"Mars/Olympus"}', { error: "unknownZone", detail: "Mars/Olympus" }],
  ])("is an explicit error when missing or invalid: %s", (json, error) => {
    expect(parseInstallationZone(json)).toEqual(error)
  })

  it("is an explicit error when the report is not JSON", () => {
    expect(parseInstallationZone("{")).toMatchObject({ error: "notJson", detail: expect.any(String) })
  })

  it.each([
    ["fr", "unreadableOnHost", "/var/lib/worker-automation/automation.json indique un fuseau horaire de l'hôte illisible"],
    ["en", "unknownZone", "/var/lib/worker-automation/automation.json names an unknown time zone: Mars/Olympus"],
  ] as const)("is told in the language of the page (%s, %s)", (locale, problem, text) => {
    const t = createTranslator({ locale, messages: locale === "fr" ? fr : en, namespace: "zone.problem" })
    expect(t(problem, { path: AUTOMATION_FILE, detail: "Mars/Olympus" })).toBe(text)
  })
})

describe("dates", () => {
  const at = "2026-10-06T21:09:47Z"
  const format = (timeZone: string) => createFormatter({ locale: "fr", timeZone })

  it("are formatted in the installation's zone", () => {
    expect(formatWhen(format("Europe/Paris"), "Europe/Paris", at, "short")).toBe("06/10/2026 23:09")
    expect(formatWhen(format("America/New_York"), "America/New_York", at, "time")).toBe("17:09:47")
  })

  it("are shown as ISO labelled UTC while the zone is unknown, never in a silently assumed zone", () => {
    const unknown = format(UNKNOWN_ZONE)
    expect(formatWhen(unknown, UNKNOWN_ZONE, at, "short")).toBe("2026-10-06 21:09 UTC")
    expect(formatWhen(unknown, UNKNOWN_ZONE, at, "long")).toBe("2026-10-06 21:09 UTC")
    expect(formatWhen(unknown, UNKNOWN_ZONE, at, "day")).toBe("2026-10-06 UTC")
    expect(formatWhen(unknown, UNKNOWN_ZONE, at, "time")).toBe("21:09:47 UTC")
  })

  it("are formatted normally on a host whose zone really is UTC, without the unknown-zone rendering", () => {
    expect(formatWhen(format("Etc/UTC"), "Etc/UTC", at, "short")).toBe("06/10/2026 21:09")
    expect(formatWhen(format("UTC"), "UTC", at, "short")).toBe("06/10/2026 21:09")
  })
})
