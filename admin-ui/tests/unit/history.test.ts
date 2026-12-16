import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { deletionOf, forHistory, HISTORY_LIMIT, JobHistory, orderJobs } from "@/lib/jobs/history"
import { JobRegistry, OUTPUT_LIMIT, StepError, type JobSnapshot } from "@/lib/jobs/registry"

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "admin-ui-history-"))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function snapshot(overrides: Partial<JobSnapshot> = {}): JobSnapshot {
  return { id: crypto.randomUUID(), kind: "updateAgents", project: "alpha", state: "done", createdAt: 1, finishedAt: 2, steps: [], info: {}, awaitingInput: false, cancelRequested: false, output: "", ...overrides }
}

describe("forHistory", () => {
  it("keeps what the page shows later and drops live login material", () => {
    const pairing = snapshot({
      kind: "happierPair",
      info: { pairLink: "happier://terminal?key=k&pairingSecret=s", knownHosts: "a key" },
      output: "QR\nhappier://terminal?key=k&pairingSecret=s\nApproved\n",
    })
    expect(forHistory(pairing)).toMatchObject({ info: { knownHosts: "a key" }, output: "QR\n[redacted]\nApproved\n" })
    const codex = snapshot({ kind: "codexLogin", info: { url: "https://auth.openai.com/codex/device", code: "ABCD-12345" }, output: "open https://auth.openai.com/codex/device\nenter ABCD-12345\nsee https://example.com/help\n" })
    expect(forHistory(codex)).toMatchObject({ info: {}, output: "open [redacted]\nenter [redacted]\nsee https://example.com/help\n" })
  })

  it("redacts login material from the error output kept on a failed step", () => {
    const login = snapshot({ kind: "claudeLogin", state: "failed", steps: [{ id: "login", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "visit https://claude.com/cai/oauth/authorize?code=secret then retry" } } }] })
    expect(forHistory(login).steps).toEqual([{ id: "login", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "visit [redacted] then retry" } } }])
  })

  it("redacts login material from every failure of a step error chain, the deepest included", () => {
    const login = snapshot({
      kind: "twgLogin",
      state: "failed",
      steps: [{ id: "login", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "enter the code ABCD1234" }, cleanup: { code: "processesNotStopped", values: { message: "enter the code EFGH5678" }, cleanup: { code: "unexpected", values: { message: "enter the code IJKL9012" } } } } }],
    })
    expect(forHistory(login).steps[0].error).toEqual({ code: "commandFailed", values: { code: 1, detail: "enter the code [redacted]" }, cleanup: { code: "processesNotStopped", values: { message: "enter the code [redacted]" }, cleanup: { code: "unexpected", values: { message: "enter the code [redacted]" } } } })
  })

  it("redacts a login link cut by the error output bound, never keeping its tail", async () => {
    const { commandFailure } = await import("@/lib/worker/pipelines")
    const stderr = `happier://terminal?key=k&pairingSecret=${"s".repeat(600)} pairing failed`
    const detail = commandFailure({ exitCode: 1, stdout: "", stderr }).values!.detail as string
    expect(detail).toBe("… pairing failed")
    const pairing = snapshot({ kind: "happierPair", steps: [{ id: "pair", state: "failed", error: { code: "commandFailed", values: { code: 1, detail } } }] })
    expect(JSON.stringify(forHistory(pairing))).not.toContain("sss")
  })

  it("drops the device codes and consent addresses of the command-line tool logins", () => {
    const vercel = snapshot({ kind: "vercelLogin", info: { url: "https://vercel.com/oauth/device?user_code=TTLB-HWVP", code: "TTLB-HWVP" }, output: "  Visit https://vercel.com/oauth/device?user_code=TTLB-HWVP\n" })
    expect(forHistory(vercel)).toMatchObject({ info: {}, output: "  Visit [redacted]\n" })
    const m365 = snapshot({ kind: "m365Login", output: "open the page https://login.microsoft.com/device and enter the code LTFHYMSFV to authenticate.\n" })
    expect(forHistory(m365).output).toBe("open the page [redacted] and enter the code [redacted] to authenticate.\n")
    const gws = snapshot({ kind: "gwsLogin", output: "Open this URL:\n  https://accounts.google.com/o/oauth2/auth?redirect_uri=http://localhost:34519&client_id=1\ncallback http://localhost:34519/?code=4/0Ab\n" })
    expect(forHistory(gws).output).toBe("Open this URL:\n  [redacted]\ncallback [redacted]\n")
  })

  it("leaves the output of other operations untouched", () => {
    expect(forHistory(snapshot({ output: "claude update ABCD-12345\n" })).output).toBe("claude update ABCD-12345\n")
  })
})

