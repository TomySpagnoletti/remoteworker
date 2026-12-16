"use server"

import { cookies } from "next/headers"
import { redirect, unstable_rethrow } from "next/navigation"
import { verifyPassword } from "@/lib/auth/password"
import { hasTailscaleIdentity, requireAdmin } from "@/lib/auth/guard"
import { LOGIN_BLOCK_MINUTES, loginLimiter } from "@/lib/auth/rate-limit"
import { createSessionToken, endedSessionCookieOptions, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth/session"
import { env, sessionKey } from "@/lib/env"
import { isLocale, LOCALE_COOKIE } from "@/i18n/locales"
import { PREEMPTED_BY_DELETE, type JobKind, type JobSnapshot, type StepDefinition } from "@/lib/jobs/registry"
import { jobPage, type JobCursor } from "@/lib/jobs/paging"
import { jobs, nameContext, projectJobs } from "@/lib/jobs/server"
import { checkToken, deleteTailscaleNode, incus, recordDeletion, reservedProjects, takenHostnames, workerAuthKeys } from "@/lib/server"
import type { TokenReport } from "@/lib/github"
import { happierRelay, projectPrefix, tailnetDomain, TEMPLATE_IMAGE } from "@/lib/site"
import { ADMIN_WORKER, workerReleases } from "@/lib/worker/releases"
import { purgeTelemetry } from "@/lib/telemetry"
import { checkProjectName, nameProblem, projectNameFromRepo, projectNameMax } from "@/lib/project-name"
import { cliToken, fileBase, createProjectInput, deviceLoginCli, instructionAgent, instructionsContent, githubRepo, githubRepoInput, githubToken, jobCursor, jobId, loginCode, password, projectName, type DeviceLoginCli } from "@/lib/validation"
import { INSTRUCTION_FILES, projectHostname, REMOTE_CONTROL_STABLE_MS, REPO_CONFIG_KEY } from "@/lib/worker/commands"
import { browserSteps, claudeLoginSteps, codexLoginSteps, deleteSteps, fullUpdateSteps, githubLoginSteps, gwsLoginSteps, happierPairSteps, m365LoginSteps, provisionSteps, remoteControlStartSteps, remoteControlStopSteps, supabaseLoginSteps, twgLoginSteps, updateAgentsSteps, vercelLoginSteps } from "@/lib/worker/pipelines"
import { cliConfig } from "@/lib/cli-config"
import type { ToolVersions } from "@/lib/worker/parse"
import { FilesProblem, listDirectory, type DirectoryListing, type FilesError } from "@/lib/container-files"
import { nextOrder } from "@/lib/worker/order"
import type { Order } from "@/lib/write-order"
import { cliStatuses, contentBase, isProject, happierState, readToolVersions, readVncPassword, writeInstructions } from "@/lib/worker/projects"
import type { Cli } from "@/lib/worker/commands"
import type { CliState } from "@/lib/worker/parse"

export type ActionError = "forbidden" | "invalidPassword" | "rateLimited" | "invalidInput" | "nameInvalid" | "nameReserved" | "nameLangfuse" | "nameLangfuseCollision" | "nameTaken" | "suffixRequired" | "suffixInvalid" | "suffixUnexpected" | "repoInvalid" | "notFound" | "projectBusy" | "confirmationMismatch" | "inputRejected" | "incusFailed" | "requestFailed" | "notRunning" | "tokenInvalid" | "githubUnreachable" | "connectionConfigMissing" | "servicesUnreadable" | "relayUnreadable" | "prefixUnreadable" | "tailnetUnreadable" | "tailnetDomainUnreadable" | "instructionsChanged" | "instructionsNotRegular" | "instructionsLockNotRegular" | "instructionsIncomplete" | "tailscaleNameTaken" | FilesError

export type ActionFailure = { ok: false; error: ActionError; detail?: string; values?: Record<string, string> }

export type ActionResult = { ok: true; job?: { id: string; kind: JobKind } } | ActionFailure

export type JobPage = { ok: true; jobs: JobSnapshot[]; more: boolean } | ActionFailure



const CREATE_FIELD_ERRORS = { repo: "repoInvalid", githubToken: "tokenInvalid", suffix: "suffixInvalid" } as const satisfies Record<string, ActionError>

async function asAdmin<T extends { ok: true }>(action: () => Promise<T | ActionFailure>): Promise<T | ActionFailure> {
  await requireAdmin()
  try {
    return await action()
  } catch (error) {
    unstable_rethrow(error)
    return { ok: false, error: "incusFailed", detail: error instanceof Error ? error.message : String(error) }
  }
}

export async function login(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  if (!(await hasTailscaleIdentity())) return { ok: false, error: "forbidden" }
  const now = Date.now()
  if (loginLimiter.isBlocked(now)) return { ok: false, error: "rateLimited", values: { minutes: String(LOGIN_BLOCK_MINUTES) } }
  loginLimiter.recordFailure(now)
  const parsed = password.safeParse(form.get("password"))
  if (!parsed.success || !(await verifyPassword(env().ADMIN_PASSWORD_HASH, parsed.data))) return { ok: false, error: "invalidPassword" }
  loginLimiter.reset()
  ;(await cookies()).set(SESSION_COOKIE, createSessionToken(sessionKey(), now), sessionCookieOptions)
  redirect("/")
}

export async function logout(): Promise<void> {
  ;(await cookies()).set(SESSION_COOKIE, "", endedSessionCookieOptions)
  redirect("/login")
}

export async function setLocale(locale: string): Promise<void> {
  if (!isLocale(locale)) return
  ;(await cookies()).set(LOCALE_COOKIE, locale, { path: "/", sameSite: "strict", maxAge: 365 * 24 * 60 * 60 })
}

function startJob(kind: JobKind, project: string, steps: StepDefinition[], alongside?: ReadonlySet<JobKind>): ActionResult {
  const job = jobs.start(kind, project, steps, { alongside })
  return job ? { ok: true, job: { id: job.id, kind } } : { ok: false, error: "projectBusy" }
}

async function existingProject(name: unknown): Promise<string | null> {
  const parsed = projectName.safeParse(name)
  if (!parsed.success) return null
  const instance = await incus().getInstance(parsed.data)
  return instance && isProject(instance) ? parsed.data : null
}

function nameFailure(error: ActionError, name: string, max: number, other?: string): ActionFailure {
  const values = { ...(error === "nameInvalid" ? { max: String(max) } : {}), ...(other ? { other } : {}) }
  return { ok: false, error, detail: name, ...(Object.keys(values).length > 0 ? { values } : {}) }
}

export async function createProject(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  return asAdmin(async () => {
    const suffix = form.get("suffix")
    const parsed = createProjectInput.safeParse({ repo: form.get("repo"), githubToken: form.get("githubToken"), suffix: suffix === null ? "" : suffix })
    if (!parsed.success) return { ok: false, error: CREATE_FIELD_ERRORS[parsed.error.issues[0].path[0] as keyof typeof CREATE_FIELD_ERRORS] }
    const { repo, githubToken } = parsed.data
    const base = projectNameFromRepo(repo)
    const prefix = await projectPrefix()
    if ("error" in prefix) return { ok: false, error: "prefixUnreadable", detail: prefix.error }
    const max = projectNameMax(prefix.prefix)
    const invalidBase = parsed.data.suffix === "" ? nameProblem(base, reservedProjects(), max) : null
    if (invalidBase) return nameFailure(invalidBase, base, max)
    const tailnet = await tailnetDomain()
    if ("error" in tailnet) return { ok: false, error: "tailnetDomainUnreadable", detail: tailnet.error }
    const instances = await incus().listInstances()
    const taken = await takenHostnames(instances, tailnet.domain)
    if ("error" in taken) return { ok: false, error: "tailnetUnreadable", detail: taken.error }
    const check = checkProjectName(repo, parsed.data.suffix, { reserved: reservedProjects(), max, prefix: prefix.prefix, hostnames: taken.hostnames, ...(await nameContext(instances.map((instance) => instance.name))) })
    if (check.problem === "suffixRequired" && check.suffixReason === "tailscale") return nameFailure("tailscaleNameTaken", check.name, max, projectHostname(prefix.prefix, check.name))
    if (check.problem) return nameFailure(check.problem, check.name, max, check.other)
    const { name } = check
    const hostname = projectHostname(prefix.prefix, name)
    const result = startJob("provision", name, provisionSteps(incus(), name, repo, { image: TEMPLATE_IMAGE, tailnetDomain: tailnet.domain, hostname, secrets: { githubToken, authKeys: workerAuthKeys } }))
    if (result.ok) redirect(`/projects/${name}?tab=operations`)
    return result
  })
}

export type TokenTestResult = { ok: true; report: TokenReport } | ActionFailure

export async function testGithubToken(repo: string, token: string): Promise<TokenTestResult> {
  return asAdmin<{ ok: true; report: TokenReport }>(async () => {
    const parsedRepo = githubRepoInput.safeParse(repo)
    if (!parsedRepo.success) return { ok: false, error: "repoInvalid" }
    const parsedToken = githubToken.safeParse(token)
    if (!parsedToken.success) return { ok: false, error: "tokenInvalid" }
    try {
      return { ok: true, report: await checkToken(parsedRepo.data, parsedToken.data) }
    } catch (error) {
      unstable_rethrow(error)
      return { ok: false, error: "githubUnreachable", detail: error instanceof Error ? error.message : String(error) }
    }
  })
}

export async function resumeProvision(name: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    const repo = githubRepo.safeParse((await incus().getInstance(project))?.config[REPO_CONFIG_KEY])
    if (!repo.success) return { ok: false, error: "repoInvalid" }
    const tailnet = await tailnetDomain()
    if ("error" in tailnet) return { ok: false, error: "tailnetDomainUnreadable", detail: tailnet.error }
    return startJob("provision", project, provisionSteps(incus(), project, repo.data, { image: TEMPLATE_IMAGE, tailnetDomain: tailnet.domain }))
  })
}

