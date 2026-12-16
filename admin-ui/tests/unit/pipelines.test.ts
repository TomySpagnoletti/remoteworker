import { describe, expect, it, vi } from "vitest"
import type { ExecCommand, ExecHandle, ExecOptions, ExecResult, FileOwner, IncusClient, IncusInstance, RunOptions } from "@/lib/incus/client"
import { forHistory } from "@/lib/jobs/history"
import { JobRegistry, OUTPUT_LIMIT, PREEMPTED_BY_DELETE, StepError, type JobKind, type JobSnapshot, type StepDefinition } from "@/lib/jobs/registry"
import { jobSlice, PROBE_DEADLINE_MS } from "@/lib/worker/commands"
import { type AuthKeys, browserSteps, claudeLoginSteps, codexLoginSteps, deleteSteps, fullUpdateSteps, githubLoginSteps, gwsLoginSteps, HAPPIER_READY_TIMEOUT_MS, happierPairSteps, LOGIN_PARSE_LIMIT, m365LoginSteps, provisionSteps, remoteControlStartSteps, remoteControlStopSteps, supabaseLoginSteps, twgLoginSteps, updateAgentsSteps, vercelLoginSteps } from "@/lib/worker/pipelines"
import type { HappierState } from "@/lib/worker/projects"
import type { DeletionEvent } from "@/lib/telemetry"
import { AuthKeyNotDeleted } from "@/lib/tailscale"
import { RELAY } from "../support/happier-status"
import { WORKER_LOCK } from "../support/worker-lock"

type Script = { exitCode: number; stdout?: string; stderr?: string; waitForStdin?: boolean; exitOn?: string; hang?: boolean; exitAfter?: RegExp }

type Call = { argv: string[]; slice: string | null; stdin: string; options: ExecOptions }

const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOmk root@alpha\n"
const tailscaleAs = (backendState: string, dnsName: string): Script => ({ exitCode: 0, stdout: JSON.stringify({ BackendState: backendState, Self: { ID: backendState === "Running" ? "nAlphaCNTRL" : "", DNSName: dnsName } }) })
const NEEDS_LOGIN = tailscaleAs("NeedsLogin", "")
const remoteControl = (load: string, active: string, sub: string, restarts: number, log = "", ready = true): Script => ({ exitCode: 0, stdout: `NRestarts=${restarts}\nLoadState=${load}\nActiveState=${active}\nSubState=${sub}\nExecMainStartTimestamp=@1790000000\n---\n${ready ? "ready" : "waiting"}\n---\n${log}` })
const REMOTE_CONTROL_ABSENT = remoteControl("not-found", "inactive", "dead", 0)
const JOINED = tailscaleAs("Running", "proj-alpha.example.ts.net.")
const agents = (claude: { busy: boolean; sessions: object[] }, codex = { busy: false, sessions: [] as object[] }) => ({ claude, codex })
const IDLE: Script = { exitCode: 0, stdout: JSON.stringify({ busy: false, error: null, agents: agents({ busy: false, sessions: [] }) }) + "\n" }
const BUSY_REPORT = { busy: true, error: null, agents: agents({ busy: true, sessions: [{ session: "s1", pid: 42, state: "background", reason: "background tasks still running after its turn" }] }) }
const BUSY: Script = { exitCode: 10, stdout: JSON.stringify(BUSY_REPORT) + "\n" }
const BROKEN_REPORT = { busy: null, error: "invalid marker /run/user/1001/agent-turns/x", agents: agents({ busy: false, sessions: [] }) }
const BROKEN: Script = { exitCode: 11, stdout: JSON.stringify(BROKEN_REPORT) + "\n" }
const AGENT_STATUS = /^worker agent-status$/
const EXIT_CODES: Script = { exitCode: 0, stdout: '{"failure": 1, "usage": 64, "tracking_broken": 74, "lock_busy": 75, "agent_busy": 76, "agent_status": {"busy": 10, "idle": 0, "broken": 11}}\n' }
const MANIFEST = '{"otelcol": "v0.162.0", "bun": "bun-v1.4.2", "supabase": "v2.60.0", "fnm": "v1.39.0", "happier": "0.2.13"}\n'
const RELEASES = async () => MANIFEST
const INPUTS = { releases: RELEASES, githubToken: "ghp_updateToken", relay: RELAY }
const WORKER_UPDATE = /^timeout -k 60 \d+ worker update (agents|project)$/

function unwrapSlice(argv: string[]): { argv: string[]; slice: string | null } {
  if (argv[0] !== "systemd-run") return { argv, slice: null }
  const separator = argv.indexOf("--")
  return { argv: argv.slice(separator + 1), slice: argv.find((arg) => arg.startsWith("--slice="))!.slice("--slice=".length) }
}

class FakeIncus {
  instances = new Map<string, IncusInstance>()
  calls: Call[] = []
  stops: string[] = []
  stopExitCode = 0
  scripts: [RegExp, Script[]][] = [
    [/ssh-keygen/, [{ exitCode: 0, stdout: HOST_KEY }]],
    [/tailscale status/, [JOINED]],
    [/show --timestamp/, [REMOTE_CONTROL_ABSENT]],
    [/is-system-running/, [{ exitCode: 0, stdout: "running\n" }]],
    [AGENT_STATUS, [IDLE]],
    [/^worker exit-codes$/, [EXIT_CODES]],
  ]

  script(pattern: RegExp, ...results: Script[]) {
    this.scripts.unshift([pattern, results])
    return this
  }

  running(name: string) {
    this.instances.set(name, { name, status: "Running", profiles: ["default", "project"], config: { "user.repo": "octocat/alpha", "user.tailscale-hostname": "proj-alpha", "user.tailscale-node-id": "nAlphaCNTRL" }, expanded_config: {} })
    return this
  }

  async getInstance(name: string) {
    return this.instances.get(name) ?? null
  }

  async listInstances() {
    return [...this.instances.values()]
  }

  images: string[] = []

  async createFromImage(name: string, alias: string, profiles: string[], config: Record<string, string>) {
    this.images.push(alias)
    this.instances.set(name, { name, status: "Stopped", profiles, config, expanded_config: config })
  }

  async changeState(name: string, action: "start" | "stop") {
    this.instances.get(name)!.status = action === "start" ? "Running" : "Stopped"
  }

  configLog: string[] = []

  async setConfig(name: string, config: Record<string, string>) {
    this.configLog.push(JSON.stringify(config))
    Object.assign(this.instances.get(name)!.config, config)
  }

  async deleteInstance(name: string) {
    this.instances.delete(name)
  }

  async exec(_name: string, command: ExecCommand, options: ExecOptions = {}): Promise<ExecHandle> {
    options.signal?.throwIfAborted()
    if (command.argv[4]?.includes("systemctl stop")) {
      this.stops.push(command.argv.at(-2)!)
      return { write: () => undefined, end: () => undefined, terminate: () => undefined, result: Promise.resolve({ exitCode: this.stopExitCode, stdout: "", stderr: "" }) }
    }
    const call: Call = { ...unwrapSlice(command.argv), stdin: "", options }
    this.calls.push(call)
    const line = call.argv.join(" ")
    for (const waiting of this.waiting.filter(({ pattern }) => pattern.test(line))) waiting.release()
    const results = this.scripts.find(([pattern]) => pattern.test(line))?.[1]
    const script = (results && results.length > 1 ? results.shift() : results?.[0]) ?? { exitCode: 0 }
    let release: (exitCode: number) => void = () => undefined
    let abort: (reason: unknown) => void = () => undefined
    const released = new Promise<number>((resolve, reject) => {
      release = resolve
      abort = reject
    })
    options.signal?.addEventListener("abort", () => abort(options.signal!.reason))
    if (script.exitAfter) this.waiting.push({ pattern: script.exitAfter, release: () => release(script.exitCode) })
    const result = (async (): Promise<ExecResult> => {
      if (script.stdout) options.onOutput?.(script.stdout)
      const exitCode = script.waitForStdin || script.hang ? await released : script.exitCode
      return { exitCode, stdout: script.stdout ?? "", stderr: script.stderr ?? "" }
    })()
    return {
      write: (data) => {
        call.stdin += data
        if (script.exitOn && data.includes(script.exitOn)) release(script.exitCode)
        else options.onOutput?.("Invalid code.\n")
      },
      end: () => {
        if (!script.hang) release(script.exitCode)
      },
      terminate: () => release(143),
      result,
    }
  }

  async run(name: string, command: ExecCommand, options: RunOptions = {}) {
    const { input, ...rest } = options
    const handle = await this.exec(name, command, { ...rest, stdin: input !== undefined })
    if (input !== undefined) handle.write(input)
    handle.end()
    return handle.result
  }

  waiting: { pattern: RegExp; release: () => void }[] = []
  owners = new Map<string, FileOwner>()
  written = new Map<string, { content: string; owner: FileOwner }>()

  files = new Map<string, string>()

  async readFile(_name: string, path: string): Promise<string | null> {
    return this.files.get(path) ?? null
  }

  async fileOwner(_name: string, path: string): Promise<FileOwner | null> {
    return this.owners.get(path) ?? null
  }

  async createDirectory(_name: string, path: string, owner: FileOwner) {
    this.owners.set(path, owner)
  }

  async writeFile(_name: string, path: string, content: string, owner: FileOwner) {
    this.written.set(path, { content, owner })
  }

  stdinOf(pattern: RegExp): string[] {
    return this.calls.filter((call) => pattern.test(call.argv.join(" "))).map((call) => call.stdin)
  }
}

const client = (fake: FakeIncus) => fake as unknown as IncusClient
const line = (call: Call) => call.argv.join(" ")
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

async function settle(registry: JobRegistry, job: JobSnapshot | null): Promise<JobSnapshot> {
  expect(job).not.toBeNull()
  while (registry.get(job!.id)!.state === "running") await tick()
  return registry.get(job!.id)!
}

async function run(kind: JobKind, steps: StepDefinition[]) {
  const registry = new JobRegistry()
  return settle(registry, registry.start(kind, "alpha", steps))
}

const states = (job: JobSnapshot) => Object.fromEntries(job.steps.map((step) => [step.id, step.state]))
const IMAGE = { image: "template", tailnetDomain: "example.ts.net", hostname: "proj-alpha" }
const TS_KEY = "tskey-auth-kKeyCNTRL-s3cretKey"

class FakeAuthKeys {
  created: string[] = []
  removed: string[] = []
  events: string[] = []
  constructor(private readonly failures: { create?: string; remove?: string } = {}) {}

  create = async () => {
    if (this.failures.create) throw new Error(this.failures.create)
    this.created.push("kKeyCNTRL")
    this.events.push("create")
    return { id: "kKeyCNTRL", key: TS_KEY }
  }

  remove = async (id: string) => {
    this.events.push("remove")
    if (this.failures.remove) throw new Error(this.failures.remove)
    this.removed.push(id)
  }
}

const withSecrets = (authKeys: AuthKeys = new FakeAuthKeys()) => ({ ...IMAGE, secrets: { githubToken: "ghp_secret", authKeys } })
const SECRETS = withSecrets()
const recorded: DeletionEvent[] = []
const purged: string[] = []
const removedNodes: string[] = []
const hooks = (recordDeletion = async (event: DeletionEvent) => void recorded.push(event), purgeTelemetry = async (project: string) => void purged.push(project), deleteTailscaleNode = async (nodeId: string) => void removedNodes.push(nodeId)) => ({ stopRunningJobs: async () => 0, purgeTelemetry, recordDeletion, deleteTailscaleNode })

