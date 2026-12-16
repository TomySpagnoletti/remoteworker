import type { ExecCommand, IncusInstance } from "@/lib/incus/client"
import { TAILSCALE_LABEL_MAX } from "@/lib/project-name"
import { built } from "@/lib/built"

export const PROJECT_PROFILES = ["default", "project"]
export const REPO_CONFIG_KEY = "user.repo"
export const WORKER_STATE_KEY = "user.worker-state"
export const DEV_HOME = built(process.env.WORKER_DEV_HOME, "WORKER_DEV_HOME", "worker")
export const INSTRUCTION_FILES = { claude: `${DEV_HOME}/.claude/CLAUDE.md`, codex: `${DEV_HOME}/.codex/AGENTS.md` } as const

export type InstructionAgent = keyof typeof INSTRUCTION_FILES
export const LOGIN_TIMEOUT_SECONDS = 900

export function asDev(argv: string[]): ExecCommand {
  return { argv: ["sudo", "-H", "-u", "dev", "bash", "-c", '. "$HOME/.bashrc"; exec "$@"', "bash", ...argv], cwd: DEV_HOME }
}

export const workerExitCodes: ExecCommand = { argv: ["worker", "exit-codes"] }
export const agentActivity: ExecCommand = { argv: ["worker", "agent-status"] }
export const updateAgents: ExecCommand = { argv: ["timeout", "-k", "60", "1800", "worker", "update", "agents"] }
export const FULL_UPDATE_TIMEOUT_SECONDS = 2400
export const fullUpdate: ExecCommand = { argv: ["timeout", "-k", "60", String(FULL_UPDATE_TIMEOUT_SECONDS), "worker", "update", "project"] }

export type BrowserAction = "on" | "off" | "reset"

export function workerBrowser(action: BrowserAction): ExecCommand {
  return { argv: ["timeout", "-k", "10", "900", "worker", "browser", action] }
}

export const WORKER_NOTICE = /^worker-notice: (.+)$/gm
export const WORKER_ERROR = /^worker: (.+)$/gm

export const waitBooted: ExecCommand = { argv: ["timeout", "60", "sh", "-c", 'until state=$(systemctl is-system-running --wait 2>/dev/null); [ -n "$state" ]; do sleep 1; done; echo "$state"'] }

export const waitTailscaled: ExecCommand = { argv: ["timeout", "60", "sh", "-c", "until systemctl is-active --quiet tailscaled; do sleep 1; done"] }

export const tailscaleStatus: ExecCommand = { argv: ["tailscale", "status", "--json", "--peers=false"] }

export const JOB_SLICE_PARENT = "adminui"
const JOB_STOP_SECONDS = 5

export function jobSlice(jobId: string): string {
  return `${JOB_SLICE_PARENT}-${jobId.replaceAll("-", "")}.slice`
}

export function inJobSlice(slice: string, command: ExecCommand): ExecCommand {
  return { argv: ["systemd-run", "--scope", "--quiet", "--collect", `--slice=${slice}`, "-p", `TimeoutStopSec=${JOB_STOP_SECONDS}`, "--", ...command.argv], cwd: command.cwd }
}

export function stopJobSlice(slice: string): ExecCommand {
  return { argv: ["timeout", "60", "sh", "-c", 'systemctl stop "$1" 2>/dev/null; cg="/sys/fs/cgroup/$2.slice/$1"; [ ! -d "$cg" ] || [ -z "$(find "$cg" -name cgroup.procs -exec cat {} +)" ]', "sh", slice, JOB_SLICE_PARENT] }
}

export const TAILSCALE_HOSTNAME_KEY = "user.tailscale-hostname"
export const TAILSCALE_NODE_KEY = "user.tailscale-node-id"
export const WORKER_TAG = "tag:worker"
export const TAILSCALE_STATE_FILE = "/var/lib/tailscale/tailscaled.state"

