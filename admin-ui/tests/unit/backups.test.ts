import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { parseBackupSummary, projectBackup, readBackupSummary, runDate, type BackupElement, type BackupMessage, type BackupRun } from "@/lib/backups"

const element = (overrides: Partial<BackupElement>): BackupElement => ({ element: "projects/alpha.tar", kind: "instance", group: "project", label: "alpha", project: "alpha", state: "committed", snapshot: "abc", snapshot_run: "run-20261004T134245Z", read_bytes: 10, added_bytes: 2, reasons: [], ...overrides })
const run = (mode: "nightly" | "weekly", elements: BackupElement[], overrides: Partial<BackupRun> = {}): BackupRun => ({ mode, run: "run-20261004T134245Z", started: "2026-10-04T15:42:45+02:00", finished: "2026-10-04T15:49:21+02:00", outcome: "complete", committed: true, manifest: "m", elements, failures: [], ...overrides })
const summary = (weekly: BackupRun | null, latest: BackupRun | null = weekly) => ({
  generated: "2026-10-04T15:49:21+02:00",
  modes: { nightly: { latest: null, committed: null }, weekly: { latest, committed: weekly } },
  integrity: { structure: { code: "structure_checked", args: {}, diagnostic: null, at: "2026-10-04T15:47:57+02:00", ok: true }, restore: { code: "restore_mismatch", args: { probe: "/etc/worker-pool.uuid", manifest: "4f2a9c1e" }, diagnostic: null, at: "2026-10-04T15:48:30+02:00", ok: false }, remote_hash: { code: "hashes_identical", args: { files: 1824 }, diagnostic: null, at: "2026-10-04T15:48:10+02:00", ok: true } },
})

const withReason = (value: ReturnType<typeof summary>, reason: unknown) => ({ ...value, modes: { ...value.modes, weekly: { latest: null, committed: run("weekly", [element({ reasons: [reason as BackupMessage] })]) } } })