describe("JobHistory", () => {
  it("keeps the last 50 finished jobs of a project, newest first, in a private file", async () => {
    const history = new JobHistory(join(directory, "history"))
    const jobs = Array.from({ length: HISTORY_LIMIT + 5 }, (_, index) => snapshot({ createdAt: index }))
    await Promise.all(jobs.map((job) => history.append(job)))
    const read = await history.read("alpha")
    expect(read.map((job) => job.createdAt)).toEqual(jobs.slice(5).map((job) => job.createdAt).reverse())
    expect((await readFile(join(directory, "history", "alpha.jsonl"), "utf8")).split("\n").filter(Boolean)).toHaveLength(HISTORY_LIMIT)
    expect((await stat(join(directory, "history", "alpha.jsonl"))).mode & 0o777).toBe(0o600)
    expect(await history.read("beta")).toEqual([])
    expect(await history.projects()).toEqual(["alpha"])
    expect(await new JobHistory(join(directory, "absent")).projects()).toEqual([])
  })

  it("fails explicitly on a corrupted file", async () => {
    const history = new JobHistory(directory)
    await history.append(snapshot())
    await writeFile(join(directory, "alpha.jsonl"), "{broken\n")
    await expect(history.read("alpha")).rejects.toThrow()
  })

  it("records every job the registry finishes, and it survives a new registry", async () => {
    const history = new JobHistory(directory)
    const registry = new JobRegistry((finished) => history.append(finished))
    const job = registry.start("updateAgents", "alpha", [{ id: "checkIdle", run: async () => undefined }])!
    while (registry.get(job.id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 5))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await new JobHistory(directory).read("alpha")).map((stored) => [stored.id, stored.state])).toEqual([[job.id, "done"]])
  })
})

describe("deletionOf", () => {
  const deletion = (state: "done" | "failed") => snapshot({ kind: "delete", state: "failed", finishedAt: 9, info: state === "done" ? { repo: "o/alpha", deletedAt: "2026-09-30T10:00:00.000Z" } : { repo: "o/alpha" }, steps: [{ id: "delete", state }, { id: "recordDeletion", state: "failed" }] })

  it("marks a project deleted when its latest job removed the container, dated by that deletion, even if a later step failed", () => {
    expect(deletionOf("alpha", [deletion("done"), snapshot()])).toEqual({ name: "alpha", repo: "o/alpha", deletedAt: Date.parse("2026-09-30T10:00:00.000Z") })
  })

  const provision = (create: "done" | "failed") => snapshot({ kind: "provision", state: "failed", steps: [{ id: "create", state: create }] })

  it("keeps a project deleted through a recreation that failed before creating the container", () => {
    expect(deletionOf("alpha", [provision("failed"), snapshot({ kind: "claudeLogin" }), deletion("done")])).toMatchObject({ name: "alpha" })
  })

  it("keeps a project whose deletion failed or whose container was created again", () => {
    expect(deletionOf("alpha", [deletion("failed")])).toBeNull()
    expect(deletionOf("alpha", [provision("done"), deletion("done")])).toBeNull()
    expect(deletionOf("alpha", [])).toBeNull()
  })

  it("keeps the repository of the deleted project in the stored snapshot", () => {
    expect(forHistory(deletion("done")).info).toEqual({ repo: "o/alpha", deletedAt: "2026-09-30T10:00:00.000Z" })
  })
})

describe("secrets in the recorded history", () => {
  it("never reach the history file, whatever the kind of job", async () => {
    const history = new JobHistory(directory)
    const registry = new JobRegistry((snapshot) => history.append(snapshot))
    const job = registry.start("fullUpdate", "alpha", [
      { id: "fullUpdate", run: async (context) => {
        const token = context.secret("github_pat_secretUpdateToken0123456789")
        context.log(`worker: using ${token}\n`)
        throw new StepError("workerFailed", { code: 1, message: `rejected ${token}` })
      } },
    ])!
    while (registry.get(job.id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 5))
    const file = await readFile(join(directory, "alpha.jsonl"), "utf8")
    expect(file).not.toContain("github_pat_secretUpdateToken0123456789")
    expect(file).toContain("worker: using [redacted]")
    expect(file).toContain("rejected [redacted]")
  })
})