const TAILSCALE_HOSTNAME = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,${TAILSCALE_LABEL_MAX - 2}}[a-z0-9])?$`)

export function projectHostname(prefix: string, project: string): string {
  return `${prefix}${project}`
}

export function tailscaleHostnameOf(instance: IncusInstance): string {
  const hostname = instance.config[TAILSCALE_HOSTNAME_KEY]
  if (hostname === undefined) throw new Error(`${instance.name} has no ${TAILSCALE_HOSTNAME_KEY}`)
  if (!TAILSCALE_HOSTNAME.test(hostname)) throw new Error(`${instance.name} has an invalid ${TAILSCALE_HOSTNAME_KEY}: ${hostname}`)
  return hostname
}

export const TAILSCALE_UP_TIMEOUT_SECONDS = 120

export function tailscaleUp(hostname: string): ExecCommand {
  // `cat |`: tailscale reopens /dev/stdin, and the pipe incus exec hands over belongs to an uid unmapped in the container (Permission denied)
  return { argv: ["timeout", String(TAILSCALE_UP_TIMEOUT_SECONDS), "sh", "-c", `cat | tailscale up --hostname "$1" --advertise-tags=${WORKER_TAG} --operator=dev --auth-key=file:/dev/stdin`, "sh", hostname] }
}


export type AccountLogout = { loggedIn: ExecCommand; logout: ExecCommand }

export const ACCOUNT_LOGOUTS = {
  logoutClaude: { loggedIn: asDev(["claude", "auth", "status"]), logout: asDev(["timeout", "60", "claude", "auth", "logout"]) },
  logoutCodex: { loggedIn: asDev(["codex", "login", "status"]), logout: asDev(["timeout", "60", "codex", "logout"]) },
  logoutHappier: {
    loggedIn: asDev(["sh", "-c", `timeout 30 happier auth status --json | jq -e 'if .ok == true then true elif .error.code == "not_authenticated" then false else error("unexpected happier auth status") end' >/dev/null`]),
    logout: asDev(["timeout", "60", "happier", "auth", "logout"]),
  },
  logoutGithub: { loggedIn: asDev(["sh", "-c", "gh auth token --hostname github.com >/dev/null"]), logout: asDev(["timeout", "60", "gh", "auth", "logout", "--hostname", "github.com"]) },
  logoutVercel: { loggedIn: asDev(["sh", "-c", 'f="$HOME/.local/share/com.vercel.cli/auth.json"; [ -e "$f" ] || exit 1; jq -e \'.token | type == "string"\' "$f" >/dev/null']), logout: asDev(["timeout", "60", "vercel", "logout"]) },
  // supabase logout prints "You were not logged in" even when it has just removed the token file: only the file tells
  logoutSupabase: { loggedIn: asDev(["sh", "-c", '[ -e "$HOME/.supabase/access-token" ]']), logout: asDev(["timeout", "60", "supabase", "logout", "--yes"]) },
  // twg logout revokes the OAuth refresh and access tokens at Atlassian, then clears them; a failed revocation is only a warning in its JSON output, never its exit code
  logoutTwg: {
    loggedIn: asDev(["sh", "-c", `timeout 30 twg auth storage status -o json | jq -e '.data.authority != "none"' >/dev/null`]),
    logout: asDev(["sh", "-c", `timeout 60 twg logout -o json | jq -e '.success == true and ([.warnings[] | select(startswith("Could not revoke"))] | length) == 0' >/dev/null`]),
  },
} as const satisfies Record<string, AccountLogout>

export const hostKey: ExecCommand = { argv: ["sh", "-c", "ssh-keygen -A >/dev/null; cat /etc/ssh/ssh_host_ed25519_key.pub"] }

export const ghAuthStatus = asDev(["gh", "auth", "status"])
export const ghAuthLogin = asDev(["timeout", "60", "gh", "auth", "login", "--with-token"])
export const ghSetupGit = asDev(["gh", "auth", "setup-git"])

export const SOURCE_DIR = `${DEV_HOME}/src`

export const PROBE_DEADLINE_MS = 10_000

export function repoDirectory(repo: string): string {
  return `${SOURCE_DIR}/${repo.split("/")[1]}`
}

export const createSourceDir = asDev(["mkdir", "-p", SOURCE_DIR])

export function repoPresent(repo: string): ExecCommand {
  return { argv: ["test", "-d", `${repoDirectory(repo)}/.git`] }
}

export function ghClone(repo: string): ExecCommand {
  return asDev(["timeout", "1800", "gh", "repo", "clone", repo, repoDirectory(repo)])
}

export const claudeStatus = asDev(["claude", "auth", "status"])
export const codexStatus = asDev(["codex", "login", "status"])
export const claudeLogin = asDev(["timeout", String(LOGIN_TIMEOUT_SECONDS), "claude", "auth", "login"])
export const codexLogin = asDev(["timeout", String(LOGIN_TIMEOUT_SECONDS), "codex", "login", "--device-auth"])

export const HAPPIER_PAIRING_SECONDS = 900
const HAPPIER_UNIT = built(process.env.WORKER_HAPPIER_UNIT, "WORKER_HAPPIER_UNIT", "worker")

export const happierPair = asDev(["timeout", String(HAPPIER_PAIRING_SECONDS + 60), "bash", "-c", `happier auth login --no-open --method mobile --wait-timeout ${HAPPIER_PAIRING_SECONDS} && happier service install --yes`])

export const happierStatus = asDev(["happier", "status", "--json"])

export const CLIS = ["gh", "vercel", "supabase", "m365", "gws", "twg"] as const

export type Cli = (typeof CLIS)[number]

export const CLI_STATUS: Record<Cli, ExecCommand> = {
  gh: asDev(["gh", "auth", "status", "--hostname", "github.com"]),
  vercel: asDev(["vercel", "whoami"]),
  supabase: asDev(["supabase", "whoami"]),
  m365: asDev(["m365", "status", "--output", "json"]),
  gws: asDev(["gws", "auth", "status"]),
  twg: asDev(["twg", "whoami", "-o", "json"]),
}

export const vercelLogin = asDev(["timeout", String(LOGIN_TIMEOUT_SECONDS), "vercel", "login"])
export const supabaseLogin = asDev(["timeout", "60", "bash", "-c", 'IFS= read -r token && SUPABASE_ACCESS_TOKEN="$token" supabase whoami >/dev/null && printf "%s\\n" "$token" | supabase login --no-browser'])
export const twgLogin: ExecCommand = { argv: ["timeout", String(LOGIN_TIMEOUT_SECONDS), "worker", "login", "twg"] }
export const gwsLogin = asDev(["timeout", String(LOGIN_TIMEOUT_SECONDS), "gws", "auth", "login"])
export const GWS_CLIENT_FILE = `${DEV_HOME}/.config/gws/client_secret.json`
export const deliverLoopbackRedirect = asDev(["curl", "-q", "--noproxy", "*", "--silent", "--show-error", "--fail", "--max-time", "60", "--output", "/dev/null", "--config", "-"])

export function m365Login(clientId: string, tenantId: string): ExecCommand {
  return asDev(["timeout", String(LOGIN_TIMEOUT_SECONDS), "m365", "login", "--authType", "deviceCode", "--appId", clientId, "--tenant", tenantId])
}

const REMOTE_CONTROL_UNIT = "claude-remote-control.service"
export const REMOTE_CONTROL_STABLE_MS = 15_000
export const REMOTE_CONTROL_DROP_IN = `${DEV_HOME}/.config/systemd/user/${REMOTE_CONTROL_UNIT}.d/10-path.conf`

export const REMOTE_CONTROL_START_LIMIT = { burst: 3, intervalSec: 300, restartSec: 20 }

export const CLAUDE_RUNNING_EXIT = 4
export const CLAUDE_CONFIG_INVALID_EXIT = 5
export const CLAUDE_CONFIG_CHANGED_EXIT = 6
export const FILE_CHANGED_EXIT = 7
export const FILE_NOT_REGULAR_EXIT = 8
export const LOCK_NOT_REGULAR_EXIT = 9
export const CONTENT_INCOMPLETE_EXIT = 10
export const MISSING_FILE_BASE = "missing"

export function compareAndWrite(path: string, base: string, written: string): ExecCommand {
  return asDev([
    "bash",
    "-c",
    `set -euo pipefail
