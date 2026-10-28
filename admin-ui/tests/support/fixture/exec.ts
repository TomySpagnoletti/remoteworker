import { createHash } from "node:crypto"
import { linkSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { posix } from "node:path"
import type { ExecResult } from "@/lib/incus/client"
import { adminServiceUrl } from "@/lib/site"
import { BROWSER_UNITS, browserState, CLI_STATUS, CLIS, claudeStatus, compareAndWrite, CONTENT_INCOMPLETE_EXIT, FILE_CHANGED_EXIT, FILE_NOT_REGULAR_EXIT, MISSING_FILE_BASE, codexStatus, happierServiceState, happierStatus, remoteControlState, resolveLinks, tailscaleStatus, type Cli } from "@/lib/worker/commands"
import { happierStatusJson, type StatusFixture } from "../happier-status"
import { FIXTURE_SERVICES } from "../services"
import { FIXTURE_TAILNET, inRootfs, isWithin, rootfs } from "./paths"
import { readProject, tailscaleName, type ProjectFixture } from "./world"

const ok = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "" })
const fail = (exitCode: number, stderr: string, stdout = ""): ExecResult => ({ exitCode, stdout, stderr })
const key = (argv: string[]) => JSON.stringify(argv)
const RELAY = adminServiceUrl(FIXTURE_TAILNET, FIXTURE_SERVICES, "happier")

const LOGGED_OUT: Record<Cli, ExecResult> = {
  gh: fail(1, "You are not logged into any GitHub hosts. To log in, run: gh auth login\n"),
  vercel: fail(1, "> Logged out.\n"),
  supabase: fail(1, "Access token not provided. Supply an access token by running supabase login or setting the SUPABASE_ACCESS_TOKEN environment variable.\n"),
  m365: ok('"Logged out"\n'),
  gws: ok(JSON.stringify({ auth_method: "none" })),
  twg: fail(77, "", JSON.stringify({ ok: false, error: { code: "AUTH_REQUIRED", statusCode: 401, message: "Not signed in. Run twg login." } })),
}

const LOGGED_IN: Record<Cli, ExecResult> = {
  gh: ok("github.com\n  ✓ Logged in to github.com account fixture-user\n"),
  vercel: ok("fixture-user\n"),
  supabase: ok("fixture-user\n"),
  m365: ok(JSON.stringify({ connectedAs: "fixture-user@example.test" })),
  gws: ok(JSON.stringify({ auth_method: "oauth2", token_valid: true })),
  twg: ok(JSON.stringify({ ok: true, user: { name: "fixture-user" } })),
}

function browserUnits(state: ProjectFixture["browser"]): string {
  const [file, active] = state === "on" ? ["enabled", "active"] : state === "failing" ? ["enabled", "failed"] : ["disabled", "inactive"]
  return BROWSER_UNITS.map(() => `UnitFileState=${file}\nActiveState=${active}\n`).join("\n")
}

const PROBES: Record<string, (project: ProjectFixture) => ExecResult> = {
  [key(tailscaleStatus.argv)]: (project) => ok(JSON.stringify(project.tailscale ? { BackendState: "Running", Self: { ID: `n${project.name}`, DNSName: `${project.reportedName ?? tailscaleName(project.name)}.` } } : { BackendState: "NeedsLogin", Self: { ID: "", DNSName: "" } })),
  [key(claudeStatus.argv)]: (project) => (project.agents.claude ? ok(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })) : fail(1, "", JSON.stringify({ loggedIn: false, authMethod: "none" }))),
  [key(codexStatus.argv)]: (project) => (project.agents.codex ? ok("Logged in using ChatGPT\n") : fail(1, "Not logged in\n")),
  [key(happierStatus.argv)]: (project) => {
    const status: StatusFixture = project.happierPaired ? { relay: RELAY, credentials: true, running: true, serviceManaged: true, startupRelays: [RELAY] } : { relay: RELAY }
    return ok(happierStatusJson(status))
  },
  [key(happierServiceState.argv)]: (project) => ok(project.happierPaired ? "enabled\nactive\n" : "not-found\ninactive\n"),
  [key(remoteControlState.argv)]: (project) => ok(project.remoteControl ? "LoadState=loaded\nActiveState=active\nSubState=running\nNRestarts=0\nExecMainStartTimestamp=@1759700000\n---\nready\n---\nEnvironment ID: env_fixture\n" : "LoadState=not-found\nActiveState=inactive\nSubState=dead\nNRestarts=0\nExecMainStartTimestamp=\n---\nwaiting\n---\n"),
  [key(browserState.argv)]: (project) => ok(browserUnits(project.browser)),
  ...Object.fromEntries(CLIS.map((cli) => [key(CLI_STATUS[cli].argv), (project: ProjectFixture) => (project.cli[cli] ? LOGGED_IN[cli] : LOGGED_OUT[cli])])),
}