describe("secrets of a job", () => {
  it("are redacted from the output and from the error kept on a failed step, for every kind of job", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/tailscale up/, { exitCode: 1, stdout: `using key ${TS_KEY}\n`, stderr: `backend error: invalid key: ${TS_KEY}\n` }).script(/gh auth status/, { exitCode: 1 }).script(/gh auth login/, { exitCode: 1, stderr: "error validating token ghp_secret: HTTP 401\n" })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "commandFailed", values: { code: 1, detail: "backend error: invalid key: [redacted]" } })
    expect(job.steps.find((step) => step.id === "github")?.error).toEqual({ code: "commandFailed", values: { code: 1, detail: "error validating token [redacted]: HTTP 401" } })
    expect(job.output).toContain("using key [redacted]")
    expect(JSON.stringify(job)).not.toMatch(/s3cretKey|ghp_secret/)
  })

  it("are redacted when an update echoes the GitHub token it received on standard input", async () => {
    const fake = new FakeIncus().running("alpha").script(WORKER_UPDATE, { exitCode: 1, stdout: "token ghp_updateToken read\n", stderr: "worker: happier self update failed with ghp_updateToken\n" })
    const job = await run("updateAgents", updateAgentsSteps(client(fake), "alpha", INPUTS))
    expect(JSON.stringify(job)).not.toContain("ghp_updateToken")
    expect(job.output).toContain("token [redacted] read")
    expect(JSON.stringify(job.steps)).toContain("happier self update failed with [redacted]")
  })

  it("are redacted when a secret spans two output chunks", async () => {
    const registry = new JobRegistry()
    const job = registry.start("updateAgents", "alpha", [
      { id: "updateAgents", run: async (context) => {
        context.secret("ghp_splitToken")
        context.log("before ghp_spl")
        context.log("itToken after\n")
      } },
    ])!
    const done = await settle(registry, job)
    expect(done.output).toBe("before [redacted] after\n")
  })

  it("count every value pasted into a job, which is echoed redacted", async () => {
    const registry = new JobRegistry()
    const started = registry.start("claudeLogin", "alpha", [
      { id: "login", run: async (context) => {
        const code = await context.waitForInput(60_000, context.signal)
        context.log(`checking ${code}\n`)
        throw new StepError("commandFailed", { code: 1, detail: `invalid code ${code}` })
      } },
    ])!
    while (!registry.get(started.id)!.awaitingInput) await tick()
    registry.provideInput(started.id, "pasted-code-value")
    const job = await settle(registry, started)
    expect(job.output).toBe("checking [redacted]\n")
    expect(job.steps[0].error).toEqual({ code: "commandFailed", values: { code: 1, detail: "invalid code [redacted]" } })
  })
})

describe("provision", () => {
  it("creates the instance with the project profiles, and without secrets never attempts a login", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/gh auth status/, { exitCode: 1 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(states(job)).toEqual({ create: "done", start: "done", waitTailscaled: "done", tailscale: "failed", hostKey: "skipped", github: "failed", clone: "skipped", recordRepoPath: "skipped", trustRepository: "skipped", startBrowser: "skipped" })
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "authKeyNotFresh" })
    expect(fake.calls.some((call) => /tailscale up/.test(call.argv.join(" ")) || call.argv.includes("--with-token"))).toBe(false)
    expect(job.info.knownHosts).toBeUndefined()
    expect(fake.instances.get("alpha")).toMatchObject({ status: "Running", profiles: ["default", "project"], config: { "user.repo": "o/r", "user.tailscale-hostname": "proj-alpha" } })
    expect(fake.images).toEqual(["template"])
  })

  it("joins the tailnet under the name drawn at creation, read back from the instance, never one built from the project name", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(fake.calls.find((call) => /tailscale up/.test(line(call)))?.argv.at(-1)).toBe("proj-alpha")
    expect(fake.calls.every((call) => !line(call).includes("alpha."))).toBe(true)
  })

  it("never creates a container again when resuming the installation of one that is gone", async () => {
    const fake = new FakeIncus()
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", { image: IMAGE.image, tailnetDomain: IMAGE.tailnetDomain }))
    expect(job.steps[0]).toEqual({ id: "create", state: "failed", error: { code: "instanceMissing" } })
    expect(fake.images).toEqual([])
  })

  it("creates from the configured template image", async () => {
    const fake = new FakeIncus()
    await run("provision", provisionSteps(client(fake), "alpha", "o/r", { ...IMAGE, image: "other-template" }))
    expect(fake.images).toEqual(["other-template"])
  })

  it("sends secrets on stdin only, to the container it just created, and clones into ~/src", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets()))
    expect(job.state).toBe("done")
    expect(job.info).toEqual({ tailscaleName: "proj-alpha.example.ts.net", knownHosts: `proj-alpha,proj-alpha.example.ts.net ${HOST_KEY.trim()}` })
    expect(fake.calls.every((call) => !/secret|s3cret|tskey/.test(call.argv.join(" ")))).toBe(true)
    expect(fake.stdinOf(/tailscale up/)).toEqual([`${TS_KEY}\n`])
    expect(fake.stdinOf(/--with-token/)).toEqual(["ghp_secret\n"])
    expect(JSON.stringify(job)).not.toContain("ghp_secret")
    expect(JSON.stringify(job)).not.toContain("s3cretKey")
    expect(fake.calls.some((call) => call.argv.join(" ").endsWith("mkdir -p /home/dev/src"))).toBe(true)
    expect(fake.calls.some((call) => call.argv.join(" ").endsWith("gh repo clone o/r /home/dev/src/r"))).toBe(true)
    const clone = fake.calls.findIndex((call) => call.argv.join(" ").endsWith("gh repo clone o/r /home/dev/src/r"))
    const trust = fake.calls.findIndex((call) => /remoteDialogSeen = true/.test(call.argv.join(" ")))
    expect(trust).toBeGreaterThan(clone)
    expect(fake.calls[trust].argv.at(-1)).toBe("/home/dev/src/r")
  })

  it("creates one auth key right before tailscale up and deletes it once the node has joined, before any later step", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const keys = new FakeAuthKeys()
    const at = { create: -1, remove: -1 }
    const traced = { create: () => ((at.create = fake.calls.length), keys.create()), remove: (id: string) => ((at.remove = fake.calls.length), keys.remove(id)) }
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(traced)))
    expect(states(job).tailscale).toBe("done")
    expect(keys.events).toEqual(["create", "remove"])
    expect(keys.removed).toEqual(["kKeyCNTRL"])
    expect(line(fake.calls[at.create])).toMatch(/tailscale up/)
    expect(at.remove).toBe(at.create + 1)
    expect(fake.calls.findIndex((call) => /ssh-keygen/.test(line(call)))).toBeGreaterThan(at.remove)
  })

  it("deletes the auth key when tailscale up fails", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/tailscale up/, { exitCode: 1, stderr: "backend error: invalid key\n" }).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const keys = new FakeAuthKeys()
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))
    expect(job.steps.find((step) => step.id === "tailscale")).toMatchObject({ state: "failed", error: { code: "commandFailed" } })
    expect(keys.events).toEqual(["create", "remove"])
    expect(keys.removed).toEqual(["kKeyCNTRL"])
  })

  it("deletes the auth key when the operation is cancelled during tailscale up", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/tailscale up/, { exitCode: 0, hang: true })
    const keys = new FakeAuthKeys()
    const registry = new JobRegistry()
    const started = registry.start("provision", "alpha", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))!
    while (!fake.calls.some((call) => /tailscale up/.test(line(call)))) await tick()
    registry.cancel(started.id)
    await settle(registry, started)
    expect(keys.events).toEqual(["create", "remove"])
  })

  it("deletes the auth key, never sending it to tailscale up, when the operation is cancelled while Tailscale creates it", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN)
    const keys = new FakeAuthKeys()
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
    let creating = false
    const create = keys.create
    keys.create = async () => {
      creating = true
      await answered
      return create()
    }
    const registry = new JobRegistry()
    const started = registry.start("provision", "alpha", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))!
    while (!creating) await tick()
    expect(registry.cancel(started.id)).toBe(true)
    answer()
    const job = await settle(registry, started)
    expect(job.state).toBe("cancelled")
    expect(keys.events).toEqual(["create", "remove"])
    expect(keys.removed).toEqual(["kKeyCNTRL"])
    expect(fake.calls.some((call) => /tailscale up/.test(line(call)))).toBe(false)
  })

  const NOT_DELETED = { code: "tailscaleKeyNotDeleted", values: { key: "kKeyCNTRL", message: "Tailscale refused to delete auth key kKeyCNTRL (500): echo [redacted]" } }
  const undeletable = () => new FakeAuthKeys({ remove: `Tailscale refused to delete auth key kKeyCNTRL (500): echo ${TS_KEY}` })

  it("records the node it joined as and checks its name before naming the auth key it could not delete, never its secret", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(undeletable())))
    expect(job.steps.find((step) => step.id === "tailscale")).toEqual({ id: "tailscale", state: "failed", error: NOT_DELETED })
    expect(fake.instances.get("alpha")!.config["user.tailscale-node-id"]).toBe("nAlphaCNTRL")
    expect(states(job)).toMatchObject({ hostKey: "skipped", startBrowser: "skipped" })
  })

  it("keeps a failed name check of the joined node first, the auth key it could not delete after it", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, tailscaleAs("Running", "proj-alpha-1.example.ts.net.")).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(undeletable())))
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "tailscaleNameDrift", values: { name: "proj-alpha-1.example.ts.net", expected: "proj-alpha.example.ts.net" }, cleanup: NOT_DELETED })
    expect(fake.instances.get("alpha")!.config["user.tailscale-node-id"]).toBe("nAlphaCNTRL")
  })

  it("keeps a failed join first, the auth key it could not delete after it", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/tailscale up/, { exitCode: 1 }).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(undeletable())))
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "commandFailed", values: { code: 1 }, cleanup: NOT_DELETED })
    expect(fake.calls.filter((call) => /tailscale status/.test(line(call)))).toHaveLength(1)
  })

  it("names, as not deleted, a key Tailscale created without a valid secret and could not delete, and never runs tailscale up", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const keys: AuthKeys = { create: async () => Promise.reject(new AuthKeyNotDeleted("kLeftCNTRL", "Tailscale answered its creation without a valid secret, then its deletion failed: Tailscale refused to delete auth key kLeftCNTRL (500)")), remove: async () => undefined }
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "tailscaleKeyNotDeleted", values: { key: "kLeftCNTRL", message: "Tailscale answered its creation without a valid secret, then its deletion failed: Tailscale refused to delete auth key kLeftCNTRL (500)" } })
    expect(fake.calls.some((call) => /tailscale up/.test(line(call)))).toBe(false)
  })

  it("never runs tailscale up when the auth key cannot be created", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const keys = new FakeAuthKeys({ create: "Tailscale refused to create an auth key (403): missing scope auth_keys" })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))
    expect(job.steps.find((step) => step.id === "tailscale")).toEqual({ id: "tailscale", state: "failed", error: { code: "unexpected", values: { message: "Tailscale refused to create an auth key (403): missing scope auth_keys" } } })
    expect(fake.calls.some((call) => /tailscale up/.test(line(call)))).toBe(false)
    expect(keys.events).toEqual([])
  })

  it("turns the agent browser on through the worker command once Tailscale is up", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(states(job).startBrowser).toBe("done")
    const commands = fake.calls.map(line)
    expect(commands.indexOf("timeout -k 10 900 worker browser on")).toBeGreaterThan(commands.findIndex((command) => /tailscale up/.test(command)))
  })

  it.each([
    [4, "claudeRunning"],
    [5, "claudeConfigInvalid"],
    [6, "claudeConfigChanged"],
    [1, "commandFailed"],
  ])("reports a trust write exiting %i as %s", async (exitCode, code) => {
    const fake = new FakeIncus().running("alpha").script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 }).script(/remoteDialogSeen = true/, { exitCode })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(job.steps.find((step) => step.id === "trustRepository")).toMatchObject({ state: "failed", error: { code } })
  })

  it("never creates an auth key for, nor sends a secret to, a container that existed before the job", async () => {
    const fake = new FakeIncus().running("alpha").script(/tailscale status/, NEEDS_LOGIN).script(/gh auth status/, { exitCode: 1 })
    const keys = new FakeAuthKeys()
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))
    expect(states(job)).toMatchObject({ create: "done", tailscale: "failed", github: "failed", clone: "skipped" })
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual({ code: "authKeyNotFresh" })
    expect(job.steps.find((step) => step.id === "github")?.error).toEqual({ code: "notFresh", values: { name: "GITHUB_TOKEN" } })
    expect(keys.created).toEqual([])
    expect(fake.calls.every((call) => call.stdin === "")).toBe(true)
    expect(fake.calls.some((call) => /tailscale up/.test(call.argv.join(" ")) || call.argv.includes("--with-token"))).toBe(false)
  })

  it("is idempotent on retry once everything is in place", async () => {
    const fake = new FakeIncus().running("alpha").script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    const keys = new FakeAuthKeys()
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(keys)))
    expect(job.state).toBe("done")
    expect(keys.created).toEqual([])
    expect(fake.calls.some((call) => /tailscale up/.test(call.argv.join(" ")) || call.argv.includes("clone") || call.stdin !== "")).toBe(false)
  })

  it.each(["", "ssh-rsa AAAAB3Nza root@x\n", "ssh-ed25519 AAAA\nssh-ed25519 BBBB\n", "ssh-ed25519 AAAA;rm\n", "garbage ssh-ed25519 AAAA\n"])("rejects the host key output %j", async (stdout) => {
    const fake = new FakeIncus().running("alpha").script(/ssh-keygen/, { exitCode: 0, stdout })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "hostKey")).toMatchObject({ state: "failed", error: { code: "invalidHostKey" } })
    expect(job.info.knownHosts).toBeUndefined()
  })

  it("records the node Tailscale joined as, before any name check, so a deletion removes that node by identity", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(states(job).tailscale).toBe("done")
    expect(fake.instances.get("alpha")!.config["user.tailscale-node-id"]).toBe("nAlphaCNTRL")
  })

  it("fails the installation when Tailscale gives the node another name than the one drawn, the name being taken in the tailnet, yet keeps the node it joined as", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, tailscaleAs("Running", "proj-alpha-1.example.ts.net.")).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    expect(job.steps.find((step) => step.id === "tailscale")).toEqual({ id: "tailscale", state: "failed", error: { code: "tailscaleNameDrift", values: { name: "proj-alpha-1.example.ts.net", expected: "proj-alpha.example.ts.net" } } })
    expect(states(job)).toMatchObject({ hostKey: "skipped", startBrowser: "skipped" })
    expect(job.info.knownHosts).toBeUndefined()
    expect(fake.instances.get("alpha")!.config["user.tailscale-node-id"]).toBe("nAlphaCNTRL")
  })

  it("refuses a container that joined as another node than the one recorded, and never overwrites the record", async () => {
    const fake = new FakeIncus().running("alpha")
    fake.instances.get("alpha")!.config["user.tailscale-node-id"] = "nOldCNTRL"
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "tailscale")).toEqual({ id: "tailscale", state: "failed", error: { code: "tailscaleNodeChanged", values: { recorded: "nOldCNTRL", node: "nAlphaCNTRL" } } })
    expect(fake.instances.get("alpha")!.config["user.tailscale-node-id"]).toBe("nOldCNTRL")
  })

  it("records the node of a joined container whose node was not recorded yet, when its installation is resumed", async () => {
    const fake = new FakeIncus().running("alpha").script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    delete fake.instances.get("alpha")!.config["user.tailscale-node-id"]
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.state).toBe("done")
    expect(fake.configLog).toEqual([JSON.stringify({ "user.tailscale-node-id": "nAlphaCNTRL" })])
  })

  it("never builds the known_hosts line from the Incus name when Tailscale gives no name", async () => {
    const fake = new FakeIncus().running("alpha").script(/tailscale status/, tailscaleAs("Running", ""))
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "tailscale")).toMatchObject({ state: "failed", error: { code: "tailscaleNameMissing" } })
    expect(job.info.knownHosts).toBeUndefined()
  })

  it("runs every command in the job slice and stops the slice when a step fails", async () => {
    const fake = new FakeIncus().running("alpha").script(/gh auth status/, { exitCode: 1 })
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("provision", "alpha", provisionSteps(client(fake), "alpha", "o/r", IMAGE)))
    const [booted, ...scoped] = fake.calls
    expect(booted).toMatchObject({ argv: ["timeout", "60", "sh", "-c", expect.stringContaining("systemctl is-system-running --wait")], slice: null })
    expect(scoped.every((call) => call.slice === jobSlice(job.id))).toBe(true)
    expect(fake.stops).toEqual([jobSlice(job.id)])
  })

  it("never stops the slice of a container that no longer runs, and keeps the step's own error", async () => {
    const fake = new FakeIncus().running("alpha")
    fake.changeState = async () => {
      throw new Error("quota exceeded")
    }
    fake.instances.get("alpha")!.status = "Stopped"
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "start")).toMatchObject({ state: "failed", error: { code: "unexpected", values: { message: "quota exceeded" } } })
    expect(fake.stops).toEqual([])
  })

  it("reports processes of a failed step that the slice stop could not end, with the failure of the step itself", async () => {
    const fake = new FakeIncus().running("alpha").script(/gh auth status/, { exitCode: 1 })
    fake.stopExitCode = 1
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "github")).toEqual({ id: "github", state: "failed", error: { code: "notFresh", values: { name: "GITHUB_TOKEN" }, cleanup: { code: "sliceNotStopped", values: { code: 1 } } } })
  })

  it("keeps the failed join, then the auth key it could not delete, then the processes it could not stop, in the job and its history", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN).script(/tailscale up/, { exitCode: 1 }).script(/gh auth status/, { exitCode: 0 }).script(/^test -d/, { exitCode: 0 })
    fake.stopExitCode = 1
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", withSecrets(new FakeAuthKeys({ remove: "Tailscale refused to delete auth key kKeyCNTRL (500)" }))))
    const expected = { code: "commandFailed", values: { code: 1 }, cleanup: { code: "tailscaleKeyNotDeleted", values: { key: "kKeyCNTRL", message: "Tailscale refused to delete auth key kKeyCNTRL (500)" }, cleanup: { code: "sliceNotStopped", values: { code: 1 } } } }
    expect(job.steps.find((step) => step.id === "tailscale")?.error).toEqual(expected)
    expect(forHistory(job).steps.find((step) => step.id === "tailscale")?.error).toEqual(expected)
  })

  it.each([["degraded\n", "done"], ["starting\n", "failed"]])("accepts a booted container only once systemd reports %j", async (stdout, state) => {
    const fake = new FakeIncus().running("alpha").script(/is-system-running/, { exitCode: 1, stdout })
    const job = await run("provision", provisionSteps(client(fake), "alpha", "o/r", IMAGE))
    expect(job.steps.find((step) => step.id === "waitTailscaled")?.state).toBe(state)
  })

  it("bounds every status probe with the probe deadline", async () => {
    const fake = new FakeIncus().script(/tailscale status/, NEEDS_LOGIN, JOINED).script(/gh auth status/, { exitCode: 1 }).script(/^test -d/, { exitCode: 1 })
    await run("provision", provisionSteps(client(fake), "alpha", "o/r", SECRETS))
    for (const pattern of [/tailscale status/, /ssh-keygen/, /gh auth status/, /^test -d/]) {
      expect(fake.calls.find((call) => pattern.test(call.argv.join(" ")))?.options.deadline?.ms, String(pattern)).toBe(PROBE_DEADLINE_MS)
    }
  })
})

