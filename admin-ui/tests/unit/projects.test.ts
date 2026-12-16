import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { IncusClient, IncusInstance } from "@/lib/incus/client"
import { CONTENT_INCOMPLETE_EXIT, FILE_CHANGED_EXIT, FILE_NOT_REGULAR_EXIT, INSTRUCTION_FILES, LOCK_NOT_REGULAR_EXIT, MISSING_FILE_BASE, SOURCE_DIR } from "@/lib/worker/commands"
import { cliStatuses, contentBase, getProject, happierReady, listProjects, parseIncusBytes, projectLimit, readRepoPath, readToolVersions, readVncPassword, remoteControlStatus, summarize, tailscaleName, readInstructionsVersion, vncHost, writeInstructions, type HappierState } from "@/lib/worker/projects"
import { RELAY } from "../support/happier-status"
import { nextOrder, startGeneration } from "@/lib/worker/order"

const TAILNET = { domain: "example.ts.net" }

const instance: IncusInstance = {
  name: "alpha",
  status: "Running",
  profiles: ["default", "project"],
  config: { "user.repo": "o/r", "user.tailscale-hostname": "proj-alpha" },
  expanded_config: {},
}

describe("vncHost", () => {
  const expected = "proj-alpha.example.ts.net"

  it("connects only to the expected name, never to the one the container reports", () => {
    expect(vncHost({ name: expected, expected })).toEqual({ host: expected })
    expect(vncHost({ name: "attacker.example.net", expected })).toEqual({ unavailable: "nameDrift" })
    expect(vncHost({ name: `${expected}.attacker.example.net`, expected })).toEqual({ unavailable: "nameDrift" })
  })

  it("has no host without a running node or without a project, and names the cause of a failed check", () => {
    expect(vncHost({ name: null, expected })).toEqual({ unavailable: "noHost" })
    expect(vncHost({ error: "tailscale status exited with 1" })).toEqual({ unavailable: "nameUnreadable", message: "tailscale status exited with 1" })
    expect(vncHost({ tailnetDomainUnreadable: true })).toEqual({ unavailable: "tailnetDomainUnreadable" })
    expect(vncHost(undefined)).toEqual({ unavailable: "noHost" })
  })
})

describe("summarize", () => {
  const tailscale = { name: "proj-alpha.example.ts.net", expected: "proj-alpha.example.ts.net" }

  it("maps status, repository and Tailscale name, and nothing that SigNoz already measures", () => {
    expect(summarize(instance, tailscale)).toEqual({ name: "alpha", status: "Running", tailscale, repo: "o/r" })
    const idle = { name: null, expected: "proj-alpha.example.ts.net" }
    expect(summarize({ ...instance, config: { "user.repo": "o/r", "user.worker-state": "deleting" } }, idle)).toEqual({ name: "alpha", status: "Deleting", tailscale: idle, repo: "o/r" })
  })
})

