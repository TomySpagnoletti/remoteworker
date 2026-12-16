import { setTimeout as sleep } from "node:timers/promises"
import { IncusError, type ExecCommand, type ExecHandle, type ExecOptions, type ExecResult, type IncusClient, type RunOptions } from "@/lib/incus/client"
import type { DeletionEvent } from "@/lib/telemetry"
import { StepError, type StepContext, type StepDefinition, type StepId } from "@/lib/jobs/registry"
import { expectedTailscaleName, happierReady, type HappierState } from "@/lib/worker/projects"
import {
  ACCOUNT_LOGOUTS,
  type AccountLogout,
  CLI_STATUS,
  type Cli,
  DEV_HOME,
  deliverLoopbackRedirect,
  GWS_CLIENT_FILE,
  gwsLogin,
  m365Login,
  supabaseLogin,
  vercelLogin,
  twgLogin,
  agentActivity,
  claudeLogin,
  claudeStatus,
  codexLogin,
  codexStatus,
  happierPair,
  inJobSlice,
  jobSlice,
  stopJobSlice,
  createSourceDir,
  fullUpdate,
  ghAuthLogin,
  ghAuthStatus,
  ghClone,
  ghSetupGit,
  hostKey,
  LOGIN_TIMEOUT_SECONDS,
  PROBE_DEADLINE_MS,
  PROJECT_PROFILES,
  REPO_CONFIG_KEY,
  WORKER_STATE_KEY,
  CLAUDE_CONFIG_CHANGED_EXIT,
  CLAUDE_CONFIG_INVALID_EXIT,
  CLAUDE_RUNNING_EXIT,
  repositoryTrusted,
  trustRepository,
  writeRemoteControlUnit,
  remoteControlState,
  REMOTE_CONTROL_DROP_IN,
  repoDirectory,
  repoPresent,
  startRemoteControl,
  stopRemoteControl,
  TAILSCALE_HOSTNAME_KEY,
  TAILSCALE_NODE_KEY,
  TAILSCALE_STATE_FILE,
  tailscaleHostnameOf,
  tailscaleStatus,
  tailscaleUp,
  recordRepoPath,
  repoOf,
  type BrowserAction,
  WORKER_ERROR,
  WORKER_NOTICE,
  workerBrowser,
  workerExitCodes,
  updateAgents,
  waitBooted,
  waitTailscaled,
} from "@/lib/worker/commands"
import type { ReleasesResolver } from "@/lib/worker/releases"
import { AuthKeyNotDeleted, type AuthKey } from "@/lib/tailscale"
import { agentRefusal, type AgentActivity, parseAgentActivity, parseWorkerExitCodes, type WorkerExitCodes, parseClaudeAuthMethod, parseRemoteControlState, type RemoteControlState } from "@/lib/worker/parse"
import { gwsConsent, happierLink, happierLinkSecrets, happierLinkServer, loginUrl, loopbackRedirect, m365DeviceLogin, parseCliStatus, parseDeviceCode, parseHostKey, parseTailscaleNode, parseTailscaleStatus, stripAnsi, tailscaleProfileSaved, twgDeviceLogin, vercelDeviceLogin, withoutQrCode } from "@/lib/worker/parse"

export type AuthKeys = { create: () => Promise<AuthKey>; remove: (id: string) => Promise<void> }

export type ProvisionSecrets = { githubToken: string; authKeys: AuthKeys }

export type ProvisionConfig = { image: string; tailnetDomain: string; hostname?: string; secrets?: ProvisionSecrets }

export const LOGIN_PARSE_LIMIT = 64 * 1024
const SLICE_STOP_DEADLINE_MS = 90_000
const BOOTED_STATES = new Set(["running", "degraded"])
const SETTLED_TAILSCALE_STATES = new Set(["Running", "NeedsLogin", "NeedsMachineAuth", "Stopped"])
const TAILSCALE_SETTLE_MS = 30_000
export const HAPPIER_READY_TIMEOUT_MS = 30_000
const HAPPIER_READY_INTERVAL_MS = 2000

function jobExec(client: IncusClient, name: string, context: StepContext, command: ExecCommand, options: Omit<ExecOptions, "signal"> = {}): Promise<ExecHandle> {
  return client.exec(name, inJobSlice(jobSlice(context.jobId), command), { ...options, signal: context.signal })
}

function jobRun(client: IncusClient, name: string, context: StepContext, command: ExecCommand, options: Omit<RunOptions, "signal"> = {}): Promise<ExecResult> {
  return client.run(name, inJobSlice(jobSlice(context.jobId), command), { ...options, signal: context.signal })
}