describe("delete", () => {
  const LOGOUTS = ["logoutClaude", "logoutCodex", "logoutHappier", "logoutGithub", "logoutVercel", "logoutSupabase", "logoutTwg"] as const
  const allLogouts = (state: string) => Object.fromEntries(LOGOUTS.map((id) => [id, state]))

  it("marks the instance first, logs out of every account it is logged into, then deletes", async () => {
    const fake = new FakeIncus()
      .running("alpha")
      .script(/codex login status/, { exitCode: 1 })
      .script(/gh auth token/, { exitCode: 1 })
      .script(/supabase\/access-token/, { exitCode: 1 })
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toEqual({ mark: "done", stopJobs: "skipped", stopRemoteControl: "skipped", logoutClaude: "done", logoutCodex: "skipped", logoutHappier: "done", logoutGithub: "skipped", logoutVercel: "done", logoutSupabase: "skipped", logoutTwg: "done", readTailscaleNode: "done", delete: "done", deleteTailscaleDevice: "done", purgeTelemetry: "done", recordDeletion: "done" })
    expect(fake.configLog).toEqual([JSON.stringify({ "user.worker-state": "deleting" })])
    const logouts = fake.calls.map(line).filter((command) => /logout/.test(command))
    expect(logouts.map((command) => command.replace(/^sudo -H -u dev bash -c \S+ \S+ "\$@" bash /, ""))).toEqual([
      expect.stringContaining("timeout 60 claude auth logout"),
      expect.stringContaining("timeout 60 happier auth logout"),
      expect.stringContaining("timeout 60 vercel logout"),
      expect.stringContaining("timeout 60 twg logout -o json"),
    ])
    expect(fake.calls.every((call) => !/codex logout|gh auth logout|supabase logout/.test(line(call)))).toBe(true)
    expect(fake.calls.find((call) => /gh auth token/.test(line(call)))?.argv.at(-1)).toBe("gh auth token --hostname github.com >/dev/null")
    expect(fake.instances.has("alpha")).toBe(false)
  })

  it("logs out of TWG only with stored credentials, and fails when its logout could not revoke the tokens at Atlassian", async () => {
    const none = new FakeIncus().running("alpha").script(/twg auth storage status/, { exitCode: 1 })
    expect(states(await run("delete", deleteSteps(client(none), "alpha", hooks()))).logoutTwg).toBe("skipped")
    expect(none.calls.some((call) => /twg logout/.test(line(call)))).toBe(false)
    const unrevoked = new FakeIncus().running("alpha").script(/twg logout/, { exitCode: 1 })
    const job = await run("delete", deleteSteps(client(unrevoked), "alpha", hooks()))
    expect(states(job).logoutTwg).toBe("failed")
    expect(states(job).delete).toBe("done")
    const command = unrevoked.calls.find((call) => /twg logout/.test(line(call)))!.argv.at(-1)
    expect(command).toContain('select(startswith("Could not revoke"))')
    expect(unrevoked.calls.find((call) => /twg auth storage status/.test(line(call)))!.argv.at(-1)).toContain('.data.authority != "none"')
  })

  it("logs out of Supabase when its token file exists, whatever its logout prints", async () => {
    const fake = new FakeIncus().running("alpha").script(/supabase logout/, { exitCode: 0, stdout: "Do you want to log out? This will remove the access token from your system. [y/N] y\nYou were not logged in, nothing to do.\n" })
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job).logoutSupabase).toBe("done")
    expect(fake.calls.find((call) => /supabase\/access-token/.test(line(call)))?.argv.at(-1)).toBe('[ -e "$HOME/.supabase/access-token" ]')
  })

  it.each([
    ["a failed logout", /claude auth logout/, { exitCode: 1 }],
    ["an unreadable login status", /happier auth status/, { exitCode: 5 }],
  ] as const)("reports %s explicitly and still deletes", async (_, pattern, result) => {
    const fake = new FakeIncus().running("alpha").script(pattern, result)
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(job.state).toBe("failed")
    expect(job.steps.filter((step) => step.state === "failed")).toEqual([expect.objectContaining({ error: { code: "commandFailed", values: { code: result.exitCode } } })])
    expect(states(job).delete).toBe("done")
    expect(fake.instances.has("alpha")).toBe(false)
  })

  it("keeps the error output of the failing command on its step, without colour codes, however much the job printed", async () => {
    const fake = new FakeIncus().running("alpha").script(/claude auth logout/, { exitCode: 1, stdout: "x".repeat(300 * 1024), stderr: "\u001b[31mError: session already revoked\u001b[0m\n" })
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(job.output).not.toContain("session already revoked")
    expect(job.steps.find((step) => step.id === "logoutClaude")).toEqual({ id: "logoutClaude", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "Error: session already revoked" } } })
  })

  it("keeps only the end of a long error output, from its first whole word", async () => {
    const fake = new FakeIncus().running("alpha").script(/claude auth logout/, { exitCode: 1, stderr: `${"a".repeat(600)} cut here: the cause\n` })
    const detail = (await run("delete", deleteSteps(client(fake), "alpha", hooks()))).steps.find((step) => step.id === "logoutClaude")?.error?.values?.detail
    expect(detail).toBe("… cut here: the cause")
  })

  it("records the deletion with the repository once the container is gone", async () => {
    recorded.length = 0
    const fake = new FakeIncus().running("alpha")
    fake.instances.get("alpha")!.config["user.repo"] = "octocat/alpha"
    const before = Date.now()
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks(async (event) => {
      expect(fake.instances.has("alpha")).toBe(false)
      recorded.push(event)
    })))
    expect(states(job).recordDeletion).toBe("done")
    expect(job.info.repo).toBe("octocat/alpha")
    expect(recorded).toEqual([{ project: "alpha", repo: "octocat/alpha", deletedAt: new Date(job.info.deletedAt!) }])
    expect(recorded[0].deletedAt.getTime()).toBeGreaterThanOrEqual(before)
  })

  it("reports a deletion event that SigNoz refused without undoing the deletion", async () => {
    const fake = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks(async () => {
      throw new Error("OTLP answered 503")
    })))
    expect(job.state).toBe("failed")
    expect(job.steps.find((step) => step.id === "recordDeletion")).toMatchObject({ state: "failed", error: { code: "eventFailed", values: { message: "OTLP answered 503" } } })
    expect(states(job).delete).toBe("done")
    expect(fake.instances.has("alpha")).toBe(false)
  })

  it("counts a delete that Incus completed although its answer was lost", async () => {
    recorded.length = 0
    const fake = new FakeIncus().running("alpha")
    const remove = fake.deleteInstance.bind(fake)
    fake.deleteInstance = async (name: string) => {
      await remove(name)
      throw new Error("operation exceeded 300000 ms")
    }
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ delete: "done", purgeTelemetry: "done", recordDeletion: "done" })
    expect(recorded).toHaveLength(1)
  })

  it("deletes the SigNoz data of the project once the container is gone", async () => {
    purged.length = 0
    const fake = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks(undefined, async (project) => {
      expect(fake.instances.has(project)).toBe(false)
      purged.push(project)
    })))
    expect(states(job).purgeTelemetry).toBe("done")
    expect(purged).toEqual(["alpha"])
  })

  it("reports a SigNoz purge that failed without undoing the deletion", async () => {
    const fake = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks(undefined, async () => {
      throw new Error("Interactive authentication required.")
    })))
    expect(job.steps.find((step) => step.id === "purgeTelemetry")).toMatchObject({ state: "failed", error: { code: "purgeFailed", values: { message: "Interactive authentication required." } } })
    expect(states(job)).toMatchObject({ delete: "done", recordDeletion: "done" })
  })

  it("stops Remote Control first when it is installed", async () => {
    const fake = new FakeIncus().running("alpha").script(/show --timestamp/, remoteControl("loaded", "active", "running", 0))
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job).stopRemoteControl).toBe("done")
    const commands = fake.calls.map(line)
    expect(commands.findIndex((command) => command.includes("disable --now claude-remote-control.service"))).toBeLessThan(commands.findIndex((command) => command.includes("claude auth status")))
  })

  it("records nothing when the container could not be deleted", async () => {
    recorded.length = 0
    const fake = new FakeIncus().running("alpha")
    fake.deleteInstance = async () => {
      throw new Error("busy")
    }
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ delete: "failed", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(recorded).toEqual([])
  })

  const instance = (name: string, status: string, config: Record<string, string>): IncusInstance => ({ name, status, profiles: ["default", "project"], config: { "user.repo": "octocat/alpha", ...config }, expanded_config: {} })
  const stopped = (config: Record<string, string> = { "user.tailscale-hostname": "proj-alpha", "user.tailscale-node-id": "nAlphaCNTRL" }) => {
    const fake = new FakeIncus()
    fake.instances.set("alpha", instance("alpha", "Stopped", config))
    return fake
  }

  it("never removes the node of another container carrying the same recorded node, as a restored copy does", async () => {
    removedNodes.length = 0
    const fake = new FakeIncus().running("alpha")
    fake.instances.set("alpha-old", instance("alpha-old", "Stopped", { "user.tailscale-hostname": "proj-alpha", "user.tailscale-node-id": "nAlphaCNTRL" }))
    const job = await run("delete", deleteSteps(client(fake), "alpha-old", hooks()))
    expect(states(job)).toMatchObject({ readTailscaleNode: "done", delete: "done", deleteTailscaleDevice: "skipped" })
    expect(removedNodes).toEqual([])
  })

  it("skips every logout of a stopped instance, then removes the node recorded at its installation, never looked up by name", async () => {
    removedNodes.length = 0
    const job = await run("delete", deleteSteps(client(stopped()), "alpha", hooks()))
    expect(states(job)).toEqual({ mark: "done", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), readTailscaleNode: "done", delete: "done", deleteTailscaleDevice: "done", purgeTelemetry: "done", recordDeletion: "done" })
    expect(removedNodes).toEqual(["nAlphaCNTRL"])
  })

  it("removes only its own node when another node holds the name it was meant to have", async () => {
    removedNodes.length = 0
    const fake = stopped({ "user.tailscale-hostname": "proj-foo-1", "user.tailscale-node-id": "nFooOneCNTRL" })
    fake.instances.set("foo", instance("foo", "Running", { "user.tailscale-hostname": "proj-foo", "user.tailscale-node-id": "nFooCNTRL" }))
    fake.instances.set("foo-1-1", instance("foo-1-1", "Stopped", { "user.tailscale-hostname": "proj-foo-1-1", "user.tailscale-node-id": "nFooOneOneCNTRL" }))
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ readTailscaleNode: "done", deleteTailscaleDevice: "done" })
    expect(removedNodes).toEqual(["nFooOneCNTRL"])
  })

  const JOINED_STATE = JSON.stringify({ _machinekey: btoa("privkey:secret-machine-key"), _profiles: btoa(JSON.stringify({ a1b2: { ID: "a1b2", NodeID: "nAlphaCNTRL" } })), "profile-a1b2": btoa("{}") })

  it.each([
    ["no tailscaled state at all", null],
    ["a state with a machine key and no profile", JSON.stringify({ _machinekey: btoa("privkey:secret-machine-key") })],
    ["a state whose profiles are empty", JSON.stringify({ _machinekey: btoa("privkey:secret-machine-key"), _profiles: btoa("{}") })],
  ])("deletes a stopped instance without a recorded node that never joined the tailnet, read from %s, with no device to remove", async (_, state) => {
    removedNodes.length = 0
    const fake = stopped({ "user.tailscale-hostname": "proj-alpha" })
    if (state !== null) fake.files.set("/var/lib/tailscale/tailscaled.state", state)
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ readTailscaleNode: "done", mark: "done", delete: "done", deleteTailscaleDevice: "skipped" })
    expect(fake.instances.has("alpha")).toBe(false)
    expect(removedNodes).toEqual([])
  })

  it("refuses an unreadable tailscaled state of a stopped instance without ever showing it", async () => {
    const fake = stopped({ "user.tailscale-hostname": "proj-alpha" })
    fake.files.set("/var/lib/tailscale/tailscaled.state", '{"_machinekey": "privkey:secret-machine-key", "_profiles": 3')
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ readTailscaleNode: "failed", mark: "skipped", delete: "skipped" })
    expect(JSON.stringify(job)).not.toContain("secret-machine-key")
    expect(fake.instances.has("alpha")).toBe(true)
  })

  it("touches nothing, not even the mark, for a stopped instance that joined the tailnet without a recorded node", async () => {
    removedNodes.length = 0
    const fake = stopped({ "user.tailscale-hostname": "proj-alpha" })
    fake.files.set("/var/lib/tailscale/tailscaled.state", JOINED_STATE)
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toEqual({ readTailscaleNode: "failed", mark: "skipped", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), delete: "skipped", deleteTailscaleDevice: "skipped", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(job.steps.find((step) => step.id === "readTailscaleNode")?.error).toEqual({ code: "tailscaleNodeUnknown" })
    expect(fake.instances.get("alpha")!.config["user.worker-state"]).toBeUndefined()
    expect(removedNodes).toEqual([])
  })

  it("touches nothing for a running container joined without a recorded node, never removing it on its word alone", async () => {
    removedNodes.length = 0
    const fake = new FakeIncus().running("alpha")
    delete fake.instances.get("alpha")!.config["user.tailscale-node-id"]
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toEqual({ readTailscaleNode: "failed", mark: "skipped", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), delete: "skipped", deleteTailscaleDevice: "skipped", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(job.steps.find((step) => step.id === "readTailscaleNode")?.error).toEqual({ code: "tailscaleNodeUnknown" })
    expect(fake.calls.every((call) => !/logout/.test(line(call)))).toBe(true)
    expect(fake.instances.has("alpha")).toBe(true)
    expect(removedNodes).toEqual([])
  })

  it("touches nothing for a running container whose node is not the one recorded", async () => {
    removedNodes.length = 0
    const fake = new FakeIncus().running("alpha").script(/tailscale status/, { exitCode: 0, stdout: JSON.stringify({ BackendState: "Running", Self: { ID: "nOtherCNTRL", DNSName: "proj-alpha.example.ts.net." } }) })
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(job.steps.find((step) => step.id === "readTailscaleNode")?.error).toEqual({ code: "tailscaleNodeChanged", values: { recorded: "nAlphaCNTRL", node: "nOtherCNTRL" } })
    expect(states(job)).toEqual({ readTailscaleNode: "failed", mark: "skipped", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), delete: "skipped", deleteTailscaleDevice: "skipped", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(fake.instances.has("alpha")).toBe(true)
    expect(removedNodes).toEqual([])
  })

  it("removes the Tailscale device read before the deletion, once the container is gone", async () => {
    removedNodes.length = 0
    const fake = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks(undefined, undefined, async (nodeId) => {
      expect(fake.instances.has("alpha")).toBe(false)
      removedNodes.push(nodeId)
    })))
    expect(states(job)).toMatchObject({ readTailscaleNode: "done", deleteTailscaleDevice: "done" })
    expect(removedNodes).toEqual(["nAlphaCNTRL"])
    expect(fake.calls.some((call) => /tailscale logout/.test(line(call)))).toBe(false)
  })

  it("reads the node of the container alone, bounded and kept out of the job output, before marking anything", async () => {
    const fake = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(job.steps[0]).toEqual({ id: "readTailscaleNode", state: "done" })
    const status = fake.calls.find((call) => /tailscale status/.test(line(call)))!
    expect(status.argv).toEqual(["tailscale", "status", "--json", "--peers=false"])
    expect(status.options.deadline).toEqual({ ms: PROBE_DEADLINE_MS, label: "tailscale status" })
    expect(job.output).not.toContain("BackendState")
  })

  it("has no device to remove for a running container that never joined the tailnet", async () => {
    removedNodes.length = 0
    const fake = new FakeIncus().running("alpha").script(/tailscale status/, NEEDS_LOGIN)
    delete fake.instances.get("alpha")!.config["user.tailscale-node-id"]
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toMatchObject({ readTailscaleNode: "done", delete: "done", deleteTailscaleDevice: "skipped" })
    expect(removedNodes).toEqual([])
  })

  it("reports a Tailscale device that could not be removed without undoing the deletion, and deletes nothing while the node is unreadable", async () => {
    const refused = new FakeIncus().running("alpha")
    const job = await run("delete", deleteSteps(client(refused), "alpha", hooks(undefined, undefined, async () => {
      throw new Error("Tailscale OAuth token refused (401)")
    })))
    expect(job.steps.find((step) => step.id === "deleteTailscaleDevice")).toMatchObject({ state: "failed", error: { code: "tailscaleDeviceNotDeleted", values: { node: "nAlphaCNTRL", message: "Tailscale OAuth token refused (401)" } } })
    expect(states(job)).toMatchObject({ delete: "done", purgeTelemetry: "done", recordDeletion: "done" })
    const unreadable = new FakeIncus().running("alpha").script(/tailscale status/, { exitCode: 1 })
    const unread = await run("delete", deleteSteps(client(unreadable), "alpha", hooks()))
    expect(states(unread)).toEqual({ readTailscaleNode: "failed", mark: "skipped", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), delete: "skipped", deleteTailscaleDevice: "skipped", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(unreadable.instances.has("alpha")).toBe(true)
  })

  it("does nothing when the instance cannot be marked", async () => {
    const fake = new FakeIncus().running("alpha")
    fake.setConfig = async () => {
      throw new Error("forbidden")
    }
    const job = await run("delete", deleteSteps(client(fake), "alpha", hooks()))
    expect(states(job)).toEqual({ readTailscaleNode: "done", mark: "failed", stopJobs: "skipped", stopRemoteControl: "skipped", ...allLogouts("skipped"), delete: "skipped", deleteTailscaleDevice: "skipped", purgeTelemetry: "skipped", recordDeletion: "skipped" })
    expect(fake.instances.has("alpha")).toBe(true)
  })

  it.each(["fullUpdate", "updateAgents"] as const)("wins over a running %s: marks, cancels it, then deletes", async (kind) => {
    const fake = new FakeIncus().running("alpha").script(WORKER_UPDATE, { exitCode: 0, hang: true })
    const registry = new JobRegistry()
    const steps = kind === "fullUpdate" ? fullUpdateSteps(client(fake), "alpha", INPUTS) : updateAgentsSteps(client(fake), "alpha", INPUTS)
    const update = registry.start(kind, "alpha", steps)!
    while (!fake.calls.some((call) => WORKER_UPDATE.test(call.argv.join(" ")))) await tick()
    const order: string[] = []
    const marking = client(fake).setConfig.bind(fake)
    fake.setConfig = async (name, config) => {
      order.push(`mark while update ${registry.get(update.id)!.state}`)
      await marking(name, config)
    }
    expect(registry.start("provision", "alpha", [])).toBeNull()
    const removal = registry.start("delete", "alpha", deleteSteps(client(fake), "alpha", { ...hooks(), stopRunningJobs: () => registry.stopJobs("alpha", PREEMPTED_BY_DELETE) }), { alongside: PREEMPTED_BY_DELETE })
    const deleted = await settle(registry, removal)
    expect(order).toEqual(["mark while update running"])
    expect(registry.get(update.id)!.state).toBe("cancelled")
    expect(states(deleted)).toEqual({ mark: "done", stopJobs: "done", stopRemoteControl: "skipped", ...allLogouts("done"), readTailscaleNode: "done", delete: "done", deleteTailscaleDevice: "done", purgeTelemetry: "done", recordDeletion: "done" })
    expect(fake.instances.has("alpha")).toBe(false)
  })

  it("never runs alongside a provisioning job", () => {
    const registry = new JobRegistry()
    registry.start("provision", "alpha", [{ id: "create", run: () => new Promise(() => undefined) }])
    expect(registry.start("delete", "alpha", [], { alongside: PREEMPTED_BY_DELETE })).toBeNull()
  })
})