function resolveInRootfs(name: string, path: string): [string, string] {
  const root = realpathSync(rootfs(name))
  const host = inRootfs(name, path)
  try {
    const real = realpathSync(host)
    if (!isWithin(root, real)) throw new Error(`fixture Incus: ${path} resolves outside the root of ${name}`)
    return [statSync(real).isDirectory() ? "directory" : "file", real.slice(root.length) || "/"]
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ELOOP") return ["cycle", path]
    if (code === "ENOENT") return ["missing", posix.resolve(posix.dirname(path), readlinkSync(host, "utf8"))]
    throw error
  }
}

const kind = (path: string) => lstatSync(path, { throwIfNoEntry: false })

const COMPARE_AND_WRITE = compareAndWrite("", "", "").argv.slice(0, -3)

function compareAndWriteInRootfs(name: string, path: string, base: string, written: string, content: Buffer): ExecResult {
  const host = inRootfs(name, path)
  const existing = kind(host)
  if (existing && !existing.isFile()) return fail(FILE_NOT_REGULAR_EXIT, "")
  const current = existing ? createHash("sha256").update(readFileSync(host)).digest("hex") : MISSING_FILE_BASE
  if (current !== base) return fail(FILE_CHANGED_EXIT, "")
  if (createHash("sha256").update(content).digest("hex") !== written) return fail(CONTENT_INCOMPLETE_EXIT, "")
  mkdirSync(posix.dirname(host), { recursive: true })
  writeFileSync(host, content)
  return ok("")
}

function linkInRootfs(name: string, source: string, target: string): ExecResult {
  const [from, to] = [inRootfs(name, source), inRootfs(name, target)]
  if (kind(to)) return fail(1, `ln: failed to create hard link '${target}': File exists\n`)
  if (!kind(from)?.isFile()) return fail(1, `fixture Incus: ln of ${source}, not a regular file, is not emulated\n`)
  linkSync(from, to)
  return ok("")
}

function contained(run: () => ExecResult): ExecResult {
  try {
    return run()
  } catch (error) {
    return fail(1, `${(error as Error).message}\n`)
  }
}

export function runFixture(name: string, argv: string[], stdin: Buffer): ExecResult {
  const probe = PROBES[key(argv)]
  if (probe) return probe(readProject(name))
  if (argv.length === COMPARE_AND_WRITE.length + 3 && COMPARE_AND_WRITE.every((value, index) => argv[index] === value)) return contained(() => compareAndWriteInRootfs(name, argv.at(-3)!, argv.at(-2)!, argv.at(-1)!, stdin))
  if (argv[2] === resolveLinks([]).argv[2]) return contained(() => ok(argv.slice(4).map((path) => [path, ...resolveInRootfs(name, path)].join("\0") + "\0").join("")))
  if (argv[0] === "findmnt") return ok("/\n")
  if (argv[0] === "ln" && argv[1] === "-T" && argv[2] === "--" && argv.length === 5) return contained(() => linkInRootfs(name, argv[3], argv[4]))
  return fail(127, `fixture Incus: ${argv.join(" ")} is not emulated\n`)
}
