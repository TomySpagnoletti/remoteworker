import { describe, expect, it } from "vitest"
import { DEV_HOME, recordRepoPath, workerBrowser, workerExitCodes, browserState, repositoryTrusted, trustRepository, writeRemoteControlUnit, remoteControlState, startRemoteControl, stopRemoteControl, agentActivity, asDev, claudeLogin, codexLogin, fullUpdate, happierPair, happierServiceState, happierStatus, ghClone, inJobSlice, jobSlice, repoDirectory, repoPresent, stopJobSlice, tailscaleHostnameOf, projectHostname, tailscaleUp, updateAgents } from "@/lib/worker/commands"

describe("commands", () => {
  it("runs dev commands after sourcing .bashrc with argv passed as positional parameters", () => {
    expect(asDev(["gh", "repo", "clone", "o/$(id)", "/home/dev/x"])).toEqual({
      argv: ["sudo", "-H", "-u", "dev", "bash", "-c", '. "$HOME/.bashrc"; exec "$@"', "bash", "gh", "repo", "clone", "o/$(id)", "/home/dev/x"],
      cwd: "/home/dev",
    })
  })

  it("names the Tailscale node of a project after the installation prefix and the project name", () => {
    expect(projectHostname("proj-", "my-app")).toBe("proj-my-app")
  })

  it("reads the Tailscale name of a container from its instance only, as given at creation, whatever the prefix is today", () => {
    const instance = { name: "alpha", status: "Running", profiles: [], config: { "user.tailscale-hostname": "old-alpha" }, expanded_config: {} }
    expect(tailscaleHostnameOf(instance)).toBe("old-alpha")
    expect(() => tailscaleHostnameOf({ ...instance, config: {} })).toThrow("alpha has no user.tailscale-hostname")
    for (const hostname of ["Alpha", "-alpha", "alpha-", "al_pha", "a".repeat(64)]) expect(() => tailscaleHostnameOf({ ...instance, config: { "user.tailscale-hostname": hostname } })).toThrow(`alpha has an invalid user.tailscale-hostname: ${hostname}`)
  })

  it("reads the Tailscale auth key from stdin only", () => {
    const { argv } = tailscaleUp("proj-alpha")
    expect(argv).toEqual(["timeout", "120", "sh", "-c", 'cat | tailscale up --hostname "$1" --advertise-tags=tag:worker --operator=dev --auth-key=file:/dev/stdin', "sh", "proj-alpha"])
  })

  it("clones into ~/src under the repository name", () => {
    expect(repoDirectory("octocat/Hello-World")).toBe("/home/dev/src/Hello-World")
    expect(ghClone("octocat/Hello-World").argv.slice(-4)).toEqual(["repo", "clone", "octocat/Hello-World", "/home/dev/src/Hello-World"])
    expect(repoPresent("octocat/Hello-World").argv).toEqual(["test", "-d", "/home/dev/src/Hello-World/.git"])
  })

  it("bounds interactive logins to 15 minutes", () => {
    expect(claudeLogin.argv.slice(-5)).toEqual(["timeout", "900", "claude", "auth", "login"])
    expect(codexLogin.argv.slice(-5)).toEqual(["timeout", "900", "codex", "login", "--device-auth"])
  })

  it("probes agent activity with the in-container command, as root", () => {
    expect(agentActivity.argv).toEqual(["worker", "agent-status"])
  })

  it("records the repository folder for SSH logins, root 644, through a temporary file", () => {
    const { argv } = recordRepoPath("octocat/Hello-World")
    expect(argv.slice(-3)).toEqual(["sh", "/home/dev/src/Hello-World", "/etc/worker/repo"])
    expect(argv[2]).toBe('install -d -m 755 /etc/worker && printf "%s\\n" "$1" >"$2.new" && chmod 644 "$2.new" && mv "$2.new" "$2"')
  })

  it("drives updates and the agent browser through the worker command of the container, bounded in time", () => {
    expect(workerExitCodes.argv).toEqual(["worker", "exit-codes"])
    expect(updateAgents.argv).toEqual(["timeout", "-k", "60", "1800", "worker", "update", "agents"])
    expect(fullUpdate.argv).toEqual(["timeout", "-k", "60", "2400", "worker", "update", "project"])
    expect(workerBrowser("reset").argv).toEqual(["timeout", "-k", "10", "900", "worker", "browser", "reset"])
    for (const command of [updateAgents, fullUpdate, workerBrowser("on"), workerBrowser("off")]) expect(command.argv.join(" ")).not.toMatch(/flock|bash -s/)
  })
})