export async function deleteProject(name: string, confirmation: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    if (confirmation !== project) return { ok: false, error: "confirmationMismatch" }
    return startJob("delete", project, deleteSteps(incus(), project, { stopRunningJobs: () => jobs.stopJobs(project, PREEMPTED_BY_DELETE), purgeTelemetry, recordDeletion, deleteTailscaleNode }), PREEMPTED_BY_DELETE)
  })
}

function missingConfig({ missing, command }: { missing: string[]; command: string }): ActionFailure {
  return { ok: false, error: "connectionConfigMissing", values: { keys: missing.join(", "), command } }
}

function cliLogin(cli: DeviceLoginCli): { kind: JobKind; steps: (project: string) => StepDefinition[] } | ActionFailure {
  if (cli === "vercel") return { kind: "vercelLogin", steps: (project) => vercelLoginSteps(incus(), project) }
  if (cli === "twg") return { kind: "twgLogin", steps: (project) => twgLoginSteps(incus(), project) }
  if (cli === "m365") {
    const config = cliConfig("m365")
    if (!config.ok) return missingConfig(config)
    return { kind: "m365Login", steps: (project) => m365LoginSteps(incus(), project, { clientId: config.values.M365_CLIENT_ID, tenantId: config.values.M365_TENANT_ID }) }
  }
  const config = cliConfig("gws")
  if (!config.ok) return missingConfig(config)
  return { kind: "gwsLogin", steps: (project) => gwsLoginSteps(incus(), project, { clientId: config.values.GOOGLE_OAUTH_CLIENT_ID, projectId: config.values.GOOGLE_OAUTH_PROJECT_ID, clientSecret: config.values.GOOGLE_OAUTH_CLIENT_SECRET }) }
}