describe("listing", () => {
  const deleting: IncusInstance = { ...instance, name: "beta", config: { "user.repo": "o/b", "user.worker-state": "deleting", "user.tailscale-hostname": "proj-beta" } }
  const throwaway: IncusInstance = { ...instance, name: "t-img-1", config: { "user.worker-throwaway": "boot:refresh:1790000000:1790000000", "user.worker-refresh": "skip" } }
  const TAILSCALE_RUNNING = JSON.stringify({ BackendState: "Running", Self: { DNSName: "proj-alpha-1.example.ts.net." } })
  const client = (tailscaleStatus = TAILSCALE_RUNNING) =>
    ({
      run: async (name: string, command: { argv: string[] }) => {
        if (name !== "alpha" || command.argv.join(" ") !== "tailscale status --json --peers=false") throw new Error(`unexpected command in ${name}: ${command.argv.join(" ")}`)
        return { exitCode: 0, stdout: tailscaleStatus, stderr: "" }
      },
      listInstances: async () => [deleting, throwaway, instance],
      getInstance: async (name: string) => (name === "beta" ? deleting : name === "t-img-1" ? throwaway : instance),
    }) as unknown as IncusClient

  it("lists only the instances created as projects, and never runs a command in one being deleted, whose Tailscale name it still shows", async () => {
    const projects = await listProjects(client(), TAILNET)
    expect(projects.map((project) => [project.name, project.status])).toEqual([
      ["alpha", "Running"],
      ["beta", "Deleting"],
    ])
    expect(projects[1].tailscale).toEqual({ name: null, expected: "proj-beta.example.ts.net" })
    expect(await getProject(client(), "beta", TAILNET)).toMatchObject({ status: "Deleting" })
    expect(await getProject(client(), "t-img-1", TAILNET)).toBeNull()
  })

  it("marks every project's Tailscale name as unknown while the tailnet domain is unreadable, without its detail, without running a command, and keeps listing them", async () => {
    const silent = { ...client(), run: async () => { throw new Error("no command expected") } } as unknown as IncusClient
    const tailnet = { error: "tailscale status: tailscaled is not running" }
    const unknown = { tailnetDomainUnreadable: true }
    expect((await listProjects(silent, tailnet)).map((project) => [project.name, project.tailscale])).toEqual([
      ["alpha", unknown],
      ["beta", unknown],
    ])
    expect((await getProject(silent, "alpha", tailnet))?.tailscale).toEqual(unknown)
  })

  it("shows the name Tailscale reports next to the one given at creation, never one built from the project name today", async () => {
    const [alpha] = await listProjects(client(), TAILNET)
    expect(alpha.tailscale).toEqual({ name: "proj-alpha-1.example.ts.net", expected: "proj-alpha.example.ts.net" })
    const loggedOut = await getProject(client(JSON.stringify({ BackendState: "NeedsLogin", Self: { DNSName: "" } })), "alpha", TAILNET)
    expect(loggedOut?.tailscale).toEqual({ name: null, expected: "proj-alpha.example.ts.net" })
  })

  it.each([
    ["no Tailscale name", { "user.repo": "o/r" }, "alpha has no user.tailscale-hostname"],
    ["a name that is not a DNS label", { "user.repo": "o/r", "user.tailscale-hostname": "Alpha_1" }, "alpha has an invalid user.tailscale-hostname: Alpha_1"],
  ])("reports a container with %s as an error, without asking Tailscale", async (_, config, error) => {
    const silent = { run: async () => { throw new Error("no command expected") } } as unknown as IncusClient
    expect(await tailscaleName(silent, { ...instance, config }, "example.ts.net")).toEqual({ error })
  })

  it("reuses a name read less than a minute ago in the list, never on the project page", async () => {
    await getProject(client(), "alpha", TAILNET)
    const renamed = JSON.stringify({ BackendState: "Running", Self: { DNSName: "proj-alpha-2.example.ts.net." } })
    expect((await listProjects(client(renamed), TAILNET))[0].tailscale).toMatchObject({ name: "proj-alpha-1.example.ts.net" })
    expect((await getProject(client(renamed), "alpha", TAILNET))?.tailscale).toMatchObject({ name: "proj-alpha-2.example.ts.net" })
  })

  it("never serves the name read for a container replaced under the same project name with another Tailscale name", async () => {
    await listProjects(client(), TAILNET)
    const recreated = { ...instance, config: { ...instance.config, "user.tailscale-hostname": "team-alpha" } }
    const fresh = JSON.stringify({ BackendState: "Running", Self: { DNSName: "team-alpha.example.ts.net." } })
    const replaced = { ...client(fresh), listInstances: async () => [recreated] } as unknown as IncusClient
    expect((await listProjects(replaced, TAILNET))[0].tailscale).toEqual({ name: "team-alpha.example.ts.net", expected: "team-alpha.example.ts.net" })
  })

  it.each([
    ["loses its", { "user.repo": "o/r" }, "alpha has no user.tailscale-hostname"],
    ["gets an invalid", { "user.repo": "o/r", "user.tailscale-hostname": "Alpha_1" }, "alpha has an invalid user.tailscale-hostname: Alpha_1"],
  ])("reports a container that %s Tailscale name within the minute of the list as an error on its own row only", async (_, config, error) => {
    await listProjects(client(), TAILNET)
    const broken = { ...instance, config }
    const other = { ...instance, name: "gamma", config: { "user.repo": "o/g", "user.tailscale-hostname": "proj-gamma" }, status: "Stopped" }
    const listed = await listProjects({ ...client(), listInstances: async () => [broken, other] } as unknown as IncusClient, TAILNET)
    expect(listed.map((project) => [project.name, project.tailscale])).toEqual([
      ["alpha", { error }],
      ["gamma", { name: null, expected: "proj-gamma.example.ts.net" }],
    ])
  })

  it("reports a running Tailscale that gives no name as an error", async () => {
    const running = JSON.stringify({ BackendState: "Running", Self: { DNSName: "" } })
    expect((await getProject(client(running), "alpha", TAILNET))?.tailscale).toEqual({ error: "tailscale is running but gives this node no name" })
  })

  it("reports a Tailscale status it cannot read as an error", async () => {
    const failing = { run: async () => ({ exitCode: 1, stdout: "", stderr: "tailscaled not running" }) } as unknown as IncusClient
    expect(await tailscaleName(failing, instance, "example.ts.net")).toEqual({ error: "tailscale status exited with 1: tailscaled not running" })
  })
})