async function stopJobProcesses(client: IncusClient, name: string, jobId: string): Promise<StepError | null> {
  let exitCode: number
  try {
    if ((await client.getInstance(name))?.status !== "Running") return null
    exitCode = (await client.run(name, stopJobSlice(jobSlice(jobId)), { deadline: { ms: SLICE_STOP_DEADLINE_MS, label: "stop of the job processes" } })).exitCode
  } catch (error) {
    if (error instanceof IncusError && error.status === 404) return null
    return new StepError("processesNotStopped", { message: error instanceof Error ? error.message : String(error) })
  }
  return exitCode === 0 ? null : new StepError("sliceNotStopped", { code: exitCode })
}

function asStepError(error: unknown): StepError {
  return error instanceof StepError ? error : new StepError("unexpected", { message: error instanceof Error ? error.message : String(error) })
}

function withCleanup(error: unknown, cleanup: StepError): StepError {
  const failure = asStepError(error)
  return new StepError(failure.code, failure.values, failure.cleanup ? withCleanup(failure.cleanup, cleanup) : cleanup)
}

function contained(client: IncusClient, name: string, steps: StepDefinition[]): StepDefinition[] {
  return steps.map((step) => ({
    ...step,
    run: async (context) => {
      try {
        return await step.run(context)
      } catch (error) {
        const cleanup = await stopJobProcesses(client, name, context.jobId)
        throw cleanup ? withCleanup(error, cleanup) : error
      }
    },
  }))
}

function probe(client: IncusClient, name: string, context: StepContext, command: ExecCommand, label: string): Promise<ExecResult> {
  return jobRun(client, name, context, command, { deadline: { ms: PROBE_DEADLINE_MS, label } })
}

const FAILURE_DETAIL_LIMIT = 500

export function commandFailure(result: ExecResult): StepError {
  const stderr = stripAnsi(result.stderr).trim()
  const detail = stderr.length > FAILURE_DETAIL_LIMIT ? `…${stderr.slice(-FAILURE_DETAIL_LIMIT).replace(/^\S*/, "")}` : stderr
  return new StepError("commandFailed", detail === "" ? { code: result.exitCode } : { code: result.exitCode, detail })
}

async function mustSucceed(client: IncusClient, name: string, context: StepContext, command: ExecCommand, input?: string): Promise<ExecResult> {
  const result = await jobRun(client, name, context, command, { input, onOutput: (chunk) => context.log(stripAnsi(chunk)) })
  if (result.exitCode !== 0) throw commandFailure(result)
  return result
}

async function requireInstance(client: IncusClient, name: string) {
  const instance = await client.getInstance(name)
  if (!instance) throw new StepError("instanceMissing")
  return instance
}

export function provisionSteps(client: IncusClient, name: string, repo: string, config: ProvisionConfig): StepDefinition[] {
  return contained(client, name, provisionStepList(client, name, repo, config))
}