export async function startCliLogin(name: string, cli: DeviceLoginCli): Promise<ActionResult> {
  return asAdmin(async () => {
    const parsed = deviceLoginCli.safeParse(cli)
    if (!parsed.success) return { ok: false, error: "invalidInput" }
    const login = cliLogin(parsed.data)
    if ("ok" in login) return login
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return startJob(login.kind, project, login.steps(project))
  })
}

export type CliStatusesResult = { ok: true; statuses: Record<Cli, CliState> } | ActionFailure

export async function loadCliStatuses(name: string): Promise<CliStatusesResult> {
  return asAdmin<{ ok: true; statuses: Record<Cli, CliState> }>(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return { ok: true, statuses: await cliStatuses(incus(), project) }
  })
}

export async function startGithubLogin(name: string, form: FormData): Promise<ActionResult> {
  return asAdmin(async () => {
    const parsed = githubToken.safeParse(form.get("githubToken"))
    if (!parsed.success) return { ok: false, error: "tokenInvalid" }
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return startJob("githubLogin", project, githubLoginSteps(incus(), project, parsed.data))
  })
}

export async function startSupabaseLogin(name: string, token: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const parsed = cliToken.safeParse(token)
    if (!parsed.success) return { ok: false, error: "tokenInvalid" }
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return startJob("supabaseLogin", project, supabaseLoginSteps(incus(), project, parsed.data))
  })
}

export async function startAgentLogin(name: string, agent: "claude" | "codex"): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    if (agent === "claude") return startJob("claudeLogin", project, claudeLoginSteps(incus(), project))
    if (agent === "codex") return startJob("codexLogin", project, codexLoginSteps(incus(), project))
    return { ok: false, error: "invalidInput" }
  })
}

export async function startHappierPair(name: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    const relay = await happierRelay()
    if ("error" in relay) return { ok: false, error: "relayUnreadable", detail: relay.error }
    return startJob("happierPair", project, happierPairSteps(incus(), project, relay.relay, () => happierState(incus(), project)))
  })
}

export async function submitJobInput(id: string, value: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const parsedId = jobId.safeParse(id)
    const parsedValue = loginCode.safeParse(value)
    if (!parsedId.success || !parsedValue.success) return { ok: false, error: "invalidInput" }
    return jobs.provideInput(parsedId.data, parsedValue.data) ? { ok: true } : { ok: false, error: "inputRejected" }
  })
}