describe("updates", () => {
  it("refuses at once while an agent works, with the agents and their activity", async () => {
    const fake = new FakeIncus().script(AGENT_STATUS, BUSY)
    const job = await run("updateAgents", updateAgentsSteps(client(fake), "alpha", INPUTS))
    expect(states(job)).toEqual({ checkIdle: "failed", updateAgents: "skipped" })
    expect(job.steps[0].error).toEqual({ code: "agentRunning", values: { agents: "claude", activity: "background" } })
    expect(fake.calls.filter((call) => AGENT_STATUS.test(line(call)))).toHaveLength(1)
    expect(fake.calls.every((call) => call.options.deadline?.ms === PROBE_DEADLINE_MS)).toBe(true)
  })

  it("reports broken agent tracking with its cause, and a report it cannot trust", async () => {
    const broken = await run("updateAgents", updateAgentsSteps(client(new FakeIncus().script(AGENT_STATUS, BROKEN)), "alpha", INPUTS))
    expect(broken.steps[0].error).toEqual({ code: "agentTrackingBroken", values: { message: "invalid marker /run/user/1001/agent-turns/x" } })
    for (const script of [{ exitCode: 10, stdout: IDLE.stdout }, { exitCode: 0, stdout: "not json" }]) {
      const job = await run("updateAgents", updateAgentsSteps(client(new FakeIncus().script(AGENT_STATUS, script)), "alpha", INPUTS))
      expect(job.steps[0]).toMatchObject({ state: "failed", error: { code: "unexpected" } })
    }
  })

  it("reports the agent report of an update refused under the lock", async () => {
    const fake = new FakeIncus().script(WORKER_UPDATE, { exitCode: 76, stderr: `worker: an agent is working: ${JSON.stringify(BUSY_REPORT)}\n` })
    expect((await run("updateAgents", updateAgentsSteps(client(fake), "alpha", INPUTS))).steps[1].error).toEqual({ code: "agentRunning", values: { agents: "claude", activity: "background" } })
    const broken = new FakeIncus().script(WORKER_UPDATE, { exitCode: 74, stderr: `worker: agent tracking broken: ${JSON.stringify(BROKEN_REPORT)}\n` })
    expect((await run("updateAgents", updateAgentsSteps(client(broken), "alpha", INPUTS))).steps[1].error).toEqual({ code: "agentTrackingBroken", values: { message: "invalid marker /run/user/1001/agent-turns/x" } })
  })

  it("reports a container kept locked by another update", async () => {
    const fake = new FakeIncus().script(WORKER_UPDATE, { exitCode: 75, stderr: `worker: another run holds ${WORKER_LOCK}\n` })
    const job = await run("updateAgents", updateAgentsSteps(client(fake), "alpha", INPUTS))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "updateLocked" } })
  })

  it.each([
    ["updateAgents", (fake: FakeIncus) => updateAgentsSteps(client(fake), "alpha", INPUTS)],
    ["fullUpdate", (fake: FakeIncus) => fullUpdateSteps(client(fake), "alpha", INPUTS)],
  ] as const)("reads the exit codes the worker command announces for %s, and shows its notices even when it fails", async (kind, steps) => {
    const busy = new FakeIncus().script(WORKER_UPDATE, { exitCode: 76, stderr: `worker: an agent is working: ${JSON.stringify(BUSY_REPORT)}\n` })
    expect((await run(kind, steps(busy))).steps[1]).toMatchObject({ state: "failed", error: { code: "agentRunning" } })
    const renumbered = new FakeIncus().script(/^worker exit-codes$/, { exitCode: 0, stdout: EXIT_CODES.stdout!.replace('"lock_busy": 75', '"lock_busy": 99') }).script(WORKER_UPDATE, { exitCode: 99 })
    expect((await run(kind, steps(renumbered))).steps[1]).toMatchObject({ state: "failed", error: { code: "updateLocked" } })
    const notices = ["Remote Control restart deferred: agent turn in progress", "browser restart deferred: agent turn in progress", "ACTION NEEDED: Remote Control failed, re-enable it from the admin UI"]
    const noted = new FakeIncus().script(WORKER_UPDATE, { exitCode: 0, stdout: `claude updated\nworker-notice: ${notices[0]}\nnot worker-notice: x\nworker-notice: ${notices[1]}\n\u001b[32mworker-notice: ${notices[2]}\u001b[0m\n`, stderr: "worker-notice: on stderr\n" })
    const job = await run(kind, steps(noted))
    expect(job.state).toBe("done")
    expect(job.info.notices).toBe(notices.join("\n"))
    const failed = new FakeIncus().script(WORKER_UPDATE, { exitCode: 1, stdout: `worker-notice: ${notices[0]}\n`, stderr: "worker: happier: not paired but happier-daemon.default.service is 'loaded enabled'\n" })
    const failure = await run(kind, steps(failed))
    expect(failure.info.notices).toBe(notices[0])
    expect(failure.steps[1].error).toEqual({ code: "workerFailed", values: { code: 1, message: "happier: not paired but happier-daemon.default.service is 'loaded enabled'" } })
    const killed = new FakeIncus().script(WORKER_UPDATE, { exitCode: 124 })
    expect((await run(kind, steps(killed))).steps[1].error).toEqual({ code: "commandFailed", values: { code: 124 } })
  })

  it("refuses a container whose worker command does not announce its exit codes", async () => {
    const old = new FakeIncus().script(/^worker exit-codes$/, { exitCode: 64, stderr: "usage: worker agent-status\n" })
    const job = await run("updateAgents", updateAgentsSteps(client(old), "alpha", INPUTS))
    expect(job.steps[0]).toMatchObject({ state: "failed", error: { code: "workerMissing", values: { message: "usage: worker agent-status" } } })
    expect(old.calls.some((call) => WORKER_UPDATE.test(line(call)))).toBe(false)
  })

  it.each([
    ["updateAgents", (fake: FakeIncus) => updateAgentsSteps(client(fake), "alpha", INPUTS), "timeout -k 60 1800 worker update agents"],
    ["fullUpdate", (fake: FakeIncus) => fullUpdateSteps(client(fake), "alpha", INPUTS), "timeout -k 60 2400 worker update project"],
  ] as const)("runs %s through the worker command, the releases manifest of admin, the GitHub token and the Happier relay on its stdin", async (kind, steps, command) => {
    const fake = new FakeIncus()
    const job = await run(kind, steps(fake))
    expect(job.state).toBe("done")
    expect(fake.calls.map(line)).toEqual(["worker exit-codes", "worker agent-status", "worker exit-codes", command])
    expect(fake.calls.map((call) => call.stdin)).toEqual(["", "", "", `${MANIFEST}ghp_updateToken\n${RELAY}\n`])
    expect(JSON.stringify(job)).not.toContain("ghp_updateToken")
    expect(fake.calls.every((call) => !call.argv.join(" ").includes("ghp_updateToken"))).toBe(true)
  })

  it("redacts the GitHub token from a releases failure that echoes it", async () => {
    const job = await run("updateAgents", updateAgentsSteps(client(new FakeIncus()), "alpha", { ...INPUTS, releases: async () => {
      throw new Error("Command failed: worker releases\nGitHub refused token ghp_updateToken (401)")
    } }))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "releasesUnresolved", values: { message: "Command failed: worker releases\nGitHub refused token [redacted] (401)" } } })
    expect(JSON.stringify(job)).not.toContain("ghp_updateToken")
  })

  it("never updates without the releases manifest", async () => {
    const fake = new FakeIncus()
    const job = await run("updateAgents", updateAgentsSteps(client(fake), "alpha", { ...INPUTS, releases: async () => {
      throw new Error("worker releases: GitHub answered 503")
    } }))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "releasesUnresolved", values: { message: "worker releases: GitHub answered 503" } } })
    expect(fake.calls.some((call) => WORKER_UPDATE.test(line(call)))).toBe(false)
  })
})

