import { randomUUID } from "node:crypto"
import { UNCANCELLABLE_JOBS } from "@/lib/jobs/kinds"

export type JobKind = "provision" | "delete" | "happierPair" | "claudeLogin" | "codexLogin" | "githubLogin" | "vercelLogin" | "supabaseLogin" | "m365Login" | "gwsLogin" | "twgLogin" | "updateAgents" | "fullUpdate" | "remoteControlStart" | "remoteControlStop" | "browserOn" | "browserOff" | "browserReset"

export type StepId = "create" | "mark" | "stopJobs" | "start" | "waitTailscaled" | "tailscale" | "hostKey" | "github" | "clone" | "recordRepoPath" | "trustRepository" | "logoutClaude" | "logoutCodex" | "logoutHappier" | "logoutGithub" | "logoutVercel" | "logoutSupabase" | "logoutTwg" | "readTailscaleNode" | "deleteTailscaleDevice" | "delete" | "purgeTelemetry" | "recordDeletion" | "checkIdle" | "updateAgents" | "fullUpdate" | "login" | "verify" | "checkRelay" | "pair" | "verifyHappier" | "checkClaudeAi" | "configureRemoteControl" | "startRemoteControl" | "stopRemoteControl" | "startBrowser" | "stopBrowser" | "resetBrowser" | "configureClient"

export type StepState = "pending" | "running" | "done" | "failed" | "skipped"

export type JobErrorCode = "notFresh" | "authKeyNotFresh" | "tailscaleKeyNotDeleted" | "invalidHostKey" | "tailscaleNameMissing" | "updateLocked" | "pairingExpired" | "wrongRelay" | "happierNotReady" | "processesNotStopped" | "sliceNotStopped" | "eventFailed" | "purgeFailed" | "remoteControlNeedsClaudeAi" | "repositoryMissing" | "remoteControlFailing" | "remoteControlShimsMissing" | "repositoryNotTrusted" | "claudeRunning" | "claudeConfigInvalid" | "claudeConfigChanged" | "remoteControlNotRemoved" | "tailscaleNodeUnknown" | "tailscaleNodeChanged" | "tailscaleNameDrift" | "tailscaleDeviceNotDeleted" | "commandFailed" | "agentRunning" | "agentTrackingBroken" | "workerMissing" | "workerFailed" | "releasesUnresolved" | "probeFailed" | "instanceMissing" | "inputTimeout" | "notLoggedIn" | "cancelled" | "unexpected" | "redirectInvalid" | "redirectTimeout" | "cliStatusFailed"

export type JobError = { code: JobErrorCode; values?: Record<string, string | number>; cleanup?: JobError }

export type JobInfoKey = "url" | "code" | "repo" | "knownHosts" | "tailscaleName" | "pairLink" | "deletedAt" | "notices"

export type JobState = "running" | "done" | "failed" | "cancelled"

export const SECRET_INFO_KEYS: ReadonlySet<JobInfoKey> = new Set(["url", "code", "pairLink"])

export const CLI_LOGIN_KINDS: ReadonlySet<JobKind> = new Set(["githubLogin", "vercelLogin", "supabaseLogin", "m365Login", "gwsLogin", "twgLogin"])


export const PREEMPTED_BY_DELETE: ReadonlySet<JobKind> = new Set(["updateAgents", "fullUpdate", "claudeLogin", "codexLogin", "githubLogin", "vercelLogin", "supabaseLogin", "m365Login", "gwsLogin", "twgLogin", "happierPair", "remoteControlStart", "remoteControlStop", "browserOn", "browserOff", "browserReset"])

export type JobSnapshot = {
  id: string
  kind: JobKind
  project: string
  state: JobState
  createdAt: number
  finishedAt?: number
  steps: { id: StepId; state: StepState; error?: JobError }[]
  info: Partial<Record<JobInfoKey, string>>
  awaitingInput: boolean
  cancelRequested: boolean
  output: string
  historyError?: string
}

