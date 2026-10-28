import { z } from "zod"
import type { ExecResult } from "@/lib/incus/client"
import { BROWSER_UNITS, type Cli } from "@/lib/worker/commands"

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "")
}

export const AGENT_LOGIN_HOSTS = ["claude.com", "claude.ai", "auth.openai.com"] as const
export const CLI_LOGIN_HOSTS = { vercel: ["vercel.com"], m365: ["microsoft.com"], gws: ["accounts.google.com"], twg: ["auth.atlassian.com"] } as const
const LOGIN_HOSTS: readonly string[] = [...AGENT_LOGIN_HOSTS, ...Object.values(CLI_LOGIN_HOSTS).flat()]

export function isLoginUrl(candidate: string, hosts: readonly string[] = LOGIN_HOSTS): boolean {
  try {
    const url = new URL(candidate)
    return url.protocol === "https:" && !url.username && !url.password && !url.port && hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
  } catch {
    return false
  }
}

export function loginUrl(text: string, hosts: readonly string[] = AGENT_LOGIN_HOSTS): string | undefined {
  return stripAnsi(text)
    .match(/https:\/\/[^\s"'<>]+(?=\s)/g)
    ?.find((candidate) => isLoginUrl(candidate, hosts))
}

export function vercelDeviceLogin(text: string): { url: string; code: string } | undefined {
  const url = loginUrl(text, CLI_LOGIN_HOSTS.vercel)
  if (!url) return undefined
  const parsed = new URL(url)
  const code = parsed.searchParams.get("user_code")
  return parsed.pathname === "/oauth/device" && code && /^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/.test(code) ? { url, code } : undefined
}

export function m365DeviceLogin(text: string): { url: string; code: string } | undefined {
  const url = loginUrl(text, CLI_LOGIN_HOSTS.m365)
  const code = stripAnsi(text).match(/enter the code ([A-Z0-9]{6,16})(?=[\s.])/)?.[1]
  return url && code ? { url, code } : undefined
}

export function twgDeviceLogin(text: string): { url: string; code: string } | undefined {
  const plain = stripAnsi(text)
  const url = plain.match(/^ *Visit: (https:\/\/auth\.atlassian\.com\/oauth\/activate\?user_code=[A-Z0-9]{4}-[A-Z0-9]{4})(?=\s)/m)?.[1]
  const code = plain.match(/^ *Code: +([A-Z0-9]{4}-[A-Z0-9]{4})(?=\s)/m)?.[1]
  return url && code && isLoginUrl(url, CLI_LOGIN_HOSTS.twg) && new URL(url).searchParams.get("user_code") === code ? { url, code } : undefined
}

const twgSignedOutSchema = z.object({ ok: z.literal(false), error: z.object({ code: z.literal("AUTH_REQUIRED") }) })

export const TWG_SIGNED_OUT_EXIT = 77

export function gwsConsent(text: string): { url: string; port: number } | undefined {
  const url = loginUrl(text, CLI_LOGIN_HOSTS.gws)
  if (!url) return undefined
  const redirect = new URL(url).searchParams.get("redirect_uri")
  const target = redirect === null ? null : URL.parse(redirect)
  if (!target || target.protocol !== "http:" || target.hostname !== "localhost" || target.port === "") return undefined
  return { url, port: Number(target.port) }
}

export function loopbackRedirect(pasted: string, port: number): string | null {
  const url = URL.parse(pasted.trim())
  if (!url || url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname) || Number(url.port) !== port || url.username || url.password) return null
  return url.searchParams.get("code") ? url.href : null
}

export type CliState = { loggedIn: boolean } | { error: string }

const LOGGED_OUT: Record<"gh" | "vercel" | "supabase", RegExp> = { gh: /^You are not logged into any GitHub hosts\./m, vercel: /^> Logged out\.$/m, supabase: /^Access token not provided\./m }

const gwsStatusSchema = z.object({ auth_method: z.string(), client_config_error: z.string().optional(), token_valid: z.boolean().optional(), token_error: z.string().optional() })

function cliError(result: ExecResult): { error: string } {
  const lines = stripAnsi(`${result.stdout}\n${result.stderr}`)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^Vercel CLI \d/.test(line) && !line.startsWith("> NOTE") && !line.startsWith("> This information") && !line.startsWith("> You can learn more") && !line.startsWith("> https://vercel.com/docs/cli/about-telemetry"))
  return { error: `${lines.join(" ").slice(-300) || "no output"} (exit ${result.exitCode})` }
}