target=$1
base=$2
written=$3
mkdir -p -m 755 "\${target%/*}"
if [ -L "$target.lock" ] || { [ -e "$target.lock" ] && [ ! -f "$target.lock" ]; }; then exit ${LOCK_NOT_REGULAR_EXIT}; fi
exec 9>>"$target.lock"
flock 9
if [ -L "$target" ] || { [ -e "$target" ] && [ ! -f "$target" ]; }; then exit ${FILE_NOT_REGULAR_EXIT}; fi
mode=644
current=${MISSING_FILE_BASE}
if [ -e "$target" ]; then
  current=$(sha256sum < "$target" | cut -d" " -f1)
  mode=$(stat -c %a "$target")
fi
[ "$current" = "$base" ] || exit ${FILE_CHANGED_EXIT}
next=$(mktemp "$target.XXXXXX")
trap 'rm -f "$next"' EXIT
cat > "$next"
[ "$(sha256sum < "$next" | cut -d" " -f1)" = "$written" ] || exit ${CONTENT_INCOMPLETE_EXIT}
chmod "$mode" "$next"
mv -fT "$next" "$target"`,
    "bash",
    path,
    base,
    written,
  ])
}

const TRUSTED = '.remoteDialogSeen == true and .projects[$directory].hasTrustDialogAccepted == true'

export function trustRepository(directory: string): ExecCommand {
  return asDev([
    "bash",
    "-c",
    `set -euo pipefail