describe("happierReady", () => {
  const ready: HappierState = { installed: true, active: true, authenticated: true, relay: RELAY, daemonRelay: RELAY }

  it("requires credentials, an active service and both the profile and the daemon on the relay", () => {
    expect(happierReady(ready, RELAY)).toBe(true)
    expect(happierReady({ ...ready, authenticated: false }, RELAY)).toBe(false)
    expect(happierReady({ ...ready, active: false }, RELAY)).toBe(false)
    expect(happierReady({ ...ready, relay: "https://api.happier.dev" }, RELAY)).toBe(false)
    expect(happierReady({ ...ready, daemonRelay: null }, RELAY)).toBe(false)
    expect(happierReady({ error: "x" }, RELAY)).toBe(false)
  })
})

describe("readRepoPath", () => {
  const reading = (content: string | null) => ({ readFile: async () => content }) as unknown as IncusClient

  it("reads the repository folder written at creation, and nothing before the clone", async () => {
    expect(await readRepoPath(reading(`${SOURCE_DIR}/Hello-World\n`), "alpha")).toBe(`${SOURCE_DIR}/Hello-World`)
    expect(await readRepoPath(reading(null), "alpha")).toBeNull()
  })

  it.each(["", "/tmp/x\n", `${SOURCE_DIR}/\n`, `${SOURCE_DIR}/a/b\n`, `${SOURCE_DIR}/a\n${SOURCE_DIR}/b\n`, `${SOURCE_DIR}x/a\n`])("refuses %j", async (content) => {
    await expect(readRepoPath(reading(content), "alpha")).rejects.toThrow("does not name a repository directory")
  })
})

describe("remoteControlStatus", () => {
  const unit = (active: string, sub: string) => `LoadState=loaded\nActiveState=${active}\nSubState=${sub}\nNRestarts=2\nExecMainStartTimestamp=@1790000000\n---\nwaiting\n---\nYou must be logged in to use Remote Control.`
  const runner = (state: string, auth: string) => {
    const commands: string[] = []
    const fake = {
      run: async (_name: string, command: { argv: string[] }) => {
        const line = command.argv.join(" ")
        commands.push(line)
        return line.includes("claude auth status") ? { exitCode: 1, stdout: auth, stderr: "" } : { exitCode: 0, stdout: state, stderr: "" }
      },
    }
    return { client: fake as unknown as IncusClient, commands }
  }

  it("gives the Claude login method of a failing unit as its reason", async () => {
    const { client } = runner(unit("failed", "failed"), JSON.stringify({ loggedIn: false, authMethod: "none" }))
    expect(await remoteControlStatus(client, "alpha")).toMatchObject({ state: "failing", authMethod: "none", log: "You must be logged in to use Remote Control." })
  })

  it("reads the login only for a failing unit", async () => {
    const { client, commands } = runner(unit("active", "running"), "")
    expect(await remoteControlStatus(client, "alpha")).not.toHaveProperty("authMethod")
    expect(commands.some((line) => line.includes("claude auth status"))).toBe(false)
  })
})

describe("readVncPassword", () => {
  const reading = (content: string | null) => ({ readFile: async () => content }) as unknown as IncusClient

  it("returns the 8-character password and refuses anything else", async () => {
    expect(await readVncPassword(reading("aB3dE5gH"), "alpha")).toBe("aB3dE5gH")
    await expect(readVncPassword(reading(null), "alpha")).rejects.toThrow("/home/dev/.config/tigervnc/password missing in alpha")
    await expect(readVncPassword(reading("aB3dE5gH\n"), "alpha")).rejects.toThrow("does not hold an 8-character VNC password")
    await expect(readVncPassword(reading("short"), "alpha")).rejects.toThrow("does not hold an 8-character VNC password")
  })
})