describe("cancellation", () => {
  const hanging: [JobKind, (fake: FakeIncus) => StepDefinition[], RegExp][] = [
    ["provision", (fake) => provisionSteps(client(fake), "alpha", "o/r", IMAGE), /until systemctl/],
    ["updateAgents", (fake) => updateAgentsSteps(client(fake), "alpha", INPUTS), WORKER_UPDATE],
    ["fullUpdate", (fake) => fullUpdateSteps(client(fake), "alpha", INPUTS), WORKER_UPDATE],
    ["claudeLogin", (fake) => claudeLoginSteps(client(fake), "alpha"), /claude auth login/],
    ["codexLogin", (fake) => codexLoginSteps(client(fake), "alpha"), /codex login --device-auth/],
    ["vercelLogin", (fake) => vercelLoginSteps(client(fake), "alpha"), /vercel login/],
    ["m365Login", (fake) => m365LoginSteps(client(fake), "alpha", { clientId: "9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24", tenantId: "0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90" }), /m365 login/],
    ["gwsLogin", (fake) => (fake.owners.set("/home/dev", { uid: 1001, gid: 1001, mode: "0750" }), gwsLoginSteps(client(fake), "alpha", { clientId: "1-a.apps.googleusercontent.com", projectId: "worker-workspace", clientSecret: "GOCSPX-0123456789abcdefghij" })), /gws auth login/],
  ]

  it.each(hanging)("cancels a running %s job and interrupts its command", async (kind, steps, pattern) => {
    const fake = new FakeIncus().running("alpha").script(pattern, { exitCode: 0, hang: true })
    const registry = new JobRegistry()
    const started = registry.start(kind, "alpha", steps(fake))!
    while (!fake.calls.some((call) => pattern.test(call.argv.join(" ")))) await tick()
    expect(registry.cancel(started.id)).toBe(true)
    const job = await settle(registry, started)
    expect(job.state).toBe("cancelled")
    expect(job.steps.filter((step) => step.error?.code === "cancelled")).toHaveLength(1)
    expect(job.steps.every((step) => step.state !== "running" && step.state !== "pending")).toBe(true)
    expect(registry.cancel(started.id)).toBe(false)
    expect(fake.stops).toEqual([jobSlice(started.id)])
  })
})

