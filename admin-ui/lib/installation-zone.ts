import { readFile } from "node:fs/promises"
import { cache } from "react"
import { AUTOMATION_FILE } from "@/lib/site"

export type ZoneProblem = "fileUnreadable" | "notJson" | "unreadableOnHost" | "missing" | "unknownZone"

export type InstallationZone = { zone: string } | { error: ZoneProblem; detail?: string }

export function parseInstallationZone(json: string): InstallationZone {
  let report: unknown
  try {
    report = JSON.parse(json)
  } catch (error) {
    return { error: "notJson", detail: error instanceof Error ? error.message : String(error) }
  }
  const zone = typeof report === "object" && report !== null && "timezone" in report ? report.timezone : undefined
  if (zone === null) return { error: "unreadableOnHost" }
  if (typeof zone !== "string" || zone === "") return { error: "missing" }
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone })
  } catch {
    return { error: "unknownZone", detail: zone }
  }
  return { zone }
}

export const installationZone = cache(async (): Promise<InstallationZone> => {
  try {
    return parseInstallationZone(await readFile(AUTOMATION_FILE, "utf8"))
  } catch (error) {
    return { error: "fileUnreadable", detail: error instanceof Error ? error.message : String(error) }
  }
})