export async function cancelJob(id: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const parsed = jobId.safeParse(id)
    if (!parsed.success) return { ok: false, error: "invalidInput" }
    return jobs.cancel(parsed.data) ? { ok: true } : { ok: false, error: "notRunning" }
  })
}

export async function startUpdate(name: string, scope: "agents" | "full"): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    if (scope !== "agents" && scope !== "full") return { ok: false, error: "invalidInput" }
    const relay = await happierRelay()
    if ("error" in relay) return { ok: false, error: "relayUnreadable", detail: relay.error }
    const githubToken = env().GITHUB_TOKEN
    const inputs = { releases: workerReleases(ADMIN_WORKER, githubToken), githubToken, relay: relay.relay }
    return scope === "agents" ? startJob("updateAgents", project, updateAgentsSteps(incus(), project, inputs)) : startJob("fullUpdate", project, fullUpdateSteps(incus(), project, inputs))
  })
}

export type SaveInstructionsResult = { ok: true; base: string; written: Order } | ActionFailure

export async function saveInstructions(name: string, agent: string, content: string, base: string): Promise<SaveInstructionsResult> {
  return asAdmin<Extract<SaveInstructionsResult, { ok: true }>>(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    const parsedAgent = instructionAgent.safeParse(agent)
    const parsed = instructionsContent.safeParse(content)
    const parsedBase = fileBase.safeParse(base)
    if (!parsedAgent.success || !parsed.success || !parsedBase.success) return { ok: false, error: "invalidInput" }
    const written = await writeInstructions(incus(), project, parsedAgent.data, parsed.data, parsedBase.data)
    if (written === "changed") return { ok: false, error: "instructionsChanged" }
    if (written === "notRegular") return { ok: false, error: "instructionsNotRegular", detail: INSTRUCTION_FILES[parsedAgent.data] }
    if (written === "lockNotRegular") return { ok: false, error: "instructionsLockNotRegular", detail: `${INSTRUCTION_FILES[parsedAgent.data]}.lock` }
    if (written === "incomplete") return { ok: false, error: "instructionsIncomplete", detail: INSTRUCTION_FILES[parsedAgent.data] }
    return { ok: true, base: contentBase(parsed.data), written: nextOrder() }
  })
}

export async function loadJobs(name: string, after: JobCursor): Promise<JobPage> {
  return asAdmin<Extract<JobPage, { ok: true }>>(async () => {
    const parsed = projectName.safeParse(name)
    const cursor = jobCursor.safeParse(after)
    if (!parsed.success || !cursor.success) return { ok: false, error: "invalidInput" }
    return { ok: true, ...jobPage(await projectJobs(parsed.data), cursor.data) }
  })
}

export async function setBrowser(name: string, on: boolean): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return on ? startJob("browserOn", project, browserSteps(incus(), project, "on")) : startJob("browserOff", project, browserSteps(incus(), project, "off"))
  })
}

export async function resetAgentBrowser(name: string): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return startJob("browserReset", project, browserSteps(incus(), project, "reset"))
  })
}

export type ToolVersionsResult = { ok: true; versions: ToolVersions | null } | ActionFailure

export async function loadToolVersions(name: string): Promise<ToolVersionsResult> {
  return asAdmin<Extract<ToolVersionsResult, { ok: true }>>(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return { ok: true, versions: await readToolVersions(incus(), project) }
  })
}

export type VncPasswordResult = { ok: true; password: string } | ActionFailure

export async function revealVncPassword(name: string): Promise<VncPasswordResult> {
  return asAdmin<Extract<VncPasswordResult, { ok: true }>>(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return { ok: true, password: await readVncPassword(incus(), project) }
  })
}

export type FileListingResult = { ok: true; listing: DirectoryListing } | ActionFailure

export async function listProjectFiles(name: string, path: string): Promise<FileListingResult> {
  return asAdmin<Extract<FileListingResult, { ok: true }>>(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    try {
      return { ok: true, listing: await listDirectory(incus(), project, path) }
    } catch (error) {
      if (error instanceof FilesProblem) return { ok: false, error: error.code }
      throw error
    }
  })
}

export async function setRemoteControl(name: string, on: boolean): Promise<ActionResult> {
  return asAdmin(async () => {
    const project = await existingProject(name)
    if (!project) return { ok: false, error: "notFound" }
    return on ? startJob("remoteControlStart", project, remoteControlStartSteps(incus(), project, REMOTE_CONTROL_STABLE_MS)) : startJob("remoteControlStop", project, remoteControlStopSteps(incus(), project))
  })
}