describe("agent logins", () => {
  const awaitInput = async (registry: JobRegistry, id: string) => {
    while (!registry.get(id)!.awaitingInput) await tick()
  }

  it("shows the Claude URL, accepts a new code after an invalid one, and verifies", async () => {
    const fake = new FakeIncus().script(/claude auth login/, { exitCode: 0, stdout: "visit: https://claude.com/cai/oauth/authorize?x=1\nPaste code here if prompted > ", waitForStdin: true, exitOn: "good-code" })
    const registry = new JobRegistry()
    const started = registry.start("claudeLogin", "alpha", claudeLoginSteps(client(fake), "alpha"))!
    await awaitInput(registry, started.id)
    expect(registry.get(started.id)!.info.url).toBe("https://claude.com/cai/oauth/authorize?x=1")
    expect(registry.provideInput(started.id, "bad-code")).toBe(true)
    await awaitInput(registry, started.id)
    expect(registry.get(started.id)!.output).toContain("Invalid code.")
    expect(registry.provideInput(started.id, "good-code")).toBe(true)
    const job = await settle(registry, started)
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    expect(fake.stdinOf(/claude auth login/)).toEqual(["bad-code\ngood-code\n"])
  })

  it("never shows a URL outside the login hosts", async () => {
    const fake = new FakeIncus().script(/claude auth login/, { exitCode: 0, stdout: "visit: https://evil.example/claude.com https://claude.com.evil.example/x\n", waitForStdin: true, exitOn: "x" })
    const registry = new JobRegistry()
    const started = registry.start("claudeLogin", "alpha", claudeLoginSteps(client(fake), "alpha"))!
    await awaitInput(registry, started.id)
    expect(registry.get(started.id)!.info.url).toBeUndefined()
    registry.cancel(started.id)
    await settle(registry, started)
  })

  it("shows the Claude URL only once it is complete", async () => {
    const fake = new FakeIncus().script(/claude auth login/, { exitCode: 0, hang: true, stdout: "visit: https://claude.com/cai/oauth/authorize?code=true&cli" })
    const registry = new JobRegistry()
    const started = registry.start("claudeLogin", "alpha", claudeLoginSteps(client(fake), "alpha"))!
    await awaitInput(registry, started.id)
    expect(registry.get(started.id)!.info.url).toBeUndefined()
    fake.calls[0].options.onOutput!("ent_id=x&state=y\nPaste code here if prompted > ")
    expect(registry.get(started.id)!.info.url).toBe("https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=y")
    registry.cancel(started.id)
    await settle(registry, started)
  })

  it("parses only the first 64 KiB of output", async () => {
    const fake = new FakeIncus().script(/codex login --device-auth/, { exitCode: 124, stdout: `${"x".repeat(LOGIN_PARSE_LIMIT)}\nhttps://auth.openai.com/codex/device\nABCD-12345\n` })
    const job = await run("codexLogin", codexLoginSteps(client(fake), "alpha"))
    expect(job.info).toEqual({})
  })

  it("stops parsing once the URL and code are known", async () => {
    const fake = new FakeIncus().script(/codex login --device-auth/, { exitCode: 0, hang: true, stdout: "https://auth.openai.com/codex/device\nABCD-12345\n" })
    const registry = new JobRegistry()
    const started = registry.start("codexLogin", "alpha", codexLoginSteps(client(fake), "alpha"))!
    while (!registry.get(started.id)!.info.code) await tick()
    fake.calls[0].options.onOutput!("https://auth.openai.com/other\nZZZZ-99999\n")
    expect(registry.get(started.id)!.info).toEqual({ url: "https://auth.openai.com/codex/device", code: "ABCD-12345" })
    registry.cancel(started.id)
    await settle(registry, started)
  })

  it("parses the Codex URL and code and reports a failed login", async () => {
    const fake = new FakeIncus().script(/codex login --device-auth/, { exitCode: 124, stdout: "   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n   \u001b[94mTANP-5ZZCD\u001b[0m\n" })
    const job = await run("codexLogin", codexLoginSteps(client(fake), "alpha"))
    expect(job.info).toEqual({ url: "https://auth.openai.com/codex/device", code: "TANP-5ZZCD" })
    expect(states(job)).toEqual({ login: "failed", verify: "skipped" })
    expect(job.steps[0].error).toEqual({ code: "commandFailed", values: { code: 124 } })
  })
})

describe("command-line tool logins", () => {
  const VERCEL_OUT = "Vercel CLI 62.5.0 (Node.js 24.21.0)\n> \n  Visit https://vercel.com/oauth/device?user_code=TTLB-HWVP\n\nWaiting for authentication...\n"
  const M365_OUT = "🌶️  To sign in, use a web browser to open the page https://login.microsoft.com/device and enter the code LTFHYMSFV to authenticate.\n"
  const GWS_URL = "https://accounts.google.com/o/oauth2/auth?scope=https://www.googleapis.com/auth/drive%20openid&access_type=offline&redirect_uri=http://localhost:34519&response_type=code&client_id=123-abc.apps.googleusercontent.com&prompt=select_account+consent"
  const GWS_OUT = `Open this URL in your browser to authenticate:\n\n  ${GWS_URL}\n\n`
  const GOOGLE = { clientId: "123-abc.apps.googleusercontent.com", projectId: "worker-workspace", clientSecret: "GOCSPX-s3cretValue0123456789ab" }
  const DEV = { uid: 1001, gid: 1001, mode: "0750" }

  it("shows the Vercel device URL and code, then verifies with vercel whoami", async () => {
    const fake = new FakeIncus().running("alpha").script(/vercel login/, { exitCode: 0, stdout: VERCEL_OUT }).script(/vercel whoami/, { exitCode: 0, stdout: "octocat\n" })
    const job = await run("vercelLogin", vercelLoginSteps(client(fake), "alpha"))
    expect(job.info).toEqual({ url: "https://vercel.com/oauth/device?user_code=TTLB-HWVP", code: "TTLB-HWVP" })
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    expect(fake.calls.find((call) => /vercel login/.test(line(call)))?.slice).toBe(jobSlice(job.id))
  })

  it("fails the Vercel verification when whoami still says logged out", async () => {
    const fake = new FakeIncus().running("alpha").script(/vercel login/, { exitCode: 0, stdout: VERCEL_OUT }).script(/vercel whoami/, { exitCode: 1, stderr: "> Logged out.\n" })
    const job = await run("vercelLogin", vercelLoginSteps(client(fake), "alpha"))
    expect(job.steps[1]).toEqual({ id: "verify", state: "failed", error: { code: "notLoggedIn" } })
  })

  it("replaces the GitHub token on standard input only, redacted, then checks gh", async () => {
    const token = "github_pat_newProjectToken0123456789"
    const fake = new FakeIncus().running("alpha").script(/gh auth login --with-token/, { exitCode: 0 }).script(/gh auth status --hostname github.com/, { exitCode: 0, stdout: "github.com\n  ✓ Logged in\n" })
    const job = await run("githubLogin", githubLoginSteps(client(fake), "alpha", token))
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    expect(fake.stdinOf(/gh auth login --with-token/)).toEqual([`${token}\n`])
    expect(fake.calls.some((call) => /gh auth setup-git/.test(line(call)))).toBe(true)
    expect(fake.calls.every((call) => !line(call).includes(token))).toBe(true)
  })

  it("reports a GitHub token that gh refuses, with its message and without the token", async () => {
    const token = "github_pat_refusedToken0123456789"
    const fake = new FakeIncus().running("alpha").script(/gh auth login --with-token/, { exitCode: 1, stderr: `error validating token ${token}: HTTP 401: Bad credentials (https://api.github.com/)\n` })
    const job = await run("githubLogin", githubLoginSteps(client(fake), "alpha", token))
    expect(job.steps[0]).toEqual({ id: "login", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "error validating token [redacted]: HTTP 401: Bad credentials (https://api.github.com/)" } } })
  })

  it.each<[JobKind, (incus: IncusClient) => StepDefinition[], string, string]>([
    ["vercelLogin", (incus) => vercelLoginSteps(incus, "alpha"), VERCEL_OUT, "TTLB-HWVP"],
    ["m365Login", (incus) => m365LoginSteps(incus, "alpha", { clientId: "9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24", tenantId: "0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90" }), M365_OUT, "LTFHYMSFV"],
    ["codexLogin", (incus) => codexLoginSteps(incus, "alpha"), "   https://auth.openai.com/codex/device\n   TANP-5ZZCD\n", "TANP-5ZZCD"],
    ["twgLogin", (incus) => twgLoginSteps(incus, "alpha"), "  Visit: https://auth.atlassian.com/oauth/activate?user_code=1A72-0170\r\n  Code:  1A72-0170\r\n", "1A72-0170"],
  ])("keeps no part of the %s device code when the output bound cuts through it", async (kind, steps, out, code) => {
    const stdout = `${out}${"y".repeat(OUTPUT_LIMIT - (out.length - out.lastIndexOf(code) - 2))}`
    expect(stdout.slice(-OUTPUT_LIMIT).startsWith(code.slice(2))).toBe(true)
    const fake = new FakeIncus().running("alpha").script(new RegExp(`${kind.replace("Login", "")} login|worker login ${kind.replace("Login", "")}`), { exitCode: 1, stdout })
    const job = await run(kind, steps(client(fake)))
    expect(job.info.code).toBe(code)
    expect(JSON.stringify(forHistory(job))).not.toContain(code.slice(2))
  })

  it("reads and redacts a Microsoft 365 code split across output chunks", async () => {
    const fake = new FakeIncus().running("alpha").script(/m365 login/, { exitCode: 0, hang: true, stdout: M365_OUT.slice(0, M365_OUT.indexOf("SFV")) })
    const registry = new JobRegistry()
    const started = registry.start("m365Login", "alpha", m365LoginSteps(client(fake), "alpha", { clientId: "9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24", tenantId: "0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90" }))!
    while (!fake.calls.some((call) => /m365 login/.test(line(call)))) await tick()
    await tick()
    expect(registry.get(started.id)!.info.code).toBeUndefined()
    fake.calls.find((call) => /m365 login/.test(line(call)))!.options.onOutput!(M365_OUT.slice(M365_OUT.indexOf("SFV")))
    expect(registry.get(started.id)!.info.code).toBe("LTFHYMSFV")
    expect(registry.get(started.id)!.output).toBe("🌶️  To sign in, use a web browser to open the page [redacted] and enter the code [redacted] to authenticate.\n")
    registry.cancel(started.id)
    await settle(registry, started)
  })

  it("keeps no part of the Google consent address when the output bound cuts through it", async () => {
    const stdout = `${GWS_OUT}${"y".repeat(OUTPUT_LIMIT - (GWS_OUT.length - GWS_OUT.indexOf("client_id")))}`
    expect(stdout.slice(-OUTPUT_LIMIT).startsWith("client_id")).toBe(true)
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, stdout })
    const { registry, started } = gwsJob(fake)
    while (!registry.get(started.id)!.awaitingInput) await tick()
    registry.cancel(started.id)
    const job = await settle(registry, started)
    expect(JSON.stringify(forHistory(job))).not.toContain("client_id")
  })

  const TWG_OUT = "  TWG Login (OAuth)\r\n  🔐 OAuth Device Authentication\r\n  Visit: https://auth.atlassian.com/oauth/activate?user_code=1A72-0170\r\n  Code:  1A72-0170\r\n  ⚠️  Only approve this request if you initiated it from your terminal.\r\n  Open in browser? [Y/n]   Skipping the browser prompt — this terminal could not read an answer. Copy the URL above to authenticate.\r\n●   Waiting for authentication in browser...\r\n"

  it("logs in to TWG through the worker CLI, which gives it a terminal, shows its device page and code, redacted from the output, and verifies with twg whoami", async () => {
    const fake = new FakeIncus().running("alpha").script(/worker login twg/, { exitCode: 0, stdout: TWG_OUT }).script(/twg whoami -o json/, { exitCode: 0, stdout: '{"ok": true}\n' })
    const job = await run("twgLogin", twgLoginSteps(client(fake), "alpha"))
    expect(job.info).toEqual({ url: "https://auth.atlassian.com/oauth/activate?user_code=1A72-0170", code: "1A72-0170" })
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    const login = fake.calls.find((call) => /worker login twg/.test(line(call)))!
    expect(login.argv).toEqual(["timeout", "900", "worker", "login", "twg"])
    expect(login.slice).toBe(jobSlice(job.id))
    expect(job.output).not.toContain("1A72-0170")
    expect(JSON.stringify(forHistory(job))).not.toContain("1A72-0170")
  })

  it("fails the TWG verification when twg whoami says signed out", async () => {
    const fake = new FakeIncus().running("alpha").script(/worker login twg/, { exitCode: 0, stdout: TWG_OUT }).script(/twg whoami -o json/, { exitCode: 77, stdout: '{"ok": false, "error": {"code": "AUTH_REQUIRED", "statusCode": 401}}\n' })
    expect((await run("twgLogin", twgLoginSteps(client(fake), "alpha"))).steps[1]).toEqual({ id: "verify", state: "failed", error: { code: "notLoggedIn" } })
  })

  it("logs in to Microsoft 365 by device code with the installation's application, ids in arguments only", async () => {
    const fake = new FakeIncus().running("alpha").script(/m365 login/, { exitCode: 0, stdout: M365_OUT }).script(/m365 status/, { exitCode: 0, stdout: '{"connectedAs":"admin@contoso.onmicrosoft.com","authType":"deviceCode"}\n' })
    const job = await run("m365Login", m365LoginSteps(client(fake), "alpha", { clientId: "9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24", tenantId: "0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90" }))
    expect(job.info).toEqual({ url: "https://login.microsoft.com/device", code: "LTFHYMSFV" })
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    expect(line(fake.calls.find((call) => /m365 login/.test(line(call)))!)).toContain("m365 login --authType deviceCode --appId 9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24 --tenant 0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90")
  })

  it("checks the Supabase token before storing it, on standard input only, and verifies with supabase whoami", async () => {
    const token = "sbp_0123456789abcdef0123456789abcdef01234567"
    const fake = new FakeIncus().running("alpha").script(/SUPABASE_ACCESS_TOKEN/, { exitCode: 0, stdout: "You are now logged in. Happy coding!\n" }).script(/bash supabase whoami$/, { exitCode: 0, stdout: "user\n" })
    const job = await run("supabaseLogin", supabaseLoginSteps(client(fake), "alpha", token))
    expect(states(job)).toEqual({ login: "done", verify: "done" })
    const login = fake.calls.find((call) => /SUPABASE_ACCESS_TOKEN/.test(line(call)))!
    expect(login.argv.at(-1)).toBe('IFS= read -r token && SUPABASE_ACCESS_TOKEN="$token" supabase whoami >/dev/null && printf "%s\\n" "$token" | supabase login --no-browser')
    expect(login.stdin).toBe(`${token}\n`)
    expect(fake.calls.every((call) => !line(call).includes(token))).toBe(true)
    expect(JSON.stringify(job)).not.toContain(token)
  })

  it("reports an expired Supabase token as a failed check with its message", async () => {
    const fake = new FakeIncus().running("alpha").script(/SUPABASE_ACCESS_TOKEN/, { exitCode: 1, stderr: "Authentication failed: your access token is invalid or has expired. Run `supabase login` to re-authenticate.\n" })
    const job = await run("supabaseLogin", supabaseLoginSteps(client(fake), "alpha", "sbp_x"))
    expect(job.steps).toEqual([
      { id: "login", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "Authentication failed: your access token is invalid or has expired. Run `supabase login` to re-authenticate." } } },
      { id: "verify", state: "skipped" },
    ])
  })

  const gwsJob = (fake: FakeIncus) => {
    fake.owners.set("/home/dev", DEV)
    const registry = new JobRegistry()
    return { registry, started: registry.start("gwsLogin", "alpha", gwsLoginSteps(client(fake), "alpha", GOOGLE))! }
  }

  it("writes the installation's Google client privately, then delivers the pasted redirect to the local callback by curl's standard input", async () => {
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, exitAfter: /curl/, stdout: GWS_OUT }).script(/gws auth status/, { exitCode: 0, stdout: '{"auth_method":"oauth2","token_valid":true}\n' })
    const { registry, started } = gwsJob(fake)
    while (!registry.get(started.id)!.info.url) await tick()
    expect(registry.get(started.id)!.info.url).toBe(GWS_URL)
    expect(registry.provideInput(started.id, "http://localhost:34519/?code=4/0Ab-secret-code&scope=openid")).toBe(true)
    const job = await settle(registry, started)
    expect(states(job)).toEqual({ configureClient: "done", login: "done", verify: "done" })
    expect(fake.stdinOf(/curl/)).toEqual(['url = "http://localhost:34519/?code=4/0Ab-secret-code&scope=openid"\n'])
    expect(line(fake.calls.find((call) => /curl/.test(line(call)))!)).toContain("curl -q --noproxy * ")
    expect(fake.calls.every((call) => !line(call).includes("secret-code"))).toBe(true)
    const file = fake.written.get("/home/dev/.config/gws/client_secret.json")!
    expect(file.owner).toEqual({ uid: 1001, gid: 1001, mode: "0600" })
    expect(JSON.parse(file.content)).toEqual({ installed: { client_id: GOOGLE.clientId, project_id: GOOGLE.projectId, auth_uri: "https://accounts.google.com/o/oauth2/auth", token_uri: "https://oauth2.googleapis.com/token", auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs", client_secret: GOOGLE.clientSecret, redirect_uris: ["http://localhost"] } })
    expect(fake.owners.get("/home/dev/.config/gws")).toEqual({ uid: 1001, gid: 1001, mode: "0700" })
    expect(fake.calls.every((call) => !line(call).includes(GOOGLE.clientSecret))).toBe(true)
    expect(JSON.stringify(job)).not.toContain("secret-code")
  })

  it("refuses a pasted address that is not the local callback of this login, and stops the login", async () => {
    for (const pasted of ["https://localhost:34519/?code=x", "http://localhost:34520/?code=x", "http://evil.example:34519/?code=x", "http://localhost:34519/?error=access_denied", "not a url"]) {
      const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, stdout: GWS_OUT })
      const { registry, started } = gwsJob(fake)
      while (!registry.get(started.id)!.info.url) await tick()
      registry.provideInput(started.id, pasted)
      const job = await settle(registry, started)
      expect(job.steps.find((step) => step.id === "login")).toEqual({ id: "login", state: "failed", error: { code: "redirectInvalid", values: { port: 34519 } } })
      expect(fake.calls.some((call) => /curl/.test(line(call)))).toBe(false)
    }
  })

  it("asks for the address only once the consent URL is shown", async () => {
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true })
    const { registry, started } = gwsJob(fake)
    while (!fake.calls.some((call) => /gws auth login/.test(line(call)))) await tick()
    for (let i = 0; i < 5; i++) await tick()
    expect(registry.get(started.id)!.awaitingInput).toBe(false)
    expect(registry.provideInput(started.id, "http://localhost:34519/?code=early")).toBe(false)
    fake.calls.find((call) => /gws auth login/.test(line(call)))!.options.onOutput!(GWS_OUT)
    while (!registry.get(started.id)!.awaitingInput) await tick()
    registry.cancel(started.id)
    await settle(registry, started)
  })

  it("quotes the pasted address for curl's configuration", async () => {
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, exitAfter: /curl/, stdout: GWS_OUT }).script(/gws auth status/, { exitCode: 0, stdout: '{"auth_method":"oauth2","token_valid":true}\n' })
    const { registry, started } = gwsJob(fake)
    while (!registry.get(started.id)!.awaitingInput) await tick()
    registry.provideInput(started.id, "http://localhost:34519/?code=a\\b")
    await settle(registry, started)
    expect(fake.stdinOf(/curl/)).toEqual(['url = "http://localhost:34519/?code=a\\\\b"\n'])
  })

  it("stops the Google login when the callback cannot be delivered", async () => {
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, stdout: GWS_OUT }).script(/curl/, { exitCode: 7, stderr: "curl: (7) Failed to connect to localhost port 34519\n" })
    const { registry, started } = gwsJob(fake)
    while (!registry.get(started.id)!.awaitingInput) await tick()
    registry.provideInput(started.id, "http://localhost:34519/?code=4/0AeLongCode")
    const job = await settle(registry, started)
    expect(job.steps[1]).toEqual({ id: "login", state: "failed", error: { code: "commandFailed", values: { code: 7, detail: "curl: (7) Failed to connect to localhost port 34519" } } })
  })

  it("stops the Google login after 15 minutes without an address", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 0, hang: true, stdout: GWS_OUT })
      const { registry, started } = gwsJob(fake)
      while (!registry.get(started.id)!.awaitingInput) await vi.advanceTimersByTimeAsync(5)
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      while (registry.get(started.id)!.state === "running") await vi.advanceTimersByTimeAsync(5)
      expect(registry.get(started.id)!.steps[1]).toEqual({ id: "login", state: "failed", error: { code: "redirectTimeout" } })
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports a Google login that ends before any address is pasted", async () => {
    const fake = new FakeIncus().running("alpha").script(/gws auth login/, { exitCode: 2, stderr: "error[auth]: No OAuth client configured.\n" })
    const { registry, started } = gwsJob(fake)
    const job = await settle(registry, started)
    expect(job.steps.map((step) => [step.id, step.state])).toEqual([["configureClient", "done"], ["login", "failed"], ["verify", "skipped"]])
    expect(job.steps[1].error).toEqual({ code: "commandFailed", values: { code: 2, detail: "error[auth]: No OAuth client configured." } })
  })
})

