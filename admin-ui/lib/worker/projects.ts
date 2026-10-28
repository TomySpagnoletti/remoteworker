import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import type { IncusClient, IncusInstance } from "@/lib/incus/client"
import { browserState, CLI_STATUS, CLIS, compareAndWrite, CONTENT_INCOMPLETE_EXIT, FILE_CHANGED_EXIT, FILE_NOT_REGULAR_EXIT, LOCK_NOT_REGULAR_EXIT, MISSING_FILE_BASE, type Cli, INSTRUCTION_FILES, PROJECT_PROFILES, type InstructionAgent, claudeStatus, codexStatus, happierServiceState, happierStatus, PROBE_DEADLINE_MS, remoteControlState, REPO_CONFIG_KEY, REPO_PATH_FILE, repoOf, tailscaleHostnameOf, tailscaleStatus, TOOL_VERSIONS_PATH, VNC_PASSWORD, VNC_PASSWORD_PATH, WORKER_STATE_KEY, SOURCE_DIR } from "@/lib/worker/commands"
import { parseBrowserState, parseCliStatus, type CliState, type BrowserState, parseToolVersions, type ToolVersions, parseClaudeAuthMethod, parseHappierService, parseHappierStatus, parseRefreshStatus, parseRemoteControlState, parseTailscaleStatus, type HappierStatus, type RefreshEntry, type RemoteControlState } from "@/lib/worker/parse"
import { errorMessage } from "@/lib/settled"
import type { TailnetDomain } from "@/lib/site"
import { nextOrder } from "@/lib/worker/order"
import type { Order } from "@/lib/write-order"

export type TailscaleName = { name: string | null; expected: string } | { error: string }

export type VncHost = { host: string } | { unavailable: "noHost" | "nameDrift" } | { unavailable: "nameUnreadable"; message: string }

export function vncHost(tailscale: TailscaleName | undefined): VncHost {
  if (tailscale && "error" in tailscale) return { unavailable: "nameUnreadable", message: tailscale.error }
  if (!tailscale || tailscale.name === null) return { unavailable: "noHost" }
  return tailscale.name === tailscale.expected ? { host: tailscale.expected } : { unavailable: "nameDrift" }
}

export type ProjectSummary = {
  name: string
  status: string
  tailscale: TailscaleName
  repo: string
}

export type AgentStatus = { claude: AgentState; codex: AgentState }

const TAILSCALE_NAME_MAX_AGE_MS = 60_000

const store = globalThis as typeof globalThis & { tailscaleNames?: Map<string, { at: number; value: TailscaleName }> }
const tailscaleNames = (store.tailscaleNames ??= new Map())

export function expectedTailscaleName(instance: IncusInstance, tailnetDomain: string): string {
  return `${tailscaleHostnameOf(instance)}.${tailnetDomain}`
}