function provisionStepList(client: IncusClient, name: string, repo: string, config: ProvisionConfig): StepDefinition[] {
  let fresh = false
  const freshSecrets = (refusal: StepError): ProvisionSecrets => {
    if (!fresh || !config.secrets) throw refusal
    return config.secrets
  }
  return [
    {
      id: "create",
      run: async (context) => {
        if (config.secrets) context.secret(config.secrets.githubToken)
        if (await client.getInstance(name)) return
        if (!config.hostname) throw new StepError("instanceMissing")
        await client.createFromImage(name, config.image, PROJECT_PROFILES, { [REPO_CONFIG_KEY]: repo, [TAILSCALE_HOSTNAME_KEY]: config.hostname }, { signal: context.signal })
        fresh = true
      },
    },
    {
      id: "start",
      needs: ["create"],
      run: async (context) => {
        if ((await requireInstance(client, name)).status !== "Running") await client.changeState(name, "start", false, { signal: context.signal })
      },
    },
    {
      id: "waitTailscaled",
      needs: ["start"],
      run: async (context) => {
        // unscoped: a transient scope needs the booted service manager of the container
        const booted = await client.run(name, waitBooted, { signal: context.signal })
        if (!BOOTED_STATES.has(booted.stdout.trim())) throw commandFailure(booted)
        await mustSucceed(client, name, context, waitTailscaled)
      },
    },
    {
      id: "tailscale",
      needs: ["waitTailscaled"],
      run: async (context) => {
        const instance = await requireInstance(client, name)
        let notDeleted: StepError | null = null
        if ((await settledTailscale(client, name, context)).backendState !== "Running") {
          const { authKeys } = freshSecrets(new StepError("authKeyNotFresh"))
          notDeleted = await withAuthKey(authKeys, context, (key) => mustSucceed(client, name, context, tailscaleUp(tailscaleHostnameOf(instance)), `${key}\n`))
        }
        try {
          const stdout = await tailscaleStatusOutput(client, name, context)
          const { backendState, dnsName } = parseTailscaleStatus(stdout)
          const node = parseTailscaleNode(stdout)
          if (node === null) throw new StepError("unexpected", { message: `tailscale up left the container ${backendState}` })
          const recorded = instance.config[TAILSCALE_NODE_KEY]
          if (recorded === undefined) await client.setConfig(name, { [TAILSCALE_NODE_KEY]: node })
          else if (recorded !== node) throw new StepError("tailscaleNodeChanged", { recorded, node })
          if (!dnsName) throw new StepError("tailscaleNameMissing")
          const expected = expectedTailscaleName(instance, config.tailnetDomain)
          if (dnsName !== expected) throw new StepError("tailscaleNameDrift", { name: dnsName, expected })
        } catch (error) {
          throw notDeleted ? withCleanup(error, notDeleted) : error
        }
        if (notDeleted) throw notDeleted
      },
    },
    {
      id: "hostKey",
      needs: ["tailscale"],
      run: async (context) => {
        const dnsName = expectedTailscaleName(await requireInstance(client, name), config.tailnetDomain)
        context.setInfo("tailscaleName", dnsName)
        const result = await probe(client, name, context, hostKey, "SSH host key read")
        const key = result.exitCode === 0 ? parseHostKey(result.stdout) : undefined
        if (!key) throw new StepError("invalidHostKey")
        context.setInfo("knownHosts", `${dnsName.split(".")[0]},${dnsName} ${key}`)
      },
    },
    {
      id: "github",
      needs: ["start"],
      run: async (context) => {
        if ((await probe(client, name, context, ghAuthStatus, "GitHub login check")).exitCode !== 0) await mustSucceed(client, name, context, ghAuthLogin, `${freshSecrets(new StepError("notFresh", { name: "GITHUB_TOKEN" })).githubToken}\n`)
        await mustSucceed(client, name, context, ghSetupGit)
      },
    },
    {
      id: "clone",
      needs: ["github"],
      run: async (context) => {
        if ((await probe(client, name, context, repoPresent(repo), "repository check")).exitCode === 0) return
        await mustSucceed(client, name, context, createSourceDir)
        await mustSucceed(client, name, context, ghClone(repo))
      },
    },
    {
      id: "recordRepoPath",
      needs: ["clone"],
      run: async (context) => void (await mustSucceed(client, name, context, recordRepoPath(repo))),
    },
    { ...browserStep(client, name, "on"), needs: ["tailscale"] },
    {
      id: "trustRepository",
      needs: ["clone"],
      run: async (context) => {
        const result = await jobRun(client, name, context, trustRepository(repoDirectory(repo)), { onOutput: (chunk) => context.log(stripAnsi(chunk)) })
        if (result.exitCode === CLAUDE_RUNNING_EXIT) throw new StepError("claudeRunning")
        if (result.exitCode === CLAUDE_CONFIG_INVALID_EXIT) throw new StepError("claudeConfigInvalid")
        if (result.exitCode === CLAUDE_CONFIG_CHANGED_EXIT) throw new StepError("claudeConfigChanged")
        if (result.exitCode !== 0) throw commandFailure(result)
      },
    },
  ]
}

async function withAuthKey(authKeys: AuthKeys, context: StepContext, join: (key: string) => Promise<unknown>): Promise<StepError | null> {
  let created: AuthKey
  try {
    created = await authKeys.create()
  } catch (error) {
    throw error instanceof AuthKeyNotDeleted ? new StepError("tailscaleKeyNotDeleted", { key: error.id, message: error.message }) : error
  }
  const { id, key } = created
  context.secret(key)
  let joinFailure: { error: unknown } | null = null
  try {
    await join(key)
  } catch (error) {
    joinFailure = { error }
  }
  let notDeleted: StepError | null = null
  try {
    await authKeys.remove(id)
  } catch (error) {
    notDeleted = new StepError("tailscaleKeyNotDeleted", { key: id, message: error instanceof Error ? error.message : String(error) })
  }
  if (joinFailure === null) return notDeleted
  throw notDeleted ? withCleanup(joinFailure.error, notDeleted) : joinFailure.error
}

async function tailscaleStatusOutput(client: IncusClient, name: string, context: StepContext): Promise<string> {
  const result = await probe(client, name, context, tailscaleStatus, "tailscale status")
  if (result.exitCode !== 0) throw commandFailure(result)
  return result.stdout
}

async function tailscaleSelf(client: IncusClient, name: string, context: StepContext) {
  return parseTailscaleStatus(await tailscaleStatusOutput(client, name, context))
}