export function parseCliStatus(cli: Cli, result: ExecResult): CliState {
  const output = stripAnsi(`${result.stdout}\n${result.stderr}`)
  if (cli === "gh" || cli === "vercel" || cli === "supabase") {
    if (result.exitCode === 0) return { loggedIn: true }
    return result.exitCode === 1 && LOGGED_OUT[cli].test(output) ? { loggedIn: false } : cliError(result)
  }
  if (cli === "twg") {
    if (result.exitCode === 0) return { loggedIn: true }
    if (result.exitCode !== TWG_SIGNED_OUT_EXIT) return cliError(result)
    try {
      return twgSignedOutSchema.safeParse(JSON.parse(result.stdout)).success ? { loggedIn: false } : cliError(result)
    } catch {
      return cliError(result)
    }
  }
  if (result.exitCode !== 0) return cliError(result)
  let json: unknown
  try {
    json = JSON.parse(result.stdout)
  } catch {
    return cliError(result)
  }
  if (cli === "m365") {
    if (json === "Logged out") return { loggedIn: false }
    return z.object({ connectedAs: z.string().min(1) }).safeParse(json).success ? { loggedIn: true } : cliError(result)
  }
  const status = gwsStatusSchema.safeParse(json)
  if (!status.success) return cliError(result)
  const { auth_method, client_config_error, token_valid, token_error } = status.data
  if (client_config_error) return { error: client_config_error }
  if (auth_method === "none") return { loggedIn: false }
  if (token_valid === true) return { loggedIn: true }
  return token_valid === false ? { error: token_error ?? "token_valid false" } : cliError(result)
}

