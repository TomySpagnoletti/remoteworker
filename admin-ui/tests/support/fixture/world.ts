import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { CLIS, INSTRUCTION_FILES, projectHostname, REPO_CONFIG_KEY, REPO_PATH_FILE, TAILSCALE_HOSTNAME_KEY, TOOL_VERSIONS_PATH, VNC_PASSWORD_PATH, WORKER_STATE_KEY, type Cli } from "@/lib/worker/commands"
import { generateHost, type HostState } from "./generate"
import { FIXTURE_HOST, FIXTURE_PREFIX, FIXTURE_TAILNET, inRootfs, instanceDir, rootfs } from "./paths"

export type BrowserFixture = "on" | "off" | "failing"

export type ProjectFixture = {
  name: string
  repo: string
  hostname: string
  status: "Running" | "Stopped" | "Starting" | "Bogus"
  deleting?: boolean
  tailscale: boolean
  reportedName?: string
  browser: BrowserFixture
  agents: { claude: boolean; codex: boolean }
  happierPaired: boolean
  remoteControl: boolean
  cli: Record<Cli, boolean>
  execDelayMs?: number
  readDelayMs?: number
  unreadable?: string[]
  instanceUnreadable?: boolean
}

export const LONG_NAME = "a-project-name-of-fifty-eight-characters-to-check-layout-x"

const everything = (on: boolean) => Object.fromEntries(CLIS.map((cli) => [cli, on])) as Record<Cli, boolean>

export const PROJECTS: ProjectFixture[] = [
  { name: "alpha", repo: "octocat/alpha", hostname: projectHostname(FIXTURE_PREFIX, "alpha"), status: "Running", tailscale: true, browser: "on", agents: { claude: true, codex: true }, happierPaired: true, remoteControl: true, cli: everything(true) },
  { name: LONG_NAME, repo: `octocat/${LONG_NAME}`, hostname: projectHostname(FIXTURE_PREFIX, LONG_NAME), status: "Running", tailscale: true, browser: "off", agents: { claude: false, codex: false }, happierPaired: false, remoteControl: false, cli: everything(false) },
  { name: "beta", repo: "octocat/beta", hostname: projectHostname(FIXTURE_PREFIX, "beta"), status: "Stopped", tailscale: false, browser: "off", agents: { claude: false, codex: false }, happierPaired: false, remoteControl: false, cli: everything(false) },
]

export const VNC_FIXTURE_PASSWORD = "Fixture4"

const write = (path: string, content: string | Buffer, mode?: number) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, mode === undefined ? undefined : { mode })
}

export function tailscaleName(project: string): string {
  return `${PROJECTS.find((fixture) => fixture.name === project)!.hostname}.${FIXTURE_TAILNET}`
}

export function readProject(name: string): ProjectFixture {
  return JSON.parse(readFileSync(`${instanceDir(name)}/state.json`, "utf8")) as ProjectFixture
}

const requestLog = (name: string) => `${instanceDir(name)}/requests.log`

export function recordRequest(name: string, line: string): void {
  appendFileSync(requestLog(name), `${line}\n`)
}

export function takeRequests(name: string): string[] {
  const lines = existsSync(requestLog(name)) ? readFileSync(requestLog(name), "utf8").split("\n").filter(Boolean) : []
  rmSync(requestLog(name), { force: true })
  return lines
}

export function updateProject(name: string, change: Partial<ProjectFixture>): void {
  const state = `${instanceDir(name)}/state.json`
  writeFileSync(`${state}.next`, JSON.stringify({ ...readProject(name), ...change }))
  renameSync(`${state}.next`, state)
}

export function instanceOf(project: ProjectFixture) {
  const config: Record<string, string> = { [REPO_CONFIG_KEY]: project.repo, [TAILSCALE_HOSTNAME_KEY]: project.hostname, "limits.memory": "24GiB" }
  if (project.deleting) config[WORKER_STATE_KEY] = "deleting"
  return { name: project.name, status: project.status, profiles: ["default", "project"], config, expanded_config: config }
}

function writeProject(project: ProjectFixture, now: Date) {
  write(`${instanceDir(project.name)}/state.json`, JSON.stringify(project))
  mkdirSync(rootfs(project.name), { recursive: true })
  const at = (path: string) => inRootfs(project.name, path)
  const repo = `/home/dev/src/${project.repo.split("/")[1]}`
  write(at(REPO_PATH_FILE), `${repo}\n`)
  write(at(`${repo}/README.md`), `# ${project.name}\n`)
  write(at(`${repo}/package.json`), "{}\n")
  write(at(`${repo}/logo.png`), Buffer.alloc(48_213))
  write(at(`${repo}/data-export-with-a-very-long-file-name-for-wrapping-checks.sql.gz`), Buffer.alloc(7_340_032))
  for (const folder of ["docs", "src/components", "node_modules"]) mkdirSync(at(`${repo}/${folder}`), { recursive: true })
  symlinkSync("README.md", at(`${repo}/LISEZMOI.md`))
  symlinkSync("../missing", at(`${repo}/broken-link`))
  symlinkSync("loop", at(`${repo}/loop`))
  write(at(INSTRUCTION_FILES.claude), "# Global instructions for Claude Code\n\nAnswer in French.\n")
  write(at(INSTRUCTION_FILES.codex), "# Global instructions for Codex\n")
  write(at(VNC_PASSWORD_PATH), VNC_FIXTURE_PASSWORD, 0o600)
  write(at(TOOL_VERSIONS_PATH), JSON.stringify({ generated: now.toISOString(), tools: [{ name: "claude", version: "2.4.1" }, { name: "codex", version: "0.150.0" }, { name: "playwright", version: "1.63.0" }] }))
  for (const tool of ["bash", "git", "node", "python3"]) write(at(`/usr/bin/${tool}`), Buffer.alloc(1024))
  for (const folder of ["/etc", "/opt", "/root", "/tmp", "/var/log"]) mkdirSync(at(folder), { recursive: true })
  symlinkSync("usr/bin", at("/bin"))
}

export function writeHost(state: HostState = "fresh", now = new Date()): void {
  generateHost(FIXTURE_HOST, state, PROJECTS, now)
}

export function writeWorld(now = new Date()): void {
  writeHost("fresh", now)
  for (const project of PROJECTS) writeProject(project, now)
}