export class StepError extends Error {
  constructor(
    readonly code: JobErrorCode,
    readonly values?: Record<string, string | number>,
    readonly cleanup?: StepError
  ) {
    super(code)
    this.name = "StepError"
  }
}

function jobError(error: unknown, redact: (text: string) => string): JobError {
  const failure: JobError = error instanceof StepError ? { code: error.code, values: error.values } : { code: "unexpected", values: { message: error instanceof Error ? error.message : String(error) } }
  const values = failure.values && Object.fromEntries(Object.entries(failure.values).map(([key, value]) => [key, typeof value === "string" ? redact(value) : value]))
  return { code: failure.code, ...(values ? { values } : {}), ...(error instanceof StepError && error.cleanup ? { cleanup: jobError(error.cleanup, redact) } : {}) }
}

export type StepContext = {
  jobId: string
  signal: AbortSignal
  secret(value: string): string
  log(text: string): void
  setInfo(key: JobInfoKey, value: string): void
  snapshotInfo(key: JobInfoKey): string | undefined
  waitForInput(timeoutMs: number, signal: AbortSignal): Promise<string>
}

export type StepDefinition = {
  id: StepId
  needs?: StepId[]
  run(context: StepContext): Promise<void | "skipped">
}

export const OUTPUT_LIMIT = 256 * 1024

export const REDACTED = "[redacted]"
const RETENTION_MS = 60 * 60 * 1000

class Job {
  readonly snapshot: JobSnapshot
  readonly finished: Promise<void>
  private markFinished: () => void = () => undefined
  private pendingInput?: (value: string) => void
  private readonly cancellation = new AbortController()
  private readonly secrets = new Set<string>()
  private secretPattern: RegExp | null = null

  private addSecret(value: string) {
    if (value === "" || this.secrets.has(value)) return
    this.secrets.add(value)
    this.secretPattern = new RegExp([...this.secrets].sort((a, b) => b.length - a.length).map((secret) => RegExp.escape(secret)).join("|"), "g")
  }

  private redact(text: string): string {
    const pattern = this.secretPattern
    return pattern ? text.split(REDACTED).map((part) => part.replace(pattern, REDACTED)).join(REDACTED) : text
  }

  constructor(
    kind: JobKind,
    project: string,
    steps: StepDefinition[],
    private readonly onFinished?: (snapshot: JobSnapshot) => Promise<void>
  ) {
    this.finished = new Promise((resolve) => (this.markFinished = resolve))
    this.snapshot = {
      id: randomUUID(),
      kind,
      project,
      state: "running",
      createdAt: Date.now(),
      steps: steps.map((step) => ({ id: step.id, state: "pending" })),
      info: {},
      awaitingInput: false,
      cancelRequested: false,
      output: "",
    }
  }

  private context(): StepContext {
    const secret = (value: string) => {
      this.addSecret(value)
      this.snapshot.output = this.redact(this.snapshot.output)
      return value
    }
    return {
      jobId: this.snapshot.id,
      signal: this.cancellation.signal,
      secret,
      log: (text) => {
        const output = this.redact(this.snapshot.output + text)
        this.snapshot.output = output.length > OUTPUT_LIMIT ? output.slice(-OUTPUT_LIMIT).replace(/^\S*/, "") : output
      },
      setInfo: (key, value) => {
        if (SECRET_INFO_KEYS.has(key)) secret(value)
        this.snapshot.info[key] = SECRET_INFO_KEYS.has(key) ? value : this.redact(value)
      },
      snapshotInfo: (key) => this.snapshot.info[key],
      waitForInput: (timeoutMs, signal) =>
        new Promise<string>((resolve, reject) => {
          const settle = () => {
            clearTimeout(timer)
            signal.removeEventListener("abort", onAbort)
            this.pendingInput = undefined
            this.snapshot.awaitingInput = false
          }
          const onAbort = () => {
            settle()
            reject(signal.reason)
          }
          const timer = setTimeout(() => {
            settle()
            reject(new StepError("inputTimeout"))
          }, timeoutMs)
          signal.addEventListener("abort", onAbort)
          this.pendingInput = (value) => {
            settle()
            this.addSecret(value)
            resolve(value)
          }
          this.snapshot.awaitingInput = true
        }),
    }
  }