export function happierLink(text: string): string | undefined {
  return stripAnsi(text).match(/happier:\/\/terminal\?[^\s"'<>]+(?=\s)/)?.[0]
}

export function happierLinkServer(link: string): string | null {
  return new URL(link).searchParams.get("server")
}

export function happierLinkSecrets(link: string): string[] {
  return ["key", "pairingSecret"].flatMap((name) => link.match(new RegExp(`[?&]${name}=([^&]+)`))?.[1] ?? [])
}

export function withoutQrCode(text: string): string {
  return text.replace(/^[ ▀▄█]*[▀▄█][ ▀▄█]*(?:\n|$)/gm, "")
}

const happierStatusSchema = z.object({
  report: z.object({
    authProfiles: z.array(z.object({ serverId: z.string(), serverUrl: z.string(), hasCredentials: z.boolean(), isExpired: z.boolean(), isActive: z.boolean() })),
    automaticStartup: z.array(z.object({ relayUrl: z.string().nullable() })),
  }),
  daemonStatus: z.object({
    server: z.object({ activeServerId: z.string(), serverUrl: z.string() }),
    daemon: z.object({ running: z.boolean(), serviceManaged: z.boolean().nullable() }),
  }),
})

export type HappierStatus = { relay: string; authenticated: boolean; daemonRelay: string | null }

export function parseHappierStatus(json: string): HappierStatus {
  const { report, daemonStatus } = happierStatusSchema.parse(JSON.parse(json))
  const active = report.authProfiles.filter((profile) => profile.isActive)
  if (active.length !== 1) throw new Error(`happier status lists ${active.length} active server profiles`)
  const [profile] = active
  if (profile.serverId !== daemonStatus.server.activeServerId || profile.serverUrl !== daemonStatus.server.serverUrl) throw new Error(`happier resolves ${daemonStatus.server.activeServerId} ${daemonStatus.server.serverUrl} while its active profile is ${profile.serverId} ${profile.serverUrl}`)
  const startupRelays = new Set(report.automaticStartup.map((entry) => entry.relayUrl))
  const serviceDaemon = daemonStatus.daemon.running && daemonStatus.daemon.serviceManaged === true && startupRelays.size === 1
  return { relay: profile.serverUrl, authenticated: profile.hasCredentials && !profile.isExpired, daemonRelay: serviceDaemon ? [...startupRelays][0] : null }
}

const ENABLED_STATES = new Set(["enabled", "enabled-runtime", "linked", "linked-runtime", "static", "indirect", "generated", "alias"])
const KNOWN_ENABLEMENT = new Set([...ENABLED_STATES, "disabled", "masked", "masked-runtime", "not-found"])
const KNOWN_ACTIVITY = new Set(["active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance", "refreshing"])

export function parseHappierService(output: string): { installed: boolean; active: boolean } {
  const [enablement, activity] = output.trim().split("\n").map((line) => line.trim())
  if (!KNOWN_ENABLEMENT.has(enablement) || !KNOWN_ACTIVITY.has(activity)) throw new Error(`unexpected happier service state: ${output.trim()}`)
  return { installed: enablement !== "not-found", active: activity === "active" }
}

const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/

export function parseHostKey(output: string): string | undefined {
  const key = output.replace(/\n$/, "")
  return HOST_KEY.test(key) ? key : undefined
}

export function parseDeviceCode(text: string): string | undefined {
  return stripAnsi(text).match(/\b[A-Z0-9]{4,}-[A-Z0-9]{4,}(?=\s)/)?.[0]
}

export type RefreshEntry = { time: string; scope: string; message: string; alert: boolean }

export function parseRefreshStatus(text: string): RefreshEntry[] | null {
  const matches = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.match(/^(\S+)\s+(\S+)\s+(.*)$/))
  if (matches.some((match) => match === null || Number.isNaN(Date.parse(match[1])))) return null
  return (matches as RegExpMatchArray[]).map(([, time, scope, message]) => ({ time, scope, message, alert: /FAILED|REBOOT NEEDED|ACTION NEEDED/.test(message) }))
}

const tailscaleStatusSchema = z.object({ BackendState: z.string(), Self: z.object({ DNSName: z.string() }) })

export type TailscaleStatus = { backendState: string; dnsName: string | null }

export function parseTailscaleStatus(json: string): TailscaleStatus {
  const status = tailscaleStatusSchema.parse(JSON.parse(json))
  const dnsName = status.Self.DNSName.replace(/\.$/, "")
  return { backendState: status.BackendState, dnsName: dnsName === "" ? null : dnsName }
}

const tailscaleNodeSchema = z.object({ BackendState: z.string(), Self: z.object({ ID: z.string() }).optional() })

const NEVER_JOINED = new Set(["NoState", "NeedsLogin"])

export function parseTailscaleNode(json: string): string | null {
  const status = tailscaleNodeSchema.parse(JSON.parse(json))
  if (status.Self?.ID) return status.Self.ID
  if (NEVER_JOINED.has(status.BackendState)) return null
  throw new Error(`tailscale is ${status.BackendState} but reports no node ID: ${json.trim().slice(0, 200)}`)
}

const tailscaledStateSchema = z.record(z.string(), z.string())
const knownProfilesSchema = z.record(z.string(), z.unknown())

// the state holds the node's private keys: no part of it may reach an error message, a log or the job history
export function tailscaleProfileSaved(state: string): boolean {
  let profiles: string | undefined
  try {
    profiles = tailscaledStateSchema.parse(JSON.parse(state))["_profiles"]
  } catch {
    throw new Error("tailscaled.state is not a JSON object of encoded values")
  }
  if (profiles === undefined) return false
  try {
    return Object.keys(knownProfilesSchema.parse(JSON.parse(atob(profiles)))).length > 0
  } catch {
    throw new Error("_profiles of tailscaled.state is not an encoded JSON object")
  }
}

const claudeAuthSchema = z.object({ loggedIn: z.boolean(), authMethod: z.string() })

export function parseClaudeAuthMethod(json: string): string {
  return claudeAuthSchema.parse(JSON.parse(json)).authMethod
}

export type RemoteControlState = { state: "off" | "active" | "registering" | "failing" | "starting" | "stopping" | "broken"; installed: boolean; restarts: number; log: string }

const BROKEN_LOAD_STATES = new Set(["bad-setting", "error", "masked"])

export function parseRemoteControlState(output: string): RemoteControlState {
  const [properties, readiness, ...log] = output.split("\n---\n")
  const fields = new Map(properties.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]))
  const [load, active, sub, restarts] = ["LoadState", "ActiveState", "SubState", "NRestarts"].map((key) => fields.get(key))
  const ready = readiness?.trim()
  const parsed = { installed: true, restarts: Number(restarts), log: log.join("\n---\n").trim() }
  if ((ready !== "ready" && ready !== "waiting") || !Number.isSafeInteger(parsed.restarts)) throw new Error(`unexpected remote control state: ${output.trim()}`)
  if (load === "not-found") return { ...parsed, state: "off", installed: false }
  if (load !== undefined && BROKEN_LOAD_STATES.has(load)) return { ...parsed, state: "broken" }
  if (load !== "loaded") throw new Error(`unexpected remote control state: ${properties.trim()}`)
  if (active === "active" && sub === "running") return { ...parsed, state: ready === "ready" ? "active" : "registering" }
  if (active === "failed" || (active === "activating" && sub === "auto-restart")) return { ...parsed, state: "failing" }
  if (active === "inactive") return { ...parsed, state: "off" }
  if (active === "activating" || active === "reloading") return { ...parsed, state: "starting" }
  if (active === "deactivating") return { ...parsed, state: "stopping" }
  throw new Error(`unexpected remote control state: ${properties.trim()}`)
}

