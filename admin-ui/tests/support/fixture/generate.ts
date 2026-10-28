import { execFileSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { parseAutomation, type AutomationReport } from "@/lib/automation"
import { parseBackupSummary, type BackupSummary } from "@/lib/backups"
import { AUTOMATION_FILE, BACKUP_SUMMARY_FILE, INTEGRITY_STATUS_FILE, REFRESH_STATUS_FILE, RETRY_STATUS_FILE } from "@/lib/site"
import { parseRefreshStatus } from "@/lib/worker/parse"

export type HostState = "fresh" | "stale" | "noTimezone" | "unlabelled" | "packageListsFailed" | "unreadableContainer" | "missing"

const GENERATOR = join(import.meta.dirname, "automation-sample.py")
const STALE_S = 6 * 3600

export function generateHost(root: string, state: HostState, projects: { name: string; status: string }[], now = new Date()): { automation: AutomationReport | null; summary: BackupSummary } {
  const at = Math.floor(now.getTime() / 1000) - (state === "stale" ? STALE_S : 0)
  execFileSync("python3", [GENERATOR, root, String(at), state === "missing" ? "fresh" : state, projects.map((project) => `${project.name}:${project.status}`).join(",")], { env: { ...process.env, TZ: "Europe/Paris" }, stdio: ["ignore", "ignore", "pipe"] })
  const file = (path: string) => readFileSync(join(root, path), "utf8")
  const automation = parseAutomation(file(AUTOMATION_FILE))
  const summary = parseBackupSummary(file(BACKUP_SUMMARY_FILE))
  for (const path of [REFRESH_STATUS_FILE, RETRY_STATUS_FILE, INTEGRITY_STATUS_FILE]) if (!parseRefreshStatus(file(path))) throw new Error(`fixture ${path} does not parse`)
  if (state !== "missing") return { automation, summary }
  rmSync(join(root, AUTOMATION_FILE))
  return { automation: null, summary }
}