describe("happier pairing", () => {
  const KEY = "Qm9vdHN0cmFwUGFpcmluZ0tleTAxMjM0NTY3ODlhYmNk"
  const PAIRING_SECRET = "c2VjcmV0UGFpcmluZ1ZhbHVlMDEyMzQ1Njc4OWFiY2Rl"
  const LINK = `happier://terminal?key=${KEY}&server=${encodeURIComponent(RELAY)}&pairingSecret=${PAIRING_SECRET}&createdAt=1&expiresAt=2`
  const UNPAIRED: HappierState = { installed: false, active: false, authenticated: false, relay: RELAY, daemonRelay: null }
  const READY: HappierState = { installed: true, active: true, authenticated: true, relay: RELAY, daemonRelay: RELAY }
  const states = (...sequence: HappierState[]) => async () => (sequence.length > 1 ? sequence.shift()! : sequence[0])
  const stepStates = (job: JobSnapshot) => job.steps.map((step) => [step.id, step.state, step.error?.code])

  it("shows the output only once the link is checked, and a cancel stops the job slice only", async () => {
    const fake = new FakeIncus().running("alpha").script(/happier auth login/, { exitCode: 0, hang: true, stdout: `          █▀▀▀█ ▄▀\n          █▄▄▄█ ▀▄\n${LINK}\nhttps://relay/terminal/connect#key=${KEY}&server=${encodeURIComponent(RELAY)}&pairingSecret=${PAIRING_SECRET}&createdAt=1&expiresAt=2\n` })
    const registry = new JobRegistry()
    const started = registry.start("happierPair", "alpha", happierPairSteps(client(fake), "alpha", RELAY, states(UNPAIRED)))!
    while (!registry.get(started.id)!.info.pairLink) await tick()
    expect(registry.get(started.id)!.info.pairLink).toBe(LINK)
    expect(registry.get(started.id)!.output).toBe(`[redacted]\nhttps://relay/terminal/connect#key=[redacted]&server=${encodeURIComponent(RELAY)}&pairingSecret=[redacted]&createdAt=1&expiresAt=2\n`)
    expect(registry.get(started.id)!.state).toBe("running")
    expect(fake.calls[0].argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
    expect(fake.calls[0].slice).toBe(jobSlice(started.id))
    expect(fake.calls[0].stdin).toBe("")
    registry.cancel(started.id)
    const job = await settle(registry, started)
    expect(job.state).toBe("cancelled")
    expect(fake.stops).toEqual([jobSlice(started.id)])
    expect(fake.calls.some((call) => /pkill/.test(call.argv.join(" ")))).toBe(false)
  })

  it("refuses to pair a container whose active profile targets another relay", async () => {
    const fake = new FakeIncus()
    const job = await run("happierPair", happierPairSteps(client(fake), "alpha", RELAY, states({ ...UNPAIRED, relay: "https://api.happier.dev" })))
    expect(stepStates(job)).toEqual([
      ["checkRelay", "failed", "wrongRelay"],
      ["pair", "skipped", undefined],
      ["verifyHappier", "skipped", undefined],
    ])
    expect(job.steps[0].error?.values).toEqual({ url: "https://api.happier.dev" })
    expect(fake.calls).toEqual([])
  })

  it("kills the pairing and never shows a link that targets another relay", async () => {
    const other = LINK.replace(encodeURIComponent(RELAY), encodeURIComponent("https://api.happier.dev"))
    const fake = new FakeIncus().running("alpha").script(/happier auth login/, { exitCode: 0, hang: true, stdout: `QR\n${other}\n` })
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("happierPair", "alpha", happierPairSteps(client(fake), "alpha", RELAY, states(UNPAIRED))))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "wrongRelay", values: { url: "https://api.happier.dev" } } })
    expect(job.info.pairLink).toBeUndefined()
    expect(job.output).toBe("")
    expect(fake.stops).toEqual([jobSlice(job.id)])
  })

  it("succeeds once approved and the daemon runs on the relay with credentials", async () => {
    const fake = new FakeIncus().running("alpha").script(/happier auth login/, { exitCode: 0, stdout: `${LINK}\n` })
    fake.instances.get("alpha")!.config["user.repo"] = "octocat/Hello-World"
    const job = await run("happierPair", happierPairSteps(client(fake), "alpha", RELAY, states(UNPAIRED, READY)))
    expect(stepStates(job)).toEqual([
      ["checkRelay", "done", undefined],
      ["pair", "done", undefined],
      ["verifyHappier", "done", undefined],
    ])
    expect(fake.stops).toEqual([])
  })

  it("reports an expired request", async () => {
    const fake = new FakeIncus().script(/happier auth login/, { exitCode: 1, stdout: `${LINK}\nAuthentication request expired\n` })
    const job = await run("happierPair", happierPairSteps(client(fake), "alpha", RELAY, states(UNPAIRED)))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "pairingExpired" } })
  })

  it.each([
    ["an inactive daemon", { ...READY, active: false }, "happierNotReady"],
    ["a daemon bound to no relay", { ...READY, daemonRelay: null }, "happierNotReady"],
    ["a profile moved to another relay", { ...READY, relay: "https://api.happier.dev", daemonRelay: "https://api.happier.dev" }, "wrongRelay"],
  ] as const)("fails after the readiness window with %s", async (_, state, code) => {
    const realNow = Date.now
    let offset = 0
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset)
    try {
      const fake = new FakeIncus().script(/happier auth login/, { exitCode: 0 })
      const sequence = [UNPAIRED, state]
      const readState = async () => {
        offset += HAPPIER_READY_TIMEOUT_MS
        return sequence.length > 1 ? sequence.shift()! : sequence[0]
      }
      const job = await run("happierPair", happierPairSteps(client(fake), "alpha", RELAY, readState))
      expect(job.steps[2]).toMatchObject({ state: "failed", error: { code } })
    } finally {
      clock.mockRestore()
    }
  })
})