describe("happier", () => {
  it("pairs as dev with the documented sequence, bounded by the relay expiry", () => {
    expect(happierPair.argv.slice(-5)).toEqual(["timeout", "960", "bash", "-c", 'happier auth login --no-open --method mobile --wait-timeout 900 && happier service install --yes'])
    expect(happierPair.argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
  })

  it("reads the relay, credentials and daemon of dev from happier status", () => {
    expect(happierStatus.argv.slice(-3)).toEqual(["happier", "status", "--json"])
    expect(happierStatus.argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
  })

  it("reads the daemon unit of dev through the user manager", () => {
    expect(happierServiceState.argv.at(-1)).toContain("systemctl --machine=dev@ --user is-active happier-daemon.default.service")
  })
})

describe("agent browser", () => {
  it("reads the state of both units through the user manager of dev", () => {
    expect(browserState.argv.at(-1)).toContain("$user show -p UnitFileState -p ActiveState agent-vnc.service agent-chrome.service")
  })
})

describe("Remote Control", () => {
  it("trusts only the clone directory and accepts Remote Control as dev, with a guarded rewrite skipped once both keys are present", () => {
    const { argv } = trustRepository("/home/dev/src/app")
    expect(argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
    expect(argv.at(-1)).toBe("/home/dev/src/app")
    const script = argv.at(-3)!
    const trusted = `'.remoteDialogSeen == true and .projects[$directory].hasTrustDialogAccepted == true'`
    expect(script).toContain('[ -d "$directory/.git" ]')
    expect(script).toContain(`jq -es 'length == 1 and (.[0] | type) == "object"' "$config"`)
    expect(script).toContain(`! jq -e --arg directory "$directory" ${trusted} "$config" >/dev/null || exit 0`)
    expect(script).toContain('! pgrep -u "$(id -u)" -x claude >/dev/null || {')
    expect(script).toContain(`'.remoteDialogSeen = true | .projects[$directory].hasTrustDialogAccepted = true'`)
    expect(script).toContain(`trap 'rm -f "$next"' EXIT`)
    expect(script).toContain(`jq -e --arg directory "$directory" ${trusted} "$next"`)
    expect(script.indexOf(`[ "$(stat -c '%i %s %y' "$config")" = "$before" ]`)).toBeLessThan(script.indexOf('mv "$next" "$config"'))
    expect(script.trimEnd().endsWith(`jq -e --arg directory "$directory" ${trusted} "$config" >/dev/null`)).toBe(true)
    expect(repositoryTrusted("/home/dev/src/app").argv.slice(8)).toEqual(["jq", "-e", "--arg", "directory", "/home/dev/src/app", ".remoteDialogSeen == true and .projects[$directory].hasTrustDialogAccepted == true", "/home/dev/.claude.json"])
  })

  it("writes a worktree unit that restarts only a few times on failure, then stays failed", () => {
    const { argv } = writeRemoteControlUnit("/home/dev/src/app")
    expect(argv.at(-1)).toBe("/home/dev/src/app")
    const script = argv.at(-3)!
    expect(script).toContain("[Unit]\nDescription=Claude Code Remote Control\nStartLimitIntervalSec=300\nStartLimitBurst=3\n")
    expect(script).toContain("WorkingDirectory=$1\nExecStart=$HOME/.local/bin/claude remote-control --spawn worktree --verbose\nRestart=on-failure\nRestartSec=20\n")
    expect(script).not.toContain("Environment=PATH")
    expect(script).not.toContain(".claude.json")
  })

  it("drives the unit through the user manager of dev and checks it is gone after a stop", () => {
    expect(startRemoteControl.argv.at(-1)).toContain("{ $user reset-failed claude-remote-control.service 2>/dev/null || true; } && $user enable claude-remote-control.service && $user restart claude-remote-control.service")
    expect(stopRemoteControl.argv.at(-1)).toContain("$user reset-failed claude-remote-control.service")
    expect(stopRemoteControl.argv.at(-1)).not.toContain("mask")
    expect(stopRemoteControl.argv.at(-1)).toContain("= not-found ]")
    expect(stopRemoteControl.argv.at(-1)).toContain(`rm -f ${DEV_HOME}/.config/systemd/user/claude-remote-control.service`)
    expect(remoteControlState.argv.at(-1)).toContain("_SYSTEMD_USER_UNIT=claude-remote-control.service")
    expect(remoteControlState.argv.at(-1)).toContain('grep -qF "Environment ID: "')
    expect(remoteControlState.argv.at(-1)).toContain("--since=@$since")
  })
})

describe("job slices", () => {
  it("names one slice per job under adminui.slice", () => {
    expect(jobSlice("0b7c6f1e-2a3d-4e5f-8a9b-0c1d2e3f4a5b")).toBe("adminui-0b7c6f1e2a3d4e5f8a9b0c1d2e3f4a5b.slice")
  })

  it("runs a command in a transient scope of the job slice, argv and cwd untouched", () => {
    expect(inJobSlice("adminui-x.slice", { argv: ["sudo", "-u", "dev", "a b"], cwd: "/home/dev" })).toEqual({
      argv: ["systemd-run", "--scope", "--quiet", "--collect", "--slice=adminui-x.slice", "-p", "TimeoutStopSec=5", "--", "sudo", "-u", "dev", "a b"],
      cwd: "/home/dev",
    })
  })

  it("stops the job slice and checks its cgroup holds no process", () => {
    const { argv } = stopJobSlice("adminui-x.slice")
    expect(argv.slice(0, 4)).toEqual(["timeout", "60", "sh", "-c"])
    expect(argv.slice(-3)).toEqual(["sh", "adminui-x.slice", "adminui"])
    expect(argv[4]).toContain('systemctl stop "$1"')
    expect(argv[4]).toContain('cg="/sys/fs/cgroup/$2.slice/$1"')
  })
})