describe("readToolVersions", () => {
  const reading = (content: string | null, paths: string[] = []) => ({ readFile: async (_: string, path: string) => (paths.push(path), content) }) as unknown as IncusClient

  it("reads the list the worker CLI writes, and nothing before its first run", async () => {
    const paths: string[] = []
    expect(await readToolVersions(reading(JSON.stringify({ generated: "2026-10-03T19:00:00Z", tools: [] }), paths), "alpha")).toEqual({ generated: "2026-10-03T19:00:00Z", tools: [] })
    expect(paths).toEqual(["/var/lib/worker-tools/versions.json"])
    expect(await readToolVersions(reading(null), "alpha")).toBeNull()
    await expect(readToolVersions(reading("{"), "alpha")).rejects.toThrow()
  })
})

describe("project limit", () => {
  const GIB = 2 ** 30
  const client = (resources: { instances: number; memory: number }, profiles: Record<string, Record<string, string>>) =>
    ({
      projectResources: async () => ({ instances: { Limit: resources.instances, Usage: 1 }, memory: { Limit: resources.memory, Usage: 26 * GIB } }),
      getProfile: async (name: string) => {
        if (!(name in profiles)) throw new Error(`unexpected profile ${name}`)
        return { name, config: profiles[name] }
      },
    }) as unknown as IncusClient

  it.each([
    ["26GiB", 26 * GIB],
    ["512MiB", 512 * 2 ** 20],
    ["2GB", 2e9],
    ["1048576", 1048576],
    ["1.5GiB", 1.5 * GIB],
  ])("reads the Incus size %s", (value, bytes) => {
    expect(parseIncusBytes(value)).toBe(bytes)
  })

  it.each(["50%", "26 GiB", "26gib", "", "GiB"])("refuses %j as a size in bytes", (value) => {
    expect(() => parseIncusBytes(value)).toThrow()
  })

  it("is the number of projects the project memory holds at the memory of the project profiles, within the instance limit", async () => {
    expect(await projectLimit(client({ instances: 8, memory: 110 * GIB }, { default: {}, project: { "limits.memory": "26GiB" } }))).toBe(4)
    expect(await projectLimit(client({ instances: 3, memory: 110 * GIB }, { default: {}, project: { "limits.memory": "26GiB" } }))).toBe(3)
    expect(await projectLimit(client({ instances: 8, memory: 110 * GIB }, { default: { "limits.memory": "8GiB" }, project: { "limits.memory": "26GiB" } }))).toBe(4)
    expect(await projectLimit(client({ instances: 8, memory: 110 * GIB }, { default: { "limits.memory": "26GiB" }, project: {} }))).toBe(4)
  })

  it("keeps the bound that exists, and refuses when no Incus limit bounds the projects", async () => {
    expect(await projectLimit(client({ instances: -1, memory: 110 * GIB }, { default: {}, project: { "limits.memory": "26GiB" } }))).toBe(4)
    expect(await projectLimit(client({ instances: 8, memory: -1 }, { default: {}, project: { "limits.memory": "26GiB" } }))).toBe(8)
    await expect(projectLimit(client({ instances: -1, memory: -1 }, { default: {}, project: {} }))).rejects.toThrow("no Incus limit")
    await expect(projectLimit(client({ instances: 8, memory: 110 * GIB }, { default: {}, project: {} }))).rejects.toThrow("none of the profiles default, project sets limits.memory")
  })
})

describe("command-line tool statuses", () => {
  it("reads each tool with its own status command, and reports a probe that fails as an error of that tool only", async () => {
    const client = {
      run: async (_name: string, command: { argv: string[] }) => {
        const line = command.argv.join(" ")
        if (line.endsWith("gh auth status --hostname github.com")) return { exitCode: 1, stdout: "", stderr: "You are not logged into any GitHub hosts. To log in, run: gh auth login\n" }
        if (line.endsWith("vercel whoami")) return { exitCode: 0, stdout: "octocat\n", stderr: "" }
        if (line.endsWith("supabase whoami")) return { exitCode: 1, stdout: "", stderr: "Access token not provided. Supply an access token.\n" }
        if (line.endsWith("m365 status --output json")) throw new Error("deadline of 10000 ms exceeded")
        if (line.endsWith("gws auth status")) return { exitCode: 0, stdout: '{"auth_method":"none"}\n', stderr: "" }
        if (line.endsWith("twg whoami -o json")) return { exitCode: 77, stdout: '{"ok": false, "error": {"code": "AUTH_REQUIRED", "statusCode": 401, "message": "Not authenticated"}}\n', stderr: "" }
        throw new Error(`unexpected ${line}`)
      },
    } as unknown as IncusClient
    expect(await cliStatuses(client, "alpha")).toEqual({ gh: { loggedIn: false }, vercel: { loggedIn: true }, supabase: { loggedIn: false }, m365: { error: "deadline of 10000 ms exceeded" }, gws: { loggedIn: false }, twg: { loggedIn: false } })
  })
})