describe("agent browser", () => {
  it.each([
    ["on", "browserOn", "startBrowser"],
    ["off", "browserOff", "stopBrowser"],
    ["reset", "browserReset", "resetBrowser"],
  ] as const)("runs worker browser %s in the job slice", async (action, kind, step) => {
    const fake = new FakeIncus().running("alpha")
    const job = await run(kind, browserSteps(client(fake), "alpha", action))
    expect(states(job)).toEqual({ [step]: "done" })
    const call = fake.calls.find((entry) => line(entry) === `timeout -k 10 900 worker browser ${action}`)!
    expect(call.slice).toBe(jobSlice(job.id))
  })

  it.each([
    [75, "", "updateLocked", undefined],
    [76, `worker: an agent is working: ${JSON.stringify(BUSY_REPORT)}\n`, "agentRunning", { agents: "claude", activity: "background" }],
    [74, `worker: agent tracking broken: ${JSON.stringify(BROKEN_REPORT)}\n`, "agentTrackingBroken", { message: "invalid marker /run/user/1001/agent-turns/x" }],
    [1, "worker: agent Chrome DevTools not answering on http://127.0.0.1:9222/json/version after 60 s\n", "workerFailed", { code: 1, message: "agent Chrome DevTools not answering on http://127.0.0.1:9222/json/version after 60 s" }],
  ] as const)("maps a refused reset, exit %i, to %s", async (exitCode, stderr, code, values) => {
    const fake = new FakeIncus().running("alpha").script(/worker browser reset$/, { exitCode, stderr })
    const job = await run("browserReset", browserSteps(client(fake), "alpha", "reset"))
    expect(job.steps[0]).toMatchObject({ state: "failed", error: values === undefined ? { code } : { code, values } })
  })
})

describe("Remote Control", () => {
  const CLAUDE_AI = { exitCode: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }) }
  const TRUST_PROBE = /^sudo -H -u dev .* jq -e --arg directory/
  const UNIT_WRITE = /remote-control --spawn worktree/
  const withRepo = () => {
    const fake = new FakeIncus().running("alpha").script(/claude auth status/, CLAUDE_AI)
    fake.instances.get("alpha")!.config["user.repo"] = "octocat/Hello-World"
    return fake
  }
  const start = (fake: FakeIncus, stableMs = 10) => run("remoteControlStart", remoteControlStartSteps(client(fake), "alpha", stableMs))
  const removals = (fake: FakeIncus) => fake.calls.filter((call) => line(call).includes("disable --now claude-remote-control.service")).length

  it("checks the trust written at creation, writes the unit, starts it and requires it to stay up, without rewriting ~/.claude.json nor waiting for idle agents", async () => {
    const fake = withRepo().script(/show --timestamp/, remoteControl("loaded", "active", "running", 0))
    const job = await start(fake)
    expect(states(job)).toEqual({ checkClaudeAi: "done", configureRemoteControl: "done", startRemoteControl: "done" })
    const trust = fake.calls.find((call) => TRUST_PROBE.test(line(call)))!
    expect(trust.argv.slice(-3)).toEqual(["/home/dev/src/Hello-World", ".remoteDialogSeen == true and .projects[$directory].hasTrustDialogAccepted == true", "/home/dev/.claude.json"])
    const unit = fake.calls.find((call) => UNIT_WRITE.test(line(call)))!
    expect(unit.argv.at(-1)).toBe("/home/dev/src/Hello-World")
    expect(unit.slice).toBe(jobSlice(job.id))
    expect(fake.calls.some((call) => /remoteDialogSeen = true|agent-status|pgrep/.test(line(call)))).toBe(false)
  })

  it.each([
    ["an API key", "api_key"],
    ["a setup-token", "oauth_token"],
    ["no login", "none"],
  ])("refuses %s, which Remote Control does not accept", async (_, method) => {
    const fake = withRepo().script(/claude auth status/, { exitCode: method === "none" ? 1 : 0, stdout: JSON.stringify({ loggedIn: method !== "none", authMethod: method }) })
    const job = await start(fake)
    expect(job.steps[0]).toMatchObject({ state: "failed", error: { code: "remoteControlNeedsClaudeAi", values: { method } } })
    expect(states(job)).toMatchObject({ configureRemoteControl: "skipped", startRemoteControl: "skipped" })
  })

  it("refuses a project without its clone", async () => {
    const unCloned = withRepo().script(/^test -d/, { exitCode: 1 })
    expect((await start(unCloned)).steps[1]).toMatchObject({ error: { code: "repositoryMissing", values: { path: "/home/dev/src/Hello-World" } } })
  })

  it("refuses a project whose repository is not trusted in ~/.claude.json, and reports an unreadable file", async () => {
    const untrusted = withRepo().script(TRUST_PROBE, { exitCode: 1 })
    const job = await start(untrusted)
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "repositoryNotTrusted", values: { path: "/home/dev/src/Hello-World" } } })
    expect(untrusted.calls.some((call) => UNIT_WRITE.test(line(call)))).toBe(false)
    expect((await start(withRepo().script(TRUST_PROBE, { exitCode: 2 }))).steps[1]).toMatchObject({ error: { code: "probeFailed", values: { code: 2 } } })
  })

  it("reports a unit that restarts, with its last messages", async () => {
    const fake = withRepo().script(/show --timestamp/, remoteControl("loaded", "active", "running", 1), remoteControl("loaded", "activating", "auto-restart", 2, "You must be logged in to use Remote Control."))
    const job = await start(fake)
    expect(job.steps[2]).toMatchObject({ state: "failed", error: { code: "remoteControlFailing", values: { log: "You must be logged in to use Remote Control." } } })
  })

  it("refuses a unit that runs without ever registering, such as one stuck at a prompt", async () => {
    const fake = withRepo().script(/show --timestamp/, remoteControl("loaded", "active", "running", 0, "Enable Remote Control? (y/n)", false))
    const job = await start(fake)
    expect(job.steps[2]).toMatchObject({ state: "failed", error: { code: "remoteControlFailing", values: { log: "Enable Remote Control? (y/n)" } } })
  })

  it("stops an installed unit, failed ones included, before writing it again", async () => {
    const fake = withRepo().script(/show --timestamp/, remoteControl("loaded", "failed", "failed", 3), remoteControl("loaded", "active", "running", 0))
    await start(fake)
    const removal = fake.calls.findIndex((call) => line(call).includes("disable --now claude-remote-control.service"))
    expect(removal).toBeGreaterThan(-1)
    expect(removal).toBeLessThan(fake.calls.findIndex((call) => UNIT_WRITE.test(line(call))))
  })

  it("removes the unit when writing it fails", async () => {
    const fake = withRepo().script(UNIT_WRITE, { exitCode: 1 })
    const job = await start(fake)
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "commandFailed" } })
    expect(states(job).startRemoteControl).toBe("skipped")
    expect(removals(fake)).toBe(1)
  })

  it("removes the unit it started when the activation fails or is cancelled during the readiness wait", async () => {
    const failing = withRepo().script(/show --timestamp/, REMOTE_CONTROL_ABSENT, remoteControl("loaded", "active", "running", 0), remoteControl("loaded", "activating", "auto-restart", 1))
    await start(failing)
    expect(removals(failing)).toBe(1)
    const waiting = withRepo().script(/show --timestamp/, REMOTE_CONTROL_ABSENT, remoteControl("loaded", "active", "running", 0))
    const registry = new JobRegistry()
    const started = registry.start("remoteControlStart", "alpha", remoteControlStartSteps(client(waiting), "alpha", 60_000))!
    while (!waiting.calls.some((call) => line(call).includes("restart claude-remote-control.service"))) await tick()
    await tick()
    registry.cancel(started.id)
    const job = await settle(registry, started)
    expect(job.state).toBe("cancelled")
    expect(removals(waiting)).toBe(1)
  })

  it("reports a unit it could not remove after a failed activation", async () => {
    const fake = withRepo().script(UNIT_WRITE, { exitCode: 1 }).script(/disable --now/, { exitCode: 1, stderr: "Failed to connect to bus\n" })
    const job = await start(fake)
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "remoteControlNotRemoved", values: { message: "Failed to connect to bus" } } })
  })

  it("stops and removes an installed unit, and has nothing to do otherwise", async () => {
    const installed = new FakeIncus().running("alpha").script(/show --timestamp/, remoteControl("loaded", "active", "running", 0))
    expect(states(await run("remoteControlStop", remoteControlStopSteps(client(installed), "alpha")))).toEqual({ stopRemoteControl: "done" })
    expect(installed.calls.some((call) => line(call).includes("disable --now claude-remote-control.service"))).toBe(true)
    expect(states(await run("remoteControlStop", remoteControlStopSteps(client(new FakeIncus().running("alpha")), "alpha")))).toEqual({ stopRemoteControl: "skipped" })
  })
})

describe("JobRegistry", () => {
  it("allows one running job per project", async () => {
    const registry = new JobRegistry()
    const first = registry.start("updateAgents", "alpha", [{ id: "checkIdle", run: (context) => new Promise((resolve) => context.signal.addEventListener("abort", () => resolve())) }])!
    expect(registry.start("updateAgents", "alpha", [])).toBeNull()
    expect(registry.start("updateAgents", "beta", [])).not.toBeNull()
    registry.cancel(first.id)
    await settle(registry, first)
    expect(registry.isBusy("alpha")).toBe(false)
  })

  it("hands out snapshots that later progress does not mutate", async () => {
    const registry = new JobRegistry()
    const started = registry.start("updateAgents", "alpha", [{ id: "checkIdle", run: async () => undefined }])!
    await settle(registry, started)
    expect(started.state).toBe("running")
    expect(registry.forProject("alpha")[0].state).toBe("done")
  })

  it.each(["delete"] as const)("refuses to cancel a %s job", (kind) => {
    const registry = new JobRegistry()
    const job = registry.start(kind, "alpha", [{ id: "readTailscaleNode", run: () => new Promise(() => undefined) }])!
    expect(registry.cancel(job.id)).toBe(false)
    expect(registry.get(job.id)!.cancelRequested).toBe(false)
  })

  it("rejects input when nothing waits for it", () => {
    expect(new JobRegistry().provideInput("00000000-0000-4000-8000-000000000000", "x")).toBe(false)
  })
})