directory=$1
config="$HOME/.claude.json"
[ -d "$directory/.git" ] || { echo "$directory is not a git clone" >&2; exit 3; }
jq -es 'length == 1 and (.[0] | type) == "object"' "$config" >/dev/null || { echo "$config does not hold exactly one JSON object" >&2; exit ${CLAUDE_CONFIG_INVALID_EXIT}; }
! jq -e --arg directory "$directory" '${TRUSTED}' "$config" >/dev/null || exit 0
! pgrep -u "$(id -u)" -x claude >/dev/null || { echo "a claude process of dev runs and rewrites $config" >&2; exit ${CLAUDE_RUNNING_EXIT}; }
before=$(stat -c '%i %s %y' "$config")
next=$(mktemp "$config.XXXXXX")
trap 'rm -f "$next"' EXIT
jq --arg directory "$directory" '.remoteDialogSeen = true | .projects[$directory].hasTrustDialogAccepted = true' "$config" > "$next"
jq -e --arg directory "$directory" '${TRUSTED}' "$next" >/dev/null
chmod --reference="$config" "$next"
[ "$(stat -c '%i %s %y' "$config")" = "$before" ] || { echo "$config changed while it was being rewritten" >&2; exit ${CLAUDE_CONFIG_CHANGED_EXIT}; }
mv "$next" "$config"
jq -e --arg directory "$directory" '${TRUSTED}' "$config" >/dev/null`,
    "bash",
    directory,
  ])
}

export function repositoryTrusted(directory: string): ExecCommand {
  return asDev(["jq", "-e", "--arg", "directory", directory, TRUSTED, `${DEV_HOME}/.claude.json`])
}

export function writeRemoteControlUnit(directory: string): ExecCommand {
  return asDev([
    "bash",
    "-c",
    `set -euo pipefail
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/${REMOTE_CONTROL_UNIT}" <<UNIT
[Unit]
Description=Claude Code Remote Control
StartLimitIntervalSec=${REMOTE_CONTROL_START_LIMIT.intervalSec}
StartLimitBurst=${REMOTE_CONTROL_START_LIMIT.burst}

[Service]
WorkingDirectory=$1
ExecStart=$HOME/.local/bin/claude remote-control --spawn worktree --verbose
Restart=on-failure
RestartSec=${REMOTE_CONTROL_START_LIMIT.restartSec}

