import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { automationStatus, mechanism } from "@/lib/automation"
import { AUTOMATION_FILE } from "@/lib/site"
import { generateHost } from "../support/fixture/generate"

const root = mkdtempSync(join(tmpdir(), "fixture-generator-"))
const PROJECTS = [
  { name: "alpha", status: "Running" },
  { name: "bravo", status: "Running" },
  { name: "charlie", status: "Stopped" },
]

afterAll(() => rmSync(root, { recursive: true, force: true }))

// a fixed instant away from the 06:00 and 18:00 UTC package list runs, whose random delay would leave a container pending
const NOW = new Date("2026-10-07T12:30:00Z")

const run = (state: Parameters<typeof generateHost>[1]) => generateHost(join(root, state), state, PROJECTS, NOW)

describe("screenshot fixture generator, through the real worker-metrics and worker-backup-helper", () => {
  it("produces a fresh report the interface reads, every mechanism readable, backups coherent with the summary", () => {
    const { automation, summary } = run("fresh")
    expect("report" in automationStatus(JSON.stringify(automation), NOW.getTime())).toBe(true)
    expect(automation!.mechanisms.filter((entry) => "error" in entry || entry.verdict === "n/a")).toEqual([])
    expect(automation!.mechanisms.length).toBeGreaterThanOrEqual(17)
    for (const mode of ["nightly", "weekly"] as const) {
      const entry = mechanism(automation!, `backup-${mode}`)!
      const latest = summary.modes[mode].latest!
      expect(entry.verdict === "ok", mode).toBe(latest.outcome === "complete")
      expect("last_run" in entry && entry.last_run.detail).toEqual({ code: "backup_run", args: { run: latest.run, outcome: latest.outcome } })
    }
    expect(summary.modes.weekly.latest).toMatchObject({ outcome: "partial", committed: true, failures: [{ step: "weekly:restore" }] })
    expect(summary.integrity.restore).toMatchObject({ ok: false })
  })

  it("produces the stale, missing, zone-less and unlabelled variants through the same code", () => {
    expect(automationStatus(JSON.stringify(run("stale").automation), NOW.getTime())).toMatchObject({ error: "stale" })
    expect(run("missing").automation).toBeNull()
    const zoneless = run("noTimezone").automation!
    expect(JSON.parse(readFileSync(join(root, "noTimezone", AUTOMATION_FILE), "utf8")).timezone).toBeNull()
    expect(zoneless.mechanisms.some((entry) => "error" in entry)).toBe(true)
    expect(mechanism(run("unlabelled").automation!, "fixture-unlabelled-timer")).toBeDefined()
  })

  it("fails the package lists of admin and of a project while their security updates succeed", () => {
    run("packageListsFailed")
    const raw = JSON.parse(readFileSync(join(root, "packageListsFailed", AUTOMATION_FILE), "utf8")) as { mechanisms: { id: string; details: Record<string, unknown> }[] }
    const byId = (id: string) => raw.mechanisms.find((entry) => entry.id === id)!
    expect(byId("admin-security-updates")).toMatchObject({ verdict: "failed", reason: "package_lists", details: { package_lists: { verdict: "failed" } } })
    expect(byId("project-security-updates")).toMatchObject({ verdict: "failed", reason: "package_lists" })
    expect(byId("project-security-updates").details.package_lists).toBeUndefined()
    expect(byId("project-security-updates").details.instances).toMatchObject([
      { instance: "projects/alpha", verdict: "failed", reason: "package_lists", last_run: { outcome: "ok" }, package_lists: { verdict: "failed" } },
      { instance: "projects/bravo", verdict: "ok", reason: null, package_lists: { verdict: "ok" } },
    ])
  })

  it("keeps an unreadable project container to its own row, the run of worker-metrics failing with it", () => {
    const automation = run("unreadableContainer").automation!
    expect(mechanism(automation, "project-security-updates")).toMatchObject({ verdict: "failed", details: { instances: [{ instance: "projects/alpha", verdict: "failed" }, { instance: "projects/bravo", verdict: "n/a", reason: "state_unreadable", last_run: null, expected: null }] } })
    expect(mechanism(automation, "metrics")).toMatchObject({ verdict: "failed", last_run: { diagnostic: expect.stringContaining("projects/bravo") } })
    expect(mechanism(run("fresh").automation!, "metrics")).toMatchObject({ verdict: "ok" })
  })
})

describe("timer calendars copied by the fixture", () => {
  const check = (change: string) => {
    const script = `import importlib.machinery, importlib.util, sys\nspec = importlib.util.spec_from_loader("sample", importlib.machinery.SourceFileLoader("sample", sys.argv[1]))\nsample = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(sample)\n${change}\nsample.check_shipped_timers()\n`
    return spawnSync("python3", ["-I", "-c", script, join(import.meta.dirname, "../support/fixture/automation-sample.py")], { encoding: "utf8" })
  }

  it("match the timers shipped in scripts/, the distribution timers excepted", () => {
    expect(check("")).toMatchObject({ status: 0, stderr: "" })
  })

  it("refuse a listed timer that scripts/ no longer ships", () => {
    const renamed = check('sample.HOST_CALENDARS["worker-backup-sunday.timer"] = ("Sun *-*-* 01:00:00", 0)')
    expect(renamed.status).toBe(1)
    expect(renamed.stderr).toBe("worker-backup-sunday.timer is not shipped in scripts/ and is not a distribution timer: update the fixture\n")
  })
})