async function settledTailscale(client: IncusClient, name: string, context: StepContext) {
  const deadline = Date.now() + TAILSCALE_SETTLE_MS
  for (;;) {
    const status = await tailscaleSelf(client, name, context)
    if (SETTLED_TAILSCALE_STATES.has(status.backendState)) return status
    if (Date.now() >= deadline) throw new StepError("unexpected", { message: `tailscale stays ${status.backendState}` })
    await sleep(1000, undefined, { signal: context.signal })
  }
}

function accountLogoutStep(client: IncusClient, name: string, id: StepId, account: AccountLogout): StepDefinition {
  return {
    id,
    needs: ["mark"],
    run: async (context) => {
      if ((await requireInstance(client, name)).status !== "Running") return "skipped"
      const loggedIn = await probe(client, name, context, account.loggedIn, "logout check")
      if (loggedIn.exitCode === 1) return "skipped"
      if (loggedIn.exitCode !== 0) throw commandFailure(loggedIn)
      await mustSucceed(client, name, context, account.logout)
    },
  }
}

async function joinedOnce(client: IncusClient, name: string): Promise<boolean> {
  const state = await client.readFile(name, TAILSCALE_STATE_FILE)
  return state !== null && tailscaleProfileSaved(state)
}

export type DeletionHooks = { stopRunningJobs: () => Promise<number>; purgeTelemetry: (project: string) => Promise<void>; recordDeletion: (event: DeletionEvent) => Promise<void>; deleteTailscaleNode: (nodeId: string) => Promise<void> }