describe("instruction writes", () => {
  const recording = (exitCode: number) => {
    const calls: { argv: string[]; input?: string }[] = []
    const client = { run: async (_name: string, command: { argv: string[] }, options: { input?: string }) => (calls.push({ argv: command.argv, input: options.input }), { exitCode, stdout: "", stderr: exitCode === 1 ? "flock: failure" : "" }) } as unknown as IncusClient
    return { client, calls }
  }

  it("writes in one command run as dev under the lock, content on standard input only, from the hash of the version read", async () => {
    const { client, calls } = recording(0)
    expect(await writeInstructions(client, "alpha", "claude", "Secret draft\n", contentBase("Version read\n"))).toBe("written")
    expect(calls).toHaveLength(1)
    expect(calls[0].input).toBe("Secret draft\n")
    expect(calls[0].argv.join(" ")).not.toContain("Secret draft")
    expect(calls[0].argv.slice(-3)).toEqual([INSTRUCTION_FILES.claude, createHash("sha256").update("Version read\n").digest("hex"), createHash("sha256").update("Secret draft\n").digest("hex")])
    expect(calls[0].argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
    expect(calls[0].argv.at(-5)).toMatch(/flock 9[\s\S]*\[ -L "\$target" \][\s\S]*= "\$written" \][\s\S]*mv -fT "\$next" "\$target"/)
  })

  it("sends the explicit base of a missing file, and reports a changed file, a target and a lock that are not regular files, and incomplete content, without writing them", async () => {
    const { client, calls } = recording(FILE_CHANGED_EXIT)
    expect(await writeInstructions(client, "alpha", "codex", "New\n", contentBase(null))).toBe("changed")
    expect(await writeInstructions(recording(FILE_NOT_REGULAR_EXIT).client, "alpha", "codex", "New\n", contentBase(null))).toBe("notRegular")
    expect(await writeInstructions(recording(LOCK_NOT_REGULAR_EXIT).client, "alpha", "codex", "New\n", contentBase(null))).toBe("lockNotRegular")
    expect(await writeInstructions(recording(CONTENT_INCOMPLETE_EXIT).client, "alpha", "codex", "New\n", contentBase(null))).toBe("incomplete")
    expect(calls[0].argv.at(-2)).toBe(MISSING_FILE_BASE)
    expect(contentBase(null)).toBe(MISSING_FILE_BASE)
  })

  it("raises any other failure of the write", async () => {
    await expect(writeInstructions(recording(1).client, "alpha", "claude", "New\n", contentBase(null))).rejects.toThrow("exited with 1: flock: failure")
  })
})

describe("instruction reads", () => {
  let state: string
  beforeAll(async () => {
    state = mkdtempSync(join(tmpdir(), "instruction-reads-"))
    await startGeneration(state)
  })
  afterAll(() => rmSync(state, { recursive: true, force: true }))

  it("bases a read on the raw bytes, so a file that is not valid UTF-8 can still be saved over, and takes its place in the order of reads and writes before reading", async () => {
    const bytes = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a])
    const before = nextOrder()
    const client = { readFileBytes: async () => bytes } as unknown as IncusClient
    const version = await readInstructionsVersion(client, "alpha", "claude")
    expect(version.base).toBe(createHash("sha256").update(bytes).digest("hex"))
    expect(version.base).not.toBe(contentBase(bytes.toString("utf8")))
    expect(version.content).toBe(bytes.toString("utf8"))
    expect(version.order).toEqual({ generation: before.generation, seq: before.seq + 1 })
    expect((await readInstructionsVersion({ readFileBytes: async () => null } as unknown as IncusClient, "alpha", "claude")).base).toBe(MISSING_FILE_BASE)
  })
})