export type BrowserState = "on" | "starting" | "failing" | "off" | "stopping" | "mismatch"

export function parseBrowserState(output: string): BrowserState {
  const units = output.trim().split(/\n\s*\n/).map((block) => new Map(block.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])))
  if (units.length !== BROWSER_UNITS.length) throw new Error(`unexpected agent browser state: ${output.trim()}`)
  const enablement = units.map((unit) => unit.get("UnitFileState"))
  const activity = units.map((unit) => unit.get("ActiveState"))
  if (enablement.every((state) => state === "disabled")) return activity.every((state) => state === "inactive" || state === "failed") ? "off" : "stopping"
  if (enablement.every((state) => state === "enabled")) {
    if (activity.every((state) => state === "active")) return "on"
    if (activity.some((state) => state === "activating" || state === "reloading")) return "starting"
    return "failing"
  }
  if (enablement.every((state) => state === "enabled" || state === "disabled")) return "mismatch"
  throw new Error(`unexpected agent browser state: ${output.trim()}`)
}

const toolVersionsSchema = z.object({ generated: z.iso.datetime(), tools: z.array(z.object({ name: z.string().min(1), version: z.string().min(1) })) })

export type ToolVersions = z.infer<typeof toolVersionsSchema>

export function parseToolVersions(json: string): ToolVersions {
  return toolVersionsSchema.parse(JSON.parse(json))
}

const agentSessionSchema = z.object({ session: z.string(), pid: z.number(), state: z.enum(["active", "background", "terminals"]), reason: z.string() })
const agentStatusSchema = z.object({
  busy: z.boolean().nullable(),
  error: z.string().nullable(),
  agents: z.object({ claude: z.object({ busy: z.boolean(), sessions: z.array(agentSessionSchema) }), codex: z.object({ busy: z.boolean(), sessions: z.array(agentSessionSchema) }) }),
})

export type AgentActivity = { state: "idle" } | { state: "busy"; agents: string; activity: "active" | "background" | "terminals" } | { state: "broken"; error: string }

const exitCodesSchema = z.object({
  failure: z.number().int(),
  usage: z.number().int(),
  tracking_broken: z.number().int(),
  lock_busy: z.number().int(),
  agent_busy: z.number().int(),
  agent_status: z.object({ busy: z.number().int(), idle: z.number().int(), broken: z.number().int() }),
})

export type WorkerExitCodes = z.infer<typeof exitCodesSchema>

export function parseWorkerExitCodes(json: string): WorkerExitCodes {
  return exitCodesSchema.parse(JSON.parse(json))
}

function activityOf(status: z.infer<typeof agentStatusSchema>, report: string): AgentActivity {
  if (status.error !== null) return { state: "broken", error: status.error }
  if (!status.busy) return { state: "idle" }
  const busy = (["claude", "codex"] as const).filter((agent) => status.agents[agent].busy)
  const first = status.agents[busy[0]]?.sessions[0]
  if (!first) throw new Error(`worker agent-status reports busy without a session: ${report}`)
  return { state: "busy", agents: busy.join(", "), activity: first.state }
}

export function parseAgentActivity(codes: WorkerExitCodes["agent_status"], exitCode: number, stdout: string): AgentActivity {
  if (exitCode !== codes.idle && exitCode !== codes.busy && exitCode !== codes.broken) return { state: "broken", error: `worker agent-status exited with ${exitCode}: ${stdout.trim().slice(-500)}` }
  const report = stdout.trim()
  const status = agentStatusSchema.parse(JSON.parse(report))
  const activity = activityOf(status, report)
  const expected = exitCode === codes.idle ? "idle" : exitCode === codes.busy ? "busy" : "broken"
  if (activity.state !== expected) throw new Error(`worker agent-status exit ${exitCode} contradicts its report: ${report}`)
  return activity
}

const AGENT_REPORT = /: (\{"busy": ?.*\})$/gm

export function agentRefusal(output: string): AgentActivity {
  const report = [...stripAnsi(output).matchAll(AGENT_REPORT)].at(-1)?.[1]
  if (report === undefined) throw new Error(`no worker agent-status report in the refusal: ${output.trim().slice(-500)}`)
  return activityOf(agentStatusSchema.parse(JSON.parse(report)), report)
}