export function deleteSteps(client: IncusClient, name: string, { stopRunningJobs, purgeTelemetry, recordDeletion, deleteTailscaleNode }: DeletionHooks): StepDefinition[] {
  let repo = ""
  let tailscaleNode: string | null = null
  return contained(client, name, [
    {
      id: "readTailscaleNode",
      run: async (context) => {
        const instance = await requireInstance(client, name)
        const recorded = instance.config[TAILSCALE_NODE_KEY]
        const running = instance.status === "Running"
        const live = running ? parseTailscaleNode(await tailscaleStatusOutput(client, name, context)) : null
        if (recorded === undefined) {
          if (running ? live === null : !(await joinedOnce(client, name))) return
          throw new StepError("tailscaleNodeUnknown")
        }
        if (live !== null && live !== recorded) throw new StepError("tailscaleNodeChanged", { recorded, node: live })
        if ((await client.listInstances()).some((other) => other.name !== name && other.config[TAILSCALE_NODE_KEY] === recorded)) return
        tailscaleNode = recorded
      },
    },
    {
      id: "mark",
      needs: ["readTailscaleNode"],
      run: async (context) => {
        repo = repoOf(await requireInstance(client, name))
        context.setInfo("repo", repo)
        await client.setConfig(name, { [WORKER_STATE_KEY]: "deleting" })
      },
    },
    {
      id: "stopJobs",
      needs: ["mark"],
      run: async () => ((await stopRunningJobs()) === 0 ? "skipped" : undefined),
    },
    { ...stopRemoteControlStep(client, name), needs: ["mark"] },
    ...(Object.entries(ACCOUNT_LOGOUTS) as [StepId, AccountLogout][]).map(([id, account]) => accountLogoutStep(client, name, id, account)),
    {
      id: "delete",
      needs: ["mark"],
      run: async (context) => {
        if ((await requireInstance(client, name)).status !== "Stopped") await client.changeState(name, "stop", true)
        try {
          await client.deleteInstance(name)
        } catch (error) {
          if ((await client.getInstance(name)) !== null) throw error
        }
        context.setInfo("deletedAt", new Date().toISOString())
      },
    },
    {
      id: "deleteTailscaleDevice",
      needs: ["delete", "readTailscaleNode"],
      run: async () => {
        if (tailscaleNode === null) return "skipped"
        try {
          await deleteTailscaleNode(tailscaleNode)
        } catch (error) {
          throw new StepError("tailscaleDeviceNotDeleted", { node: tailscaleNode, message: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      id: "purgeTelemetry",
      needs: ["delete"],
      run: async () => {
        try {
          await purgeTelemetry(name)
        } catch (error) {
          throw new StepError("purgeFailed", { message: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      id: "recordDeletion",
      needs: ["delete"],
      run: async (context) => {
        const deletedAt = context.snapshotInfo("deletedAt")
        if (deletedAt === undefined) throw new StepError("unexpected", { message: "deletion date missing" })
        try {
          await recordDeletion({ project: name, repo, deletedAt: new Date(deletedAt) })
        } catch (error) {
          throw new StepError("eventFailed", { message: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ])
}

async function readRemoteControl(client: IncusClient, name: string, context: StepContext): Promise<RemoteControlState> {
  const result = await probe(client, name, context, remoteControlState, "Remote Control state")
  if (result.exitCode !== 0) throw commandFailure(result)
  return parseRemoteControlState(result.stdout)
}

function stopRemoteControlStep(client: IncusClient, name: string): StepDefinition {
  return {
    id: "stopRemoteControl",
    run: async (context) => {
      if ((await requireInstance(client, name)).status !== "Running") return "skipped"
      if (!(await readRemoteControl(client, name, context)).installed) return "skipped"
      await mustSucceed(client, name, context, stopRemoteControl)
    },
  }
}

async function rollingBack(client: IncusClient, name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (error) {
    const { exitCode, stderr } = await client.run(name, stopRemoteControl, { deadline: { ms: SLICE_STOP_DEADLINE_MS, label: "stop of Remote Control" } })
    if (exitCode !== 0) throw new StepError("remoteControlNotRemoved", { message: stderr.trim() })
    throw error
  }
}

const BROWSER_STEPS = { on: "startBrowser", off: "stopBrowser", reset: "resetBrowser" } as const satisfies Record<BrowserAction, StepId>

function browserStep(client: IncusClient, name: string, action: BrowserAction): StepDefinition {
  return { id: BROWSER_STEPS[action], run: (context) => runWorker(client, name, context, workerBrowser(action)) }
}

export function browserSteps(client: IncusClient, name: string, action: BrowserAction): StepDefinition[] {
  return contained(client, name, [browserStep(client, name, action)])
}

export function remoteControlStopSteps(client: IncusClient, name: string): StepDefinition[] {
  return contained(client, name, [stopRemoteControlStep(client, name)])
}

export function remoteControlStartSteps(client: IncusClient, name: string, stableMs: number): StepDefinition[] {
  return contained(client, name, [
    {
      id: "checkClaudeAi",
      run: async (context) => {
        const method = parseClaudeAuthMethod((await probe(client, name, context, claudeStatus, "Claude Code login check")).stdout)
        if (method !== "claude.ai") throw new StepError("remoteControlNeedsClaudeAi", { method })
      },
    },
    {
      id: "configureRemoteControl",
      needs: ["checkClaudeAi"],
      run: async (context) => {
        const repo = repoOf(await requireInstance(client, name))
        if ((await probe(client, name, context, repoPresent(repo), "repository check")).exitCode !== 0) throw new StepError("repositoryMissing", { path: repoDirectory(repo) })
        if ((await probe(client, name, context, { argv: ["test", "-f", REMOTE_CONTROL_DROP_IN] }, "Remote Control drop-in check")).exitCode !== 0) throw new StepError("remoteControlShimsMissing", { path: REMOTE_CONTROL_DROP_IN })
        const trusted = (await probe(client, name, context, repositoryTrusted(repoDirectory(repo)), "repository trust check")).exitCode
        if (trusted === 1) throw new StepError("repositoryNotTrusted", { path: repoDirectory(repo) })
        if (trusted !== 0) throw new StepError("probeFailed", { code: trusted })
        if ((await readRemoteControl(client, name, context)).installed) await mustSucceed(client, name, context, stopRemoteControl)
        await rollingBack(client, name, async () => {
          await mustSucceed(client, name, context, writeRemoteControlUnit(repoDirectory(repo)))
        })
      },
    },
    {
      id: "startRemoteControl",
      needs: ["configureRemoteControl"],
      run: (context) =>
        rollingBack(client, name, async () => {
          await mustSucceed(client, name, context, startRemoteControl)
          const started = await readRemoteControl(client, name, context)
          await sleep(stableMs, undefined, { signal: context.signal })
          const settled = await readRemoteControl(client, name, context)
          if (settled.state !== "active" || settled.restarts !== started.restarts) throw new StepError("remoteControlFailing", { log: settled.log })
        }),
    },
  ])
}

function verifyStep(client: IncusClient, name: string, command: ExecCommand): StepDefinition {
  return {
    id: "verify",
    needs: ["login"],
    run: async (context) => {
      if ((await probe(client, name, context, command, "login check")).exitCode !== 0) throw new StepError("notLoggedIn")
    },
  }
}

async function interactiveLogin(client: IncusClient, name: string, context: StepContext, command: ExecCommand, parse: (head: string) => boolean, acceptsInput: boolean): Promise<void> {
  let head = ""
  let parsing = true
  const handle = await jobExec(client, name, context, command, {
    stdin: acceptsInput,
    onOutput: (chunk) => {
      if (parsing) {
        head = (head + chunk).slice(0, LOGIN_PARSE_LIMIT)
        parsing = !parse(stripAnsi(head)) && head.length < LOGIN_PARSE_LIMIT
      }
      context.log(stripAnsi(chunk))
    },
  })
  const exited = new AbortController()
  const result = handle.result.finally(() => exited.abort())
  result.catch(() => undefined)
  const waiting = AbortSignal.any([exited.signal, context.signal])
  const deadline = Date.now() + LOGIN_TIMEOUT_SECONDS * 1000
  while (acceptsInput && !waiting.aborted) {
    let code: string
    try {
      code = await context.waitForInput(deadline - Date.now(), waiting)
    } catch (error) {
      if (waiting.aborted) break
      handle.terminate()
      await result.catch(() => undefined)
      throw error
    }
    handle.write(`${code}\n`)
  }
  const finished = await result
  if (finished.exitCode !== 0) throw commandFailure(finished)
}

export function claudeLoginSteps(client: IncusClient, name: string): StepDefinition[] {
  return contained(client, name, [
    {
      id: "login",
      run: (context) =>
        interactiveLogin(
          client,
          name,
          context,
          claudeLogin,
          (head) => {
            const url = loginUrl(head)
            if (url) context.setInfo("url", url)
            return url !== undefined
          },
          true
        ),
    },
    verifyStep(client, name, claudeStatus),
  ])
}

export function codexLoginSteps(client: IncusClient, name: string): StepDefinition[] {
  return contained(client, name, [
    {
      id: "login",
      run: (context) =>
        interactiveLogin(
          client,
          name,
          context,
          codexLogin,
          (head) => {
            const url = loginUrl(head)
            const code = parseDeviceCode(head)
            if (url) context.setInfo("url", url)
            if (code) context.setInfo("code", code)
            return url !== undefined && code !== undefined
          },
          false
        ),
    },
    verifyStep(client, name, codexStatus),
  ])
}


function cliVerifyStep(client: IncusClient, name: string, cli: Cli): StepDefinition {
  return {
    id: "verify",
    needs: ["login"],
    run: async (context) => {
      const state = parseCliStatus(cli, await probe(client, name, context, CLI_STATUS[cli], `${cli} login check`))
      if ("error" in state) throw new StepError("cliStatusFailed", { message: state.error })
      if (!state.loggedIn) throw new StepError("notLoggedIn")
    },
  }
}

function deviceLoginSteps(client: IncusClient, name: string, cli: Cli, command: ExecCommand, parse: (head: string) => { url: string; code: string } | undefined): StepDefinition[] {
  return contained(client, name, [
    {
      id: "login",
      run: (context) =>
        interactiveLogin(
          client,
          name,
          context,
          command,
          (head) => {
            const found = parse(head)
            if (found) {
              context.setInfo("url", found.url)
              context.setInfo("code", found.code)
            }
            return found !== undefined
          },
          false
        ),
    },
    cliVerifyStep(client, name, cli),
  ])
}

export function vercelLoginSteps(client: IncusClient, name: string): StepDefinition[] {
  return deviceLoginSteps(client, name, "vercel", vercelLogin, vercelDeviceLogin)
}

export function twgLoginSteps(client: IncusClient, name: string): StepDefinition[] {
  return deviceLoginSteps(client, name, "twg", twgLogin, twgDeviceLogin)
}

export type MicrosoftApp = { clientId: string; tenantId: string }

export function m365LoginSteps(client: IncusClient, name: string, app: MicrosoftApp): StepDefinition[] {
  return deviceLoginSteps(client, name, "m365", m365Login(app.clientId, app.tenantId), m365DeviceLogin)
}

export function supabaseLoginSteps(client: IncusClient, name: string, token: string): StepDefinition[] {
  return contained(client, name, [{ id: "login", run: async (context) => void (await mustSucceed(client, name, context, supabaseLogin, `${context.secret(token)}\n`)) }, cliVerifyStep(client, name, "supabase")])
}

export function githubLoginSteps(client: IncusClient, name: string, token: string): StepDefinition[] {
  return contained(client, name, [
    {
      id: "login",
      run: async (context) => {
        await mustSucceed(client, name, context, ghAuthLogin, `${context.secret(token)}\n`)
        await mustSucceed(client, name, context, ghSetupGit)
      },
    },
    cliVerifyStep(client, name, "gh"),
  ])
}

export type GoogleClient = { clientId: string; projectId: string; clientSecret: string }

export function gwsClientFile({ clientId, projectId, clientSecret }: GoogleClient): string {
  return `${JSON.stringify({ installed: { client_id: clientId, project_id: projectId, auth_uri: "https://accounts.google.com/o/oauth2/auth", token_uri: "https://oauth2.googleapis.com/token", auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs", client_secret: clientSecret, redirect_uris: ["http://localhost"] } })}\n`
}

async function loopbackLogin(client: IncusClient, name: string, context: StepContext): Promise<void> {
  let announce: (consent: { url: string; port: number }) => void = () => undefined
  const announced = new Promise<{ url: string; port: number }>((resolve) => (announce = resolve))
  let consent: { url: string; port: number } | undefined
  let head = ""
  const handle = await jobExec(client, name, context, gwsLogin, {
    onOutput: (chunk) => {
      if (!consent) {
        head = (head + chunk).slice(0, LOGIN_PARSE_LIMIT)
        consent = gwsConsent(stripAnsi(head))
        if (consent) {
          context.setInfo("url", consent.url)
          announce(consent)
        }
      }
      context.log(stripAnsi(chunk))
    },
  })
  const exited = new AbortController()
  const result = handle.result.finally(() => exited.abort())
  result.catch(() => undefined)
  const waiting = AbortSignal.any([exited.signal, context.signal])
  try {
    const { port } = await Promise.race([announced, new Promise<never>((_, reject) => waiting.addEventListener("abort", () => reject(waiting.reason), { once: true }))])
    let pasted: string
    try {
      pasted = await context.waitForInput(LOGIN_TIMEOUT_SECONDS * 1000, waiting)
    } catch (error) {
      throw error instanceof StepError && error.code === "inputTimeout" ? new StepError("redirectTimeout") : error
    }
    const redirect = loopbackRedirect(pasted, port)
    if (!redirect) throw new StepError("redirectInvalid", { port })
    const code = new URL(redirect).searchParams.get("code")!
    context.secret(redirect)
    context.secret(code)
    context.secret(encodeURIComponent(code))
    const delivered = await jobRun(client, name, context, deliverLoopbackRedirect, { input: `url = ${JSON.stringify(redirect)}\n` })
    if (delivered.exitCode !== 0) throw commandFailure(delivered)
  } catch (error) {
    if (!exited.signal.aborted || context.signal.aborted) {
      handle.terminate()
      await result.catch(() => undefined)
      throw error
    }
  }
  const finished = await result
  if (finished.exitCode !== 0) throw commandFailure(finished)
}

export function gwsLoginSteps(client: IncusClient, name: string, google: GoogleClient): StepDefinition[] {
  return contained(client, name, [
    {
      id: "configureClient",
      run: async (context) => {
        const home = await client.fileOwner(name, DEV_HOME)
        if (!home) throw new StepError("unexpected", { message: `${DEV_HOME} missing in ${name}` })
        for (const directory of [`${DEV_HOME}/.config`, GWS_CLIENT_FILE.slice(0, GWS_CLIENT_FILE.lastIndexOf("/"))]) {
          if (!(await client.fileOwner(name, directory))) await client.createDirectory(name, directory, { uid: home.uid, gid: home.gid, mode: "0700" })
        }
        context.secret(google.clientSecret)
        await client.writeFile(name, GWS_CLIENT_FILE, gwsClientFile(google), { uid: home.uid, gid: home.gid, mode: "0600" })
      },
    },
    { id: "login", needs: ["configureClient"], run: (context) => loopbackLogin(client, name, context) },
    cliVerifyStep(client, name, "gws"),
  ])
}

function activityError(activity: AgentActivity): StepError {
  if (activity.state === "busy") return new StepError("agentRunning", { agents: activity.agents, activity: activity.activity })
  if (activity.state === "broken") return new StepError("agentTrackingBroken", { message: activity.error })
  return new StepError("unexpected", { message: "worker agent-status reported an idle container in a refusal" })
}

async function workerCodes(client: IncusClient, name: string, context: StepContext): Promise<WorkerExitCodes> {
  const { exitCode, stdout, stderr } = await probe(client, name, context, workerExitCodes, "worker exit codes")
  if (exitCode !== 0) throw new StepError("workerMissing", { message: stderr.trim() || `exit ${exitCode}` })
  return parseWorkerExitCodes(stdout)
}

function idleStep(client: IncusClient, name: string): StepDefinition {
  return {
    id: "checkIdle",
    run: async (context) => {
      const codes = await workerCodes(client, name, context)
      const { exitCode, stdout } = await jobRun(client, name, context, agentActivity, { deadline: { ms: PROBE_DEADLINE_MS, label: "agent activity probe" } })
      const activity = parseAgentActivity(codes.agent_status, exitCode, stdout)
      if (activity.state !== "idle") throw activityError(activity)
    },
  }
}

async function runWorker(client: IncusClient, name: string, context: StepContext, command: ExecCommand, input?: string): Promise<void> {
  const codes = await workerCodes(client, name, context)
  const result = await jobRun(client, name, context, command, { input, onOutput: (chunk) => context.log(stripAnsi(chunk)) })
  const notices = [...stripAnsi(result.stdout).matchAll(WORKER_NOTICE)].map((match) => match[1])
  if (notices.length > 0) context.setInfo("notices", notices.join("\n"))
  if (result.exitCode === 0) return
  if (result.exitCode === codes.lock_busy) throw new StepError("updateLocked")
  if (result.exitCode === codes.agent_busy || result.exitCode === codes.tracking_broken) throw activityError(agentRefusal(result.stderr))
  const errors = [...stripAnsi(result.stderr).matchAll(WORKER_ERROR)].map((match) => match[1])
  if (errors.length > 0) throw new StepError("workerFailed", { code: result.exitCode, message: errors.join("\n") })
  throw commandFailure(result)
}

export type UpdateInputs = { releases: ReleasesResolver; githubToken: string; relay: string }

async function updateWith(client: IncusClient, name: string, context: StepContext, command: ExecCommand, { releases, githubToken, relay }: UpdateInputs): Promise<void> {
  const token = context.secret(githubToken)
  let manifest: string
  try {
    manifest = await releases()
  } catch (error) {
    throw new StepError("releasesUnresolved", { message: error instanceof Error ? error.message : String(error) })
  }
  await runWorker(client, name, context, command, `${manifest}${token}\n${relay}\n`)
}

export function updateAgentsSteps(client: IncusClient, name: string, inputs: UpdateInputs): StepDefinition[] {
  return contained(client, name, [idleStep(client, name), { id: "updateAgents", needs: ["checkIdle"], run: (context) => updateWith(client, name, context, updateAgents, inputs) }])
}

export function fullUpdateSteps(client: IncusClient, name: string, inputs: UpdateInputs): StepDefinition[] {
  return contained(client, name, [idleStep(client, name), { id: "fullUpdate", needs: ["checkIdle"], run: (context) => updateWith(client, name, context, fullUpdate, inputs) }])
}

export function happierPairSteps(client: IncusClient, name: string, relay: string, readState: () => Promise<HappierState>): StepDefinition[] {
  const requireRelay = async () => {
    const state = await readState()
    if ("error" in state) throw new StepError("unexpected", { message: state.error })
    if (state.relay !== relay) throw new StepError("wrongRelay", { url: state.relay })
  }
  return contained(client, name, [
    { id: "checkRelay", run: requireRelay },
    {
      id: "pair",
      needs: ["checkRelay"],
      run: async (context) => {
        let head = ""
        let output = ""
        let checked: "pending" | "shown" | "refused" = "pending"
        const mismatch = new AbortController()
        const handle = await jobExec(client, name, { ...context, signal: AbortSignal.any([context.signal, mismatch.signal]) }, happierPair, {
          onOutput: (chunk) => {
            const text = stripAnsi(chunk)
            output = (output + text).slice(-LOGIN_PARSE_LIMIT)
            if (checked === "shown") context.log(withoutQrCode(text))
            if (checked !== "pending") return
            head = (head + chunk).slice(0, LOGIN_PARSE_LIMIT)
            const link = happierLink(head)
            if (!link && head.length < LOGIN_PARSE_LIMIT) return
            if (link) for (const part of happierLinkSecrets(link)) context.secret(part)
            const linkServer = link ? happierLinkServer(link) : relay
            if (linkServer === relay) {
              checked = "shown"
              if (link) context.setInfo("pairLink", link)
              context.log(withoutQrCode(stripAnsi(head)))
            } else {
              checked = "refused"
              mismatch.abort(new StepError("wrongRelay", { url: linkServer ?? "" }))
            }
          },
        })
        let finished: ExecResult
        try {
          finished = await handle.result
        } finally {
          if (checked === "pending") context.log(withoutQrCode(stripAnsi(head)))
        }
        if (finished.exitCode === 0) return
        if (/Authentication request expired/i.test(output)) throw new StepError("pairingExpired")
        throw commandFailure(finished)
      },
    },
    {
      id: "verifyHappier",
      needs: ["pair"],
      run: async (context) => {
        const deadline = Date.now() + HAPPIER_READY_TIMEOUT_MS
        for (;;) {
          const state = await readState()
          if (happierReady(state, relay)) return
          if (Date.now() >= deadline) {
            if ("error" in state) throw new StepError("unexpected", { message: state.error })
            if (state.relay !== relay) throw new StepError("wrongRelay", { url: state.relay })
            throw new StepError("happierNotReady")
          }
          await sleep(HAPPIER_READY_INTERVAL_MS, undefined, { signal: context.signal })
        }
      },
    },
  ])
}