  provideInput(value: string): boolean {
    if (!this.pendingInput) return false
    this.pendingInput(value)
    return true
  }

  cancel(): boolean {
    if (this.snapshot.state !== "running" || UNCANCELLABLE_JOBS.has(this.snapshot.kind)) return false
    this.snapshot.cancelRequested = true
    this.cancellation.abort(new StepError("cancelled"))
    return true
  }

  async run(steps: StepDefinition[]) {
    const context = this.context()
    for (const [index, step] of steps.entries()) {
      const record = this.snapshot.steps[index]
      if (this.cancellation.signal.aborted) {
        const reported = this.snapshot.steps.some((candidate) => candidate.error?.code === "cancelled")
        record.state = reported ? "skipped" : "failed"
        if (!reported) record.error = { code: "cancelled" }
        continue
      }
      if ((step.needs ?? []).some((need) => this.snapshot.steps.find((candidate) => candidate.id === need)?.state !== "done")) {
        record.state = "skipped"
        continue
      }
      record.state = "running"
      try {
        record.state = (await step.run(context)) === "skipped" ? "skipped" : "done"
      } catch (error) {
        record.state = "failed"
        record.error = jobError(error, (text) => this.redact(text))
      }
    }
    const finished: JobSnapshot = { ...structuredClone(this.snapshot), state: this.cancellation.signal.aborted ? "cancelled" : this.snapshot.steps.some((step) => step.state === "failed") ? "failed" : "done", finishedAt: Date.now() }
    try {
      await this.onFinished?.(finished)
    } catch (error) {
      finished.state = "failed"
      finished.historyError = error instanceof Error ? error.message : String(error)
    }
    Object.assign(this.snapshot, { state: finished.state, finishedAt: finished.finishedAt, historyError: finished.historyError })
    this.markFinished()
  }
}

export class JobRegistry {
  private readonly jobs = new Map<string, Job>()

  constructor(private readonly onFinished?: (snapshot: JobSnapshot) => Promise<void>) {}

  private prune(now: number) {
    for (const [id, job] of this.jobs) {
      if (job.snapshot.finishedAt && job.snapshot.historyError === undefined && now - job.snapshot.finishedAt > RETENTION_MS) this.jobs.delete(id)
    }
  }

  private running(project: string): Job[] {
    return [...this.jobs.values()].filter((job) => job.snapshot.project === project && job.snapshot.state === "running")
  }

  isBusy(project: string): boolean {
    return this.running(project).length > 0
  }

  start(kind: JobKind, project: string, steps: StepDefinition[], options: { alongside?: ReadonlySet<JobKind> } = {}): JobSnapshot | null {
    this.prune(Date.now())
    if (this.running(project).some((job) => !options.alongside?.has(job.snapshot.kind))) return null
    const job = new Job(kind, project, steps, this.onFinished)
    this.jobs.set(job.snapshot.id, job)
    void job.run(steps)
    return structuredClone(job.snapshot)
  }

  projects(): string[] {
    return [...new Set([...this.jobs.values()].map((job) => job.snapshot.project))]
  }

  get(id: string): JobSnapshot | undefined {
    const job = this.jobs.get(id)
    return job && structuredClone(job.snapshot)
  }

  forProject(project: string): JobSnapshot[] {
    this.prune(Date.now())
    return [...this.jobs.values()]
      .filter((job) => job.snapshot.project === project)
      .map((job) => structuredClone(job.snapshot))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  provideInput(id: string, value: string): boolean {
    return this.jobs.get(id)?.provideInput(value) ?? false
  }

  cancel(id: string): boolean {
    return this.jobs.get(id)?.cancel() ?? false
  }

  async stopJobs(project: string, kinds: ReadonlySet<JobKind>): Promise<number> {
    const targets = this.running(project).filter((job) => kinds.has(job.snapshot.kind))
    targets.forEach((job) => job.cancel())
    await Promise.all(targets.map((job) => job.finished))
    return targets.length
  }
}