describe("redaction in the job registry", () => {
  const finish = async (registry: JobRegistry, id: string) => {
    while (registry.get(id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 5))
    return registry.get(id)!
  }

  it("redacts in one pass that never rewrites its own markers, even for a value found inside them", async () => {
    const registry = new JobRegistry()
    const job = registry.start("claudeLogin", "alpha", [
      { id: "login", run: async (context) => {
        context.secret("long-secret-value")
        context.secret("e")
        for (const text of ["use long-secret-value\n", "then e\n", "done\n"]) context.log(text)
        throw new StepError("commandFailed", { code: 1, detail: "rejected long-secret-value" })
      } },
    ])!
    const done = await finish(registry, job.id)
    expect(done.output).toBe("us[redacted] [redacted]\nth[redacted]n [redacted]\ndon[redacted]\n")
    expect(done.steps[0].error).toEqual({ code: "commandFailed", values: { code: 1, detail: "r[redacted]j[redacted]ct[redacted]d [redacted]" } })
  })

  it("drops the word cut by the output bound, so no fragment of a value survives the cut", async () => {
    const registry = new JobRegistry()
    const job = registry.start("updateAgents", "alpha", [{ id: "updateAgents", run: async (context) => context.log(`${"x".repeat(100)} ABCD-12345 ${"y ".repeat(OUTPUT_LIMIT / 2 - 3)}`) }])!
    const done = await finish(registry, job.id)
    expect(done.output.startsWith(" y y")).toBe(true)
    expect(done.output).not.toContain("345")
  })

  it("redacts the secrets known when a value is stored in the information kept in history", async () => {
    const registry = new JobRegistry()
    const job = registry.start("fullUpdate", "alpha", [
      { id: "fullUpdate", run: async (context) => {
        const token = context.secret("github_pat_noticeToken0123456789")
        context.setInfo("notices", `release notes mention ${token}`)
      } },
    ])!
    expect(forHistory(await finish(registry, job.id)).info).toEqual({ notices: "release notes mention [redacted]" })
  })
})

describe("history failures", () => {
  it("fails the job explicitly, keeps it in memory, and lists its project, when it cannot be recorded", async () => {
    const registry = new JobRegistry(async () => {
      throw new Error("disk full")
    })
    const job = registry.start("delete", "alpha", [{ id: "mark", run: async () => undefined }])!
    while (registry.get(job.id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 5))
    expect(registry.get(job.id)).toMatchObject({ state: "failed", historyError: "disk full" })
    expect(registry.projects()).toEqual(["alpha"])
  })

  it("keeps which step failed and why when the job can neither keep its output nor be recorded", async () => {
    const registry = new JobRegistry(async () => {
      throw new Error("disk full")
    })
    const job = registry.start("delete", "alpha", [
      { id: "logoutClaude", run: async (context) => {
        context.log("x".repeat(300 * 1024))
        throw new StepError("commandFailed", { code: 1, detail: "Error: session already revoked" })
      } },
      { id: "delete", run: async (context) => context.log("y".repeat(300 * 1024)) },
    ])!
    while (registry.get(job.id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 5))
    expect(registry.get(job.id)!.output).not.toContain("x")
    expect(registry.get(job.id)!.steps).toEqual([
      { id: "logoutClaude", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "Error: session already revoked" } } },
      { id: "delete", state: "done" },
    ])
  })

  it("keeps a job running until it is recorded", async () => {
    let release: () => void = () => undefined
    const registry = new JobRegistry(() => new Promise<void>((resolve) => (release = resolve)))
    const job = registry.start("updateAgents", "alpha", [{ id: "checkIdle", run: async () => undefined }])!
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(registry.get(job.id)!.state).toBe("running")
    release()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(registry.get(job.id)!.state).toBe("done")
  })
})

describe("orderJobs", () => {
  it("lists running jobs first, then the newest, the live snapshot winning over the stored one", () => {
    const stored = snapshot({ id: "a", createdAt: 3, output: "stored" })
    const live = snapshot({ id: "a", createdAt: 3, output: "live" })
    const running = snapshot({ id: "b", createdAt: 1, state: "running" })
    const old = snapshot({ id: "c", createdAt: 2 })
    expect(orderJobs([live, running], [stored, old]).map((job) => [job.id, job.output])).toEqual([
      ["b", ""],
      ["a", "live"],
      ["c", ""],
    ])
  })
})