export async function tailscaleName(client: IncusClient, instance: IncusInstance, tailnetDomain: string): Promise<TailscaleName> {
  try {
    const expected = expectedTailscaleName(instance, tailnetDomain)
    const result = await client.run(instance.name, tailscaleStatus, { deadline: { ms: PROBE_DEADLINE_MS, label: "tailscale status" } })
    if (result.exitCode !== 0) throw new Error(`tailscale status exited with ${result.exitCode}: ${result.stderr.trim()}`)
    const status = parseTailscaleStatus(result.stdout)
    if (status.backendState !== "Running") return { name: null, expected }
    if (!status.dnsName) throw new Error("tailscale is running but gives this node no name")
    const value = { name: status.dnsName, expected }
    tailscaleNames.set(instance.name, { at: Date.now(), value })
    return value
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export function isProject(instance: IncusInstance): boolean {
  return instance.config[REPO_CONFIG_KEY] !== undefined
}

export function summarize(instance: IncusInstance, tailscale: TailscaleName): ProjectSummary {
  return {
    name: instance.name,
    status: instance.config[WORKER_STATE_KEY] === "deleting" ? "Deleting" : instance.status,
    tailscale,
    repo: repoOf(instance),
  }
}

function recentTailscaleName(client: IncusClient, instance: IncusInstance, tailnetDomain: string, expected: string): Promise<TailscaleName> {
  const cached = tailscaleNames.get(instance.name)
  const current = cached && Date.now() - cached.at < TAILSCALE_NAME_MAX_AGE_MS && "expected" in cached.value && cached.value.expected === expected
  return current ? Promise.resolve(cached.value) : tailscaleName(client, instance, tailnetDomain)
}

async function observe(client: IncusClient, instance: IncusInstance, tailnet: TailnetDomain, recent: boolean): Promise<TailscaleName> {
  if ("error" in tailnet) return { error: tailnet.error }
  const tailnetDomain = tailnet.domain
  let expected: string
  try {
    expected = expectedTailscaleName(instance, tailnetDomain)
  } catch (error) {
    return { error: errorMessage(error) }
  }
  if (instance.config[WORKER_STATE_KEY] === "deleting" || instance.status !== "Running") return { name: null, expected }
  return recent ? recentTailscaleName(client, instance, tailnetDomain, expected) : tailscaleName(client, instance, tailnetDomain)
}

export async function listProjects(client: IncusClient, tailnetDomain: TailnetDomain): Promise<ProjectSummary[]> {
  const instances = (await client.listInstances()).filter(isProject).sort((a, b) => a.name.localeCompare(b.name))
  const names = await Promise.all(instances.map((instance) => observe(client, instance, tailnetDomain, true)))
  return instances.map((instance, index) => summarize(instance, names[index]))
}

export async function getProject(client: IncusClient, name: string, tailnetDomain: TailnetDomain): Promise<ProjectSummary | null> {
  const instance = await client.getInstance(name)
  if (!instance || !isProject(instance)) return null
  return summarize(instance, await observe(client, instance, tailnetDomain, false))
}

export type AgentState = boolean | { error: string }

export type HappierState = ({ installed: boolean; active: boolean } & HappierStatus) | { error: string }

export async function happierState(client: IncusClient, name: string): Promise<HappierState> {
  try {
    const [status, service] = await Promise.all([client.run(name, happierStatus, { deadline: { ms: PROBE_DEADLINE_MS, label: "Happier status" } }), client.run(name, happierServiceState, { deadline: { ms: PROBE_DEADLINE_MS, label: "Happier service state" } })])
    if (status.exitCode !== 0) throw new Error(`happier status exited with ${status.exitCode}: ${status.stderr.trim()}`)
    return { ...parseHappierService(service.stdout), ...parseHappierStatus(status.stdout) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export type RemoteControlStatus = (RemoteControlState & { authMethod?: string }) | { error: string }

export async function remoteControlStatus(client: IncusClient, name: string): Promise<RemoteControlStatus> {
  try {
    const result = await client.run(name, remoteControlState, { deadline: { ms: PROBE_DEADLINE_MS, label: "Remote Control state" } })
    if (result.exitCode !== 0) throw new Error(`remote control state exited with ${result.exitCode}: ${result.stderr.trim()}`)
    const state = parseRemoteControlState(result.stdout)
    if (state.state !== "failing") return state
    return { ...state, authMethod: parseClaudeAuthMethod((await client.run(name, claudeStatus, { deadline: { ms: PROBE_DEADLINE_MS, label: "Claude Code login check" } })).stdout) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export async function readRepoPath(client: IncusClient, name: string): Promise<string | null> {
  const content = await client.readFile(name, REPO_PATH_FILE)
  if (content === null) return null
  const path = content.replace(/\n$/, "")
  if (!path.startsWith(`${SOURCE_DIR}/`) || !/^[^/\n]+$/.test(path.slice(SOURCE_DIR.length + 1))) throw new Error(`${REPO_PATH_FILE} does not name a repository directory: ${path}`)
  return path
}

export function happierReady(state: HappierState, relay: string): boolean {
  return !("error" in state) && state.installed && state.active && state.authenticated && state.relay === relay && state.daemonRelay === relay
}

export async function agentStatus(client: IncusClient, name: string): Promise<AgentStatus> {
  const probe = async (command: typeof claudeStatus, label: string): Promise<AgentState> => {
    try {
      return (await client.run(name, command, { deadline: { ms: PROBE_DEADLINE_MS, label } })).exitCode === 0
    } catch (error) {
      return { error: errorMessage(error) }
    }
  }
  const [claude, codex] = await Promise.all([probe(claudeStatus, "Claude Code login check"), probe(codexStatus, "Codex login check")])
  return { claude, codex }
}

export async function cliStatuses(client: IncusClient, name: string): Promise<Record<Cli, CliState>> {
  const probe = async (cli: Cli): Promise<[Cli, CliState]> => {
    try {
      return [cli, parseCliStatus(cli, await client.run(name, CLI_STATUS[cli], { deadline: { ms: PROBE_DEADLINE_MS, label: `${cli} login check` } }))]
    } catch (error) {
      return [cli, { error: errorMessage(error) }]
    }
  }
  return Object.fromEntries(await Promise.all(CLIS.map(probe))) as Record<Cli, CliState>
}

const BYTE_UNITS: Record<string, number> = { "": 1, B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15, EB: 1e18, KiB: 2 ** 10, MiB: 2 ** 20, GiB: 2 ** 30, TiB: 2 ** 40, PiB: 2 ** 50, EiB: 2 ** 60 }

export function parseIncusBytes(value: string): number {
  const match = /^(\d+(?:\.\d+)?)([A-Za-z]*)$/.exec(value)
  const unit = match ? BYTE_UNITS[match[2]] : undefined
  if (!match || unit === undefined) throw new Error(`not an Incus size in bytes: ${value}`)
  return Number(match[1]) * unit
}

export async function projectLimit(client: IncusClient): Promise<number> {
  const [resources, ...profiles] = await Promise.all([client.projectResources(), ...PROJECT_PROFILES.map((profile) => client.getProfile(profile))])
  const perProject = profiles.reduce<string | undefined>((memory, profile) => profile.config["limits.memory"] ?? memory, undefined)
  if (resources.memory.Limit >= 0 && perProject === undefined) throw new Error(`the Incus project limits memory but none of the profiles ${PROJECT_PROFILES.join(", ")} sets limits.memory`)
  const bounds = [resources.instances.Limit, resources.memory.Limit >= 0 && perProject !== undefined ? Math.floor(resources.memory.Limit / parseIncusBytes(perProject)) : -1].filter((bound) => bound >= 0)
  if (bounds.length === 0) throw new Error("no Incus limit bounds the number of projects")
  return Math.min(...bounds)
}

export type InstructionsVersion = { content: string | null; base: string; order: Order }

export function contentBase(content: Buffer | string | null): string {
  return content === null ? MISSING_FILE_BASE : createHash("sha256").update(content).digest("hex")
}

export async function readInstructionsVersion(client: IncusClient, name: string, agent: InstructionAgent): Promise<InstructionsVersion> {
  const order = nextOrder()
  const bytes = await client.readFileBytes(name, INSTRUCTION_FILES[agent])
  return { content: bytes?.toString("utf8") ?? null, base: contentBase(bytes), order }
}

export async function readInstructions(client: IncusClient, name: string, agent: InstructionAgent): Promise<string | null> {
  return (await readInstructionsVersion(client, name, agent)).content
}

export type InstructionsWrite = "written" | "changed" | "notRegular" | "lockNotRegular" | "incomplete"

export async function writeInstructions(client: IncusClient, name: string, agent: InstructionAgent, content: string, base: string): Promise<InstructionsWrite> {
  const path = INSTRUCTION_FILES[agent]
  const result = await client.run(name, compareAndWrite(path, base, contentBase(content)), { input: content, deadline: { ms: PROBE_DEADLINE_MS, label: `save of ${path}` } })
  if (result.exitCode === FILE_CHANGED_EXIT) return "changed"
  if (result.exitCode === FILE_NOT_REGULAR_EXIT) return "notRegular"
  if (result.exitCode === LOCK_NOT_REGULAR_EXIT) return "lockNotRegular"
  if (result.exitCode === CONTENT_INCOMPLETE_EXIT) return "incomplete"
  if (result.exitCode !== 0) throw new Error(`writing ${path} exited with ${result.exitCode}: ${result.stderr.trim()}`)
  return "written"
}

export type BrowserStatus = { state: BrowserState } | { error: string }

export async function browserStatus(client: IncusClient, name: string): Promise<BrowserStatus> {
  try {
    const result = await client.run(name, browserState, { deadline: { ms: PROBE_DEADLINE_MS, label: "agent browser state" } })
    if (result.exitCode !== 0) throw new Error(`agent browser state exited with ${result.exitCode}: ${result.stderr.trim()}`)
    return { state: parseBrowserState(result.stdout) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export async function readToolVersions(client: IncusClient, name: string): Promise<ToolVersions | null> {
  const json = await client.readFile(name, TOOL_VERSIONS_PATH)
  return json === null ? null : parseToolVersions(json)
}

export async function readVncPassword(client: IncusClient, name: string): Promise<string> {
  const password = await client.readFile(name, VNC_PASSWORD_PATH)
  if (password === null) throw new Error(`${VNC_PASSWORD_PATH} missing in ${name}`)
  if (!VNC_PASSWORD.test(password)) throw new Error(`${VNC_PASSWORD_PATH} does not hold an 8-character VNC password`)
  return password
}

export type RefreshStatus = { entries: RefreshEntry[]; text: string } | { error: "missing" | "unreadable" }

export async function readRefreshStatus(path: string): Promise<RefreshStatus> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { error: "missing" }
    throw error
  }
  const entries = parseRefreshStatus(text)
  return entries === null || entries.length === 0 ? { error: "unreadable" } : { entries, text: text.trimEnd() }
}