[Install]
WantedBy=default.target
UNIT`,
    "bash",
    directory,
  ])
}

const asDevManager = (script: string): ExecCommand => ({ argv: ["sh", "-c", `user="systemctl --machine=dev@ --user"; ${script}`] })

export const startRemoteControl = asDevManager(`$user daemon-reload && { $user reset-failed ${REMOTE_CONTROL_UNIT} 2>/dev/null || true; } && $user enable ${REMOTE_CONTROL_UNIT} && $user restart ${REMOTE_CONTROL_UNIT}`)

export const stopRemoteControl = asDevManager(`$user disable --now ${REMOTE_CONTROL_UNIT} 2>/dev/null; $user reset-failed ${REMOTE_CONTROL_UNIT} 2>/dev/null; rm -f ${DEV_HOME}/.config/systemd/user/${REMOTE_CONTROL_UNIT} && $user daemon-reload && [ "$($user show -p LoadState --value ${REMOTE_CONTROL_UNIT})" = not-found ]`)

export const REMOTE_CONTROL_READY = "Environment ID: "

export function repoOf(instance: { name: string; config: Record<string, string> }): string {
  const repo = instance.config[REPO_CONFIG_KEY]
  if (repo === undefined) throw new Error(`${instance.name} has no ${REPO_CONFIG_KEY}: not a project created by the admin UI`)
  return repo
}

export const REPO_PATH_FILE = "/etc/worker/repo"

export function recordRepoPath(repo: string): ExecCommand {
  return { argv: ["sh", "-c", 'install -d -m 755 /etc/worker && printf "%s\\n" "$1" >"$2.new" && chmod 644 "$2.new" && mv "$2.new" "$2"', "sh", repoDirectory(repo), REPO_PATH_FILE] }
}

export const TOOL_VERSIONS_PATH = "/var/lib/worker-tools/versions.json"

export const VNC_PASSWORD_PATH = built(process.env.WORKER_VNC_PASSWORD_PATH, "WORKER_VNC_PASSWORD_PATH", "worker")
export const VNC_DISPLAY_PORT = Number(built(process.env.WORKER_VNC_DISPLAY_PORT, "WORKER_VNC_DISPLAY_PORT", "worker"))
export const VNC_WS_PATH = built(process.env.WORKER_VNC_WS_PATH, "WORKER_VNC_WS_PATH", "worker")
export const VNC_SERVE_PORT = Number(built(process.env.WORKER_VNC_SERVE_PORT, "WORKER_VNC_SERVE_PORT", "worker"))
export const vncSocketUrl = (host: string) => `wss://${host}:${VNC_SERVE_PORT}${VNC_WS_PATH}`
export const vncSocketSource = (tailnetDomain: string) => `wss://*.${tailnetDomain}:${VNC_SERVE_PORT}`
export const VNC_PASSWORD = /^[A-Za-z0-9]{8}$/
export const WORKER_LOCK_WAIT_SECONDS = Number(built(process.env.WORKER_LOCK_WAIT_SECONDS, "WORKER_LOCK_WAIT_SECONDS", "worker"))
export const BROWSER_UNITS = built(process.env.WORKER_BROWSER_UNITS, "WORKER_BROWSER_UNITS", "worker").split(" ")

export const browserState = asDevManager(`$user show -p UnitFileState -p ActiveState ${BROWSER_UNITS.join(" ")}`)

export const remoteControlState = asDevManager(
  `state=$($user show --timestamp=unix -p LoadState -p ActiveState -p SubState -p NRestarts -p ExecMainStartTimestamp ${REMOTE_CONTROL_UNIT}) && echo "$state" && echo --- && since=$(echo "$state" | sed -n "s/^ExecMainStartTimestamp=@//p") && log() { journalctl --no-pager -o cat \${since:+--since=@$since} _UID=$(id -u dev) _SYSTEMD_USER_UNIT=${REMOTE_CONTROL_UNIT} "$@"; } && if [ -n "$since" ] && log | grep -qF "${REMOTE_CONTROL_READY}"; then echo ready; else echo waiting; fi && echo --- && log -n 5`
)

export const happierServiceState: ExecCommand = { argv: ["sh", "-c", `systemctl --machine=dev@ --user is-enabled ${HAPPIER_UNIT}; systemctl --machine=dev@ --user is-active ${HAPPIER_UNIT}; true`] }

export const LINK_KINDS = ["file", "directory", "missing", "cycle"] as const

// the kernel resolves each link, ".." against the real parent; output is "<link>\0<kind>\0<final path>\0" per link, a cycle keeping the link itself as path
export function resolveLinks(paths: string[]): ExecCommand {
  return {
    argv: [
      "sh",
      "-c",
      'export LC_ALL=C; for p; do if t=$(realpath -e -- "$p" 2>/dev/null); then if [ -d "$t" ]; then k=directory; else k=file; fi; elif realpath -e -- "$p" 2>&1 | grep -q "Too many levels of symbolic links"; then k=cycle; t=$p; else k=missing; t=$(realpath -m -- "$p"); fi; printf "%s\\0%s\\0%s\\0" "$p" "$k" "$t"; done',
      "sh",
      ...paths,
    ],
  }
}