describe("backup summary", () => {
  it("reads the contract of worker-backup, a failed latest run beside the last committed one", () => {
    const committed = run("weekly", [element({}), element({ element: "default/admin.tar", group: "system", label: "admin", project: null }), element({ element: "projects/beta.tar", label: "beta", project: "beta", state: "substitute", snapshot_run: "run-20260927T010000Z", read_bytes: null, added_bytes: null, reasons: [{ code: "left_out_kept", args: { run: "run-20261004T134245Z", causes: [{ code: "export_failed", args: {}, diagnostic: "incus export timed out" }], earlier: ["run-20260927T010000Z", null] }, diagnostic: null }] }), element({ element: "projects/gamma.tar", label: "gamma", project: "gamma", state: "missing", snapshot: null, snapshot_run: null, read_bytes: null, added_bytes: null })])
    const failed = run("weekly", [element({ state: "failed", snapshot: null, snapshot_run: null })], { run: "run-20261011T010000Z", outcome: "failed", committed: false, manifest: null, failures: [{ code: "helper_failed", args: { command: "manifest", exit: 1 }, diagnostic: null, step: "weekly:manifest" }] })
    expect(parseBackupSummary(JSON.stringify(summary(committed, failed)))).toEqual(summary(committed, failed))
  })

  it.each([
    ["an unknown element state", (value: ReturnType<typeof summary>) => ({ ...value, modes: { ...value.modes, weekly: { latest: null, committed: run("weekly", [{ ...element({}), state: "unknown" as BackupElement["state"] }]) } } })],
    ["a run id that is not a date", (value: ReturnType<typeof summary>) => ({ ...value, modes: { ...value.modes, weekly: { latest: null, committed: run("weekly", [], { run: "last-sunday" }) } } })],
    ["no generation date", (value: ReturnType<typeof summary>) => ({ ...value, generated: undefined })],
    ["a byte count that is not a number", (value: ReturnType<typeof summary>) => ({ ...value, modes: { ...value.modes, weekly: { latest: null, committed: run("weekly", [{ ...element({}), read_bytes: "10" as unknown as number }]) } } })],
    ["a structure check without its result", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, structure: { ...value.integrity.structure, ok: undefined } } })],
    ["a check still described in prose", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, structure: { at: value.integrity.structure.at, ok: true, detail: "repository structure checked" } } })],
    ["a check with a field beside its message", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, remote_hash: { ...value.integrity.remote_hash, files: 1824 } } })],
    ["a count given as text", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, remote_hash: { ...value.integrity.remote_hash, args: { files: "1824" } } } })],
    ["a count that is not a whole number", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, remote_hash: { ...value.integrity.remote_hash, args: { files: 1.5 } } } })],
    ["a number for a name", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { ...value.integrity, restore: { ...value.integrity.restore, args: { probe: 1, manifest: "4f2a9c1e" } } } })],
    ["a cause that is not a message", (value: ReturnType<typeof summary>) => withReason(value, { code: "no_export", args: { run: "run-20261004T134245Z", causes: ["export failed"] }, diagnostic: null })],
    ["an earlier run that is not a run tag", (value: ReturnType<typeof summary>) => withReason(value, { code: "nightly_left_out_kept", args: { run: "run-20261004T134245Z", earlier: ["yesterday"] }, diagnostic: null })],
    ["an unknown run outside the earlier runs", (value: ReturnType<typeof summary>) => withReason(value, { code: "volume_also_attached", args: { volume: "projects/data", others: [null] }, diagnostic: null })],
    ["kept runs given as one string", (value: ReturnType<typeof summary>) => withReason(value, { code: "retention_order", args: { kept: "run-20261004T134245Z", run: "run-20261004T134245Z" }, diagnostic: null })],
    ["a reason still written as a sentence", (value: ReturnType<typeof summary>) => withReason(value, "export failed")],
    ["a failure without its step", (value: ReturnType<typeof summary>) => ({ ...value, modes: { ...value.modes, weekly: { latest: null, committed: run("weekly", [], { failures: [{ code: "forget_failed", args: {}, diagnostic: null } as BackupRun["failures"][number]] }) } } })],
    ["the slice check it replaced", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { slice: value.integrity.structure, restore: null, remote_hash: null } })],
    ["no restore check, not even null", (value: ReturnType<typeof summary>) => ({ ...value, integrity: { structure: value.integrity.structure, remote_hash: null } })],
  ])("refuses %s", (_, change) => {
    expect(() => parseBackupSummary(JSON.stringify(change(summary(run("weekly", [])))))).toThrow()
  })

  it("types the arguments of the codes it knows only, so a code from a newer helper still reaches the page", () => {
    const value = withReason(summary(run("weekly", [])), { code: "tape_ejected", args: { exit: "st0", causes: ["x"], earlier: [1] }, diagnostic: null })
    expect(parseBackupSummary(JSON.stringify(value)).modes.weekly.committed!.elements[0].reasons).toEqual([{ code: "tape_ejected", args: { exit: "st0", causes: ["x"], earlier: [1] }, diagnostic: null }])
    const ordered = withReason(summary(run("weekly", [])), { code: "retention_order", args: { kept: ["run-20261004T134245Z"], run: "run-20260927T010000Z" }, diagnostic: null })
    expect(() => parseBackupSummary(JSON.stringify(ordered))).not.toThrow()
  })

  it("dates a copy from the run that made it", () => {
    expect(runDate("run-20260927T010203Z").toISOString()).toBe("2026-09-27T01:02:03.000Z")
  })

  it("gives a project its elements of the last committed weekly run, never another project's nor the system's", () => {
    const committed = run("weekly", [element({}), element({ element: "projects/volumes/alpha-data.tar", kind: "volume", label: "alpha-data" }), element({ element: "projects/alphabet.tar", label: "alphabet", project: "alphabet" }), element({ element: "default/admin.tar", group: "system", label: "admin", project: null })])
    const parsed = parseBackupSummary(JSON.stringify(summary(committed)))
    expect(projectBackup(parsed, "alpha")).toEqual({ run: parsed.modes.weekly.committed, elements: [committed.elements[0], committed.elements[1]] })
    expect(projectBackup(parsed, "gamma")).toEqual({ run: parsed.modes.weekly.committed, elements: [] })
    expect(projectBackup(parseBackupSummary(JSON.stringify(summary(null))), "alpha")).toEqual({ run: null })
  })
})

describe("readBackupSummary", () => {
  const directory = mkdtempSync(join(tmpdir(), "backups-"))
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  it("reports a missing summary, and an unreadable one with its cause", async () => {
    expect(await readBackupSummary(join(directory, "absent.json"))).toEqual({ error: "missing" })
    writeFileSync(join(directory, "broken.json"), "{")
    expect(await readBackupSummary(join(directory, "broken.json"))).toMatchObject({ error: "unreadable", detail: expect.any(String) })
    writeFileSync(join(directory, "ok.json"), JSON.stringify(summary(null)))
    expect(await readBackupSummary(join(directory, "ok.json"))).toMatchObject({ summary: { generated: "2026-10-04T15:49:21+02:00" } })
  })
})
