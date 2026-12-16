import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { FILE_READ_LIMIT_BYTES, STREAM_CAP_BYTES, type IncusClient } from "@/lib/incus/client"
import { JobRegistry, PREEMPTED_BY_DELETE, type JobError } from "@/lib/jobs/registry"
import { workerExitCodes, CLAUDE_CONFIG_INVALID_EXIT, CLAUDE_RUNNING_EXIT, REMOTE_CONTROL_DROP_IN, REMOTE_CONTROL_START_LIMIT, repositoryTrusted, VNC_WS_PATH, startRemoteControl, trustRepository, writeRemoteControlUnit, agentActivity, asDev, compareAndWrite, CONTENT_INCOMPLETE_EXIT, happierPair, PROJECT_PROFILES, waitTailscaled } from "@/lib/worker/commands"
import { browserSteps, deleteSteps, fullUpdateSteps, happierPairSteps, provisionSteps, remoteControlStartSteps, updateAgentsSteps } from "@/lib/worker/pipelines"
import { agentStatus, browserStatus, readToolVersions, readVncPassword, getProject, happierState, listProjects, parseIncusBytes, projectLimit, contentBase, readInstructionsVersion, remoteControlStatus, writeInstructions } from "@/lib/worker/projects"
import { workerReleases } from "@/lib/worker/releases"
import { parseAgentActivity, parseToolVersions, parseWorkerExitCodes } from "@/lib/worker/parse"
import { TEMPLATE_IMAGE } from "@/lib/site"
import { checkProjectName } from "@/lib/project-name"
import { extractAgentProfile, readReservedProjects } from "@/lib/worker/script-constants"
import { RELAY } from "../support/happier-status"
import { installHappierStub, stubPid } from "../support/happier-stub"
import { otlpChannel, purgeTelemetry, sendDeletionEvent } from "@/lib/telemetry"
import { testIncus } from "../support/incus"
import { WORKER_LOCK } from "../support/worker-lock"
import { settle } from "../support/jobs"
import { TAILSCALE_AUTH_ERROR } from "../support/tailscale-auth-error"
import { startGeneration } from "@/lib/worker/order"
import { randomBytes } from "node:crypto"
import { assertThrowaway, removeThrowaways, THROWAWAY_CONFIG, throwawayName, throwawayProject } from "../support/throwaway"

const TAILNET = { domain: "example.ts.net" }

const codes = (error: JobError | undefined): string[] => (error ? [error.code, ...codes(error.cleanup)] : [])

const NAME = throwawayName()
const FRESH = throwawayName()
const WORKER = readFileSync(join(import.meta.dirname, "../../worker-scripts/worker"), "utf8")
const AGENT_PROFILE = extractAgentProfile(WORKER)
const RELEASES = { releases: workerReleases(join(import.meta.dirname, "../../worker-scripts/worker"), ""), githubToken: "", relay: RELAY }
const activity = async () => {
  const codes = parseWorkerExitCodes((await client.run(NAME, workerExitCodes)).stdout)
  const { exitCode, stdout } = await client.run(NAME, agentActivity)
  return parseAgentActivity(codes.agent_status, exitCode, stdout)
}
let client: IncusClient
let orderState: string

beforeAll(async () => {
  orderState = mkdtempSync(join(tmpdir(), "integration-order-"))
  await startGeneration(orderState)
  client = testIncus()
  await client.createFromImage(NAME, TEMPLATE_IMAGE, PROJECT_PROFILES, throwawayProject(NAME, "octocat/Hello-World"))
  await client.changeState(NAME, "start")
  expect((await client.run(NAME, waitTailscaled)).exitCode).toBe(0)
  await client.writeFile(NAME, "/usr/local/sbin/worker", WORKER, { uid: 0, gid: 0, mode: "0755" })
})

afterAll(async () => {
  rmSync(orderState, { recursive: true, force: true })
  await removeThrowaways(client)
})

describe(`Incus API against ${NAME}`, () => {
  it("creates from the template image with the project profiles and the refresh skip key", async () => {
    const instance = await client.getInstance(NAME)
    expect(instance?.profiles).toEqual(["default", "project"])
    expect(instance?.config["user.worker-refresh"]).toBe("skip")
    expect(instance?.config["limits.memory"]).toBe("2GiB")
    expect(instance?.status).toBe("Running")
  })

  it("lists the instance; template and admin live in another Incus project", async () => {
    const names = (await listProjects(client, TAILNET)).map((project) => project.name)
    expect(names).toContain(NAME)
    expect(names).not.toContain("template")
    expect(names).not.toContain("admin")
  })

  it("derives the project limit from the Incus limits of the project and the memory of its profiles", async () => {
    const resources = await client.projectResources()
    const perProject = parseIncusBytes((await client.getProfile("project")).config["limits.memory"])
    expect(await projectLimit(client)).toBe(Math.min(resources.instances.Limit, Math.floor(resources.memory.Limit / perProject)))
    expect(resources.instances.Usage).toBeGreaterThanOrEqual(1)
  })

  it("asks for a differentiating text for a repository whose name an active container already has, from the real instance list", async () => {
    const active = (await client.listInstances()).map((instance) => instance.name.toLowerCase())
    const context = { reserved: readReservedProjects(join(import.meta.dirname, "../../worker-scripts")), active, known: active, max: 63 - "proj-".length, prefix: "proj-", hostnames: [] }
    expect(checkProjectName(`octocat/${NAME}`, "", context)).toMatchObject({ needsSuffix: true, problem: "suffixRequired" })
    const second = checkProjectName(`octocat/${NAME}`, "two", context)
    expect(second).toEqual({ name: `${NAME}-two`, needsSuffix: true, suffixReason: "active", problem: null })
    expect(checkProjectName(`octocat/${NAME}-free`, "", context)).toEqual({ name: `${NAME}-free`, needsSuffix: false, suffixReason: null, problem: null })
  })

  it("reads the project without its resources, which SigNoz measures", async () => {
    const project = await getProject(client, NAME, TAILNET)
    expect(Object.keys(project!).sort()).toEqual(["name", "repo", "status", "tailscale"])
    expect(project?.tailscale).toEqual({ name: null, expected: `${NAME}.example.ts.net` })
  })

  it("returns stdout, stderr and the exit code of a command", async () => {
    expect(await client.run(NAME, { argv: ["sh", "-c", "echo out; echo err >&2; exit 3"] })).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" })
  })

  it("passes stdin through and closes it", async () => {
    expect(await client.run(NAME, { argv: ["cat"] }, { input: "line one\nline two\n" })).toMatchObject({ exitCode: 0, stdout: "line one\nline two\n" })
  })

  it("streams output as it is produced", async () => {
    const chunks: string[] = []
    const handle = await client.exec(NAME, { argv: ["sh", "-c", "echo first; sleep 1; echo second"] }, { onOutput: (chunk) => chunks.push(chunk) })
    await handle.result
    expect(chunks.join("")).toBe("first\nsecond\n")
    expect(chunks.length).toBeGreaterThanOrEqual(2)
  })

  it("never lets an argument reach a shell", async () => {
    const hostile = "$(touch /tmp/pwned); `touch /tmp/pwned`"
    expect((await client.run(NAME, asDev(["printf", "%s", hostile]))).stdout).toBe(hostile)
    expect((await client.run(NAME, { argv: ["test", "-e", "/tmp/pwned"] })).exitCode).toBe(1)
  })

  it("runs dev commands as dev with the dev toolchain", async () => {
    expect((await client.run(NAME, asDev(["id", "-un"]))).stdout).toBe("dev\n")
    expect((await client.run(NAME, asDev(["claude", "--version"]))).exitCode).toBe(0)
    expect((await client.run(NAME, asDev(["codex", "--version"]))).exitCode).toBe(0)
  })

  it("reports both agents logged out on a fresh copy", async () => {
    expect(await agentStatus(client, NAME)).toEqual({ claude: false, codex: false })
  })

  it("terminates a running command", async () => {
    const handle = await client.exec(NAME, { argv: ["sleep", "60"] }, { stdin: true })
    const started = Date.now()
    handle.terminate()
    const { exitCode } = await handle.result
    expect(exitCode).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(10000)
  })

  it("rejects at the deadline and kills a sleeping command", async () => {
    const started = Date.now()
    await expect(client.run(NAME, { argv: ["sleep", "300"] }, { deadline: { ms: 1000, label: "long sleep" } })).rejects.toMatchObject({ status: 408 })
    expect(Date.now() - started).toBeLessThan(3000)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect((await client.run(NAME, { argv: ["pgrep", "-x", "sleep"] })).exitCode).toBe(1)
  })

  it("rejects on abort and kills the command", async () => {
    const controller = new AbortController()
    const running = client.run(NAME, { argv: ["sleep", "301"] }, { signal: controller.signal })
    setTimeout(() => controller.abort(new Error("stop")), 500)
    await expect(running).rejects.toThrow("stop")
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect((await client.run(NAME, { argv: ["pgrep", "-f", "sleep 301"] })).exitCode).toBe(1)
  })

  it("honours an abort or a deadline that lands before the streams are open", async () => {
    const controller = new AbortController()
    const early = client.run(NAME, { argv: ["sleep", "302"] }, { signal: controller.signal })
    controller.abort(new Error("early stop"))
    await expect(early).rejects.toThrow("early stop")
    await expect(client.run(NAME, { argv: ["sleep", "303"] }, { deadline: { ms: 1, label: "long sleep" } })).rejects.toMatchObject({ status: 408 })
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect((await client.run(NAME, { argv: ["pgrep", "-f", "sleep 30[23]"] })).exitCode).toBe(1)
  })

  it("keeps only the last 1 MiB of a 3 MiB stream", async () => {
    const result = await client.run(NAME, { argv: ["sh", "-c", "head -c 3145728 /dev/zero | tr '\\0' a; printf END"] })
    expect(result.exitCode).toBe(0)
    expect(Buffer.byteLength(result.stdout)).toBe(STREAM_CAP_BYTES)
    expect(result.stdout.endsWith("aaaEND")).toBe(true)
  })

  it("refuses to read a file beyond the read limit", async () => {
    await client.run(NAME, { argv: ["sh", "-c", `head -c ${FILE_READ_LIMIT_BYTES + 1} /dev/zero > /tmp/big`] })
    await expect(client.readFile(NAME, "/tmp/big")).rejects.toMatchObject({ status: 413 })
  })

  it.each([
    ["claude", "/home/dev/.claude/CLAUDE.md"],
    ["codex", "/home/dev/.codex/AGENTS.md"],
  ] as const)("creates, reads and overwrites the global instructions of %s owned by dev, only from the version read, one of concurrent saves winning, never through a link or into a directory, a linked lock refused, a file of root and a missing directory taken over by dev, concurrent first saves into a missing directory conflicting cleanly, a file of invalid UTF-8 saved over, an incomplete content refused, mode kept", async (agent, path) => {
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBeNull()
    expect(await writeInstructions(client, NAME, agent, "# Rules\n\nFirst version.\n", contentBase(null))).toBe("written")
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe("# Rules\n\nFirst version.\n")
    expect(await writeInstructions(client, NAME, agent, "Overwrite.\n", contentBase(null))).toBe("changed")
    expect(await writeInstructions(client, NAME, agent, "Second version.\n", contentBase("# Rules\n\nFirst version.\n"))).toBe("written")
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe("Second version.\n")
    expect((await client.run(NAME, { argv: ["stat", "-c", "%U:%G %a", path] })).stdout).toBe("dev:dev 644\n")
    expect((await client.run(NAME, { argv: ["chmod", "600", path] })).exitCode).toBe(0)
    const saves = await Promise.all(["Third by one.\n", "Third by two.\n", "Third by three.\n"].map((content) => writeInstructions(client, NAME, agent, content, contentBase("Second version.\n")).then((written) => ({ content, written: written === "written" }))))
    const winners = saves.filter((save) => save.written)
    expect(winners).toHaveLength(1)
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe(winners[0].content)
    expect((await client.run(NAME, { argv: ["stat", "-c", "%U:%G %a", path] })).stdout).toBe("dev:dev 600\n")
    const winner = winners[0].content
    const shell = (script: string) => client.run(NAME, asDev(["sh", "-c", script, "sh", path]))
    expect((await shell('cp "$1" "$1.copy" && ln -sfT "$1.copy" "$1"')).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "Through the link.\n", contentBase(winner))).toBe("notRegular")
    expect((await shell('readlink "$1" && cat "$1.copy"')).stdout).toBe(`${path}.copy\n${winner}`)
    expect((await shell('ln -sfT "$1.missing" "$1"')).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "Through a dangling link.\n", contentBase(null))).toBe("notRegular")
    expect((await shell('rm "$1" && mkdir "$1"')).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "Into a directory.\n", contentBase(null))).toBe("notRegular")
    expect((await shell('[ -d "$1" ] && [ -z "$(ls -A "$1")" ] && rmdir "$1" && mv "$1.copy" "$1" && chmod 600 "$1"')).exitCode).toBe(0)
    expect((await client.run(NAME, { argv: ["sh", "-c", 'ls -A "$1"', "sh", path.slice(0, path.lastIndexOf("/"))] })).stdout.split("\n").filter((entry) => entry.includes(".md.")).sort()).toEqual([`${path.slice(path.lastIndexOf("/") + 1)}.lock`])
    expect((await shell('mv "$1.lock" "$1.lock.aside" && ln -s "$1.lock.aside" "$1.lock"')).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "Through a linked lock.\n", contentBase(winner))).toBe("lockNotRegular")
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe(winner)
    expect((await shell('rm "$1.lock" && mv "$1.lock.aside" "$1.lock"')).exitCode).toBe(0)
    expect((await client.run(NAME, { argv: ["sh", "-c", 'chown root:root "$1" && chmod 644 "$1"', "sh", path] })).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "Over a file of root.\n", contentBase(winner))).toBe("written")
    expect((await client.run(NAME, { argv: ["stat", "-c", "%U:%G %a", path] })).stdout).toBe("dev:dev 644\n")
    expect((await shell('mv "${1%/*}" "${1%/*}.aside"')).exitCode).toBe(0)
    expect(await writeInstructions(client, NAME, agent, "In a new directory.\n", contentBase(null))).toBe("written")
    expect((await client.run(NAME, { argv: ["sh", "-c", 'stat -c "%U:%G %a" "${1%/*}" "$1" && cat "$1"', "sh", path] })).stdout).toBe("dev:dev 755\ndev:dev 644\nIn a new directory.\n")
    expect((await shell('rm -r "${1%/*}"')).exitCode).toBe(0)
    const firsts = await Promise.all(Array.from({ length: 6 }, (_, index) => `First save ${index}.\n`).map((content) => writeInstructions(client, NAME, agent, content, contentBase(null)).then((written) => ({ content, written }))))
    expect(firsts.map((first) => first.written).sort()).toEqual(["changed", "changed", "changed", "changed", "changed", "written"])
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe(firsts.find((first) => first.written === "written")!.content)
    expect((await shell('printf "# \\377\\376\\n" > "$1"')).exitCode).toBe(0)
    const invalid = await readInstructionsVersion(client, NAME, agent)
    expect(invalid.base).not.toBe(contentBase(invalid.content))
    expect(await writeInstructions(client, NAME, agent, "Over invalid UTF-8.\n", invalid.base)).toBe("written")
    const cut = await client.run(NAME, compareAndWrite(path, contentBase("Over invalid UTF-8.\n"), contentBase("A complete content.\n")), { input: "A comp" })
    expect(cut.exitCode).toBe(CONTENT_INCOMPLETE_EXIT)
    expect((await readInstructionsVersion(client, NAME, agent)).content).toBe("Over invalid UTF-8.\n")
    expect((await shell('ls -A "${1%/*}"')).stdout.split("\n").filter((entry) => entry.includes(".md.")).sort()).toEqual([`${path.slice(path.lastIndexOf("/") + 1)}.lock`])
    expect((await shell('rm -r "${1%/*}" && mv "${1%/*}.aside" "${1%/*}"')).exitCode).toBe(0)
  })

  it("detects a turn in progress and refuses updates, and reports broken tracking for an invalid marker", async () => {
    expect((await activity()).state).toBe("idle")
    await client.run(NAME, asDev(["sh", "-c", 'mkdir -p "/run/user/$(id -u)/agent-turns" && touch "/run/user/$(id -u)/agent-turns/test-session"']))
    expect((await activity()).state).toBe("broken")
    const turn = await client.run(NAME, asDev(["sh", "-c", 'nohup sleep 3600 >/dev/null 2>&1 & pid=$!; echo "$pid $(cut -d" " -f22 /proc/$pid/stat) claude active" > "/run/user/$(id -u)/agent-turns/test-session"; echo $pid']))
    const agentPid = turn.stdout.trim()
    expect((await activity()).state).toBe("busy")
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, RELEASES)))
    expect(job.steps.map((step) => step.state)).toEqual(["failed", "skipped"])
    expect(job.steps[0].error).toEqual({ code: "agentRunning", values: { agents: "claude", activity: "active" } })
    const full = await settle(registry, registry.start("fullUpdate", NAME, fullUpdateSteps(client, NAME, RELEASES)))
    expect(full.steps[0]).toMatchObject({ state: "failed", error: { code: "agentRunning" } })
    await client.run(NAME, asDev(["sh", "-c", 'echo "$1 $(cut -d" " -f22 /proc/$1/stat) codex background" > "/run/user/$(id -u)/agent-turns/test-session"', "sh", agentPid]))
    expect((await activity()).state).toBe("busy")
    await client.run(NAME, { argv: ["kill", agentPid] })
    expect((await activity()).state).toBe("idle")
    await client.run(NAME, asDev(["sh", "-c", 'echo "1 2" > "/run/user/$(id -u)/agent-turns/test-session"']))
    expect((await activity()).state).toBe("broken")
    const broken = await settle(registry, registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, RELEASES)))
    expect(broken.steps[0]).toMatchObject({ state: "failed", error: { code: "agentTrackingBroken" } })
    await client.run(NAME, asDev(["sh", "-c", 'rm -f "/run/user/$(id -u)/agent-turns/test-session"']))
  })

  it("updates the agents when no session runs", async () => {
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, RELEASES)))
    expect(job.steps.map((step) => [step.id, step.state]), job.output.slice(-2000)).toEqual([
      ["checkIdle", "done"],
      ["updateAgents", "done"],
    ])
    for (const agent of ["claude", "codex"]) {
      const version = await client.run(NAME, asDev([agent, "--version"]))
      expect(version.exitCode, `${agent}: ${version.stderr}`).toBe(0)
      expect(version.stdout).toMatch(/\d+\.\d+\.\d+/)
    }
  })

  it("runs worker update project as root", async () => {
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("fullUpdate", NAME, fullUpdateSteps(client, NAME, RELEASES)))
    expect(job.steps.map((step) => [step.id, step.state]), job.output.slice(-2000)).toEqual([
      ["checkIdle", "done"],
      ["fullUpdate", "done"],
    ])
    expect((await client.run(NAME, asDev(["claude", "--version"]))).exitCode).toBe(0)
  })

  it("sends the secrets on stdin to a freshly created container, deletes the auth key after the failed join and never exposes them", async () => {
    const key = { id: `kInvalid${randomBytes(6).toString("hex")}`, key: `tskey-auth-kInvalid-${randomBytes(12).toString("hex")}` }
    const githubToken = `ghp_invalid${randomBytes(18).toString("hex")}`
    const keys: string[] = []
    const authKeys = { create: async () => (keys.push(`create ${key.id}`), key), remove: async (id: string) => void keys.push(`remove ${id}`) }
    const throwaway = Object.create(client, {
      createFromImage: { value: (name: string, alias: string, profiles: string[], config: Record<string, string>) => client.createFromImage(name, alias, profiles, { ...config, ...THROWAWAY_CONFIG }) },
    }) as IncusClient
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("provision", FRESH, provisionSteps(throwaway, FRESH, "octocat/Hello-World", { image: TEMPLATE_IMAGE, tailnetDomain: "example.ts.net", hostname: FRESH, secrets: { githubToken, authKeys } })))
    expect(Object.fromEntries(job.steps.map((step) => [step.id, step.state])), JSON.stringify(job.steps) + job.output).toMatchObject({ create: "done", tailscale: "failed", github: "failed", clone: "skipped" })
    expect(job.steps.find((step) => step.id === "github")?.error?.code).toBe("commandFailed")
    expect(job.steps.find((step) => step.id === "tailscale")?.error?.code).toBe("commandFailed")
    expect(keys).toEqual([`create ${key.id}`, `remove ${key.id}`])
    expect(job.output).not.toMatch(/permission denied/i)
    expect(job.output).toMatch(TAILSCALE_AUTH_ERROR)
    const exposed = JSON.stringify(job) + JSON.stringify(await client.getInstance(FRESH))
    expect(exposed).not.toContain(key.key)
    expect(exposed).not.toContain(githubToken)
    const leftover = await client.run(FRESH, { argv: ["sh", "-c", `grep -rsl -e ${githubToken} -e ${key.key} /home/dev /root /var/lib/tailscale /etc /var/log; journalctl -q --no-pager -o cat | grep -cF -e ${githubToken} -e ${key.key}; true`] })
    expect(leftover.stdout).toBe("0\n")
  })

  it("keeps a silent command alive past the HTTP response timeouts", { timeout: 90000 }, async () => {
    expect(await client.run(NAME, { argv: ["sh", "-c", "sleep 40; echo still-here"] })).toMatchObject({ exitCode: 0, stdout: "still-here\n" })
  })

  it("waits for the in-container update lock before updating the agents", async () => {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const holder = (await client.run(NAME, { argv: ["sh", "-c", `setsid flock ${WORKER_LOCK} sleep 3131 >/dev/null 2>&1 & echo $!`] })).stdout.trim()
    expect(holder).toMatch(/^\d+$/)
    while ((await client.run(NAME, { argv: ["pgrep", "-P", holder, "-x", "sleep"] })).exitCode !== 0) await pause(200)
    const registry = new JobRegistry()
    const job = registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, RELEASES))!
    await pause(6000)
    expect(registry.get(job.id)!.steps.map((step) => [step.id, step.state])).toEqual([
      ["checkIdle", "done"],
      ["updateAgents", "running"],
    ])
    expect((await client.run(NAME, { argv: ["pgrep", "-f", "claude update|codex update"] })).exitCode).toBe(1)
    expect((await client.run(NAME, { argv: ["kill", "--", `-${holder}`] })).exitCode).toBe(0)
    expect((await settle(registry, job)).state).toBe("done")
  })

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const pairing = (registry: JobRegistry) => registry.start("happierPair", NAME, happierPairSteps(client, NAME, RELAY, () => happierState(client, NAME)))
  const alive = async (pid: number) => (await client.run(NAME, { argv: ["kill", "-0", String(pid)] })).exitCode === 0
  const stubRunning = async () => (await client.run(NAME, { argv: ["pgrep", "-f", "happier auth login --no-open"] })).exitCode === 0

  it("reads the relay, credentials and daemon of the container from happier status", async () => {
    await installHappierStub(client, NAME, { mode: "wait", relay: RELAY, linkServer: RELAY })
    expect(await happierState(client, NAME)).toEqual({ installed: false, active: false, authenticated: false, relay: RELAY, daemonRelay: null })
  })

  it("refuses to pair when the active Happier profile targets another relay", async () => {
    await installHappierStub(client, NAME, { mode: "wait", relay: "https://api.happier.dev", linkServer: RELAY })
    const registry = new JobRegistry()
    const job = await settle(registry, pairing(registry))
    expect(job.steps.map((step) => [step.id, step.state, step.error?.code])).toEqual([
      ["checkRelay", "failed", "wrongRelay"],
      ["pair", "skipped", undefined],
      ["verifyHappier", "skipped", undefined],
    ])
    expect(await stubRunning()).toBe(false)
  })

  it("kills the pairing whose link targets another relay, without showing the link", { timeout: 60000 }, async () => {
    await installHappierStub(client, NAME, { mode: "wait", relay: RELAY, linkServer: "https://api.happier.dev" })
    const registry = new JobRegistry()
    const job = await settle(registry, pairing(registry))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "wrongRelay", values: { url: "https://api.happier.dev" } } })
    expect(job.info.pairLink).toBeUndefined()
    expect(job.output).not.toContain("happier://")
    expect(await stubRunning()).toBe(false)
  })

  it("cancels only the processes of its own job, never a manual pairing with the same command line", { timeout: 90000 }, async () => {
    await installHappierStub(client, NAME, { mode: "wait", relay: RELAY, linkServer: RELAY })
    let manualLink = ""
    const manual = await client.exec(NAME, happierPair, { onOutput: (chunk) => (manualLink += chunk) })
    while (!/happier:\/\/\S+\s/.test(manualLink)) await pause(200)
    const manualPid = stubPid(manualLink.match(/happier:\/\/\S+/)![0])
    const registry = new JobRegistry()
    const job = pairing(registry)!
    while (!registry.get(job.id)!.info.pairLink) await pause(200)
    const jobPid = stubPid(registry.get(job.id)!.info.pairLink!)
    expect(new URL(registry.get(job.id)!.info.pairLink!).searchParams.get("server")).toBe(RELAY)
    expect(await alive(jobPid)).toBe(true)
    registry.cancel(job.id)
    const ended = await settle(registry, job)
    expect(ended.state).toBe("cancelled")
    expect(ended.steps[1].error?.code).toBe("cancelled")
    expect(await alive(jobPid)).toBe(false)
    expect(await alive(manualPid)).toBe(true)
    expect((await client.run(NAME, { argv: ["kill", "-9", String(manualPid)] })).exitCode).toBe(0)
    await manual.result
    expect(await stubRunning()).toBe(false)
  })

  it("leaves nothing behind when cancelled while its command is still starting", { timeout: 60000 }, async () => {
    await installHappierStub(client, NAME, { mode: "wait", relay: RELAY, linkServer: RELAY })
    const registry = new JobRegistry()
    const job = pairing(registry)!
    while (registry.get(job.id)!.steps[1].state !== "running") await pause(5)
    registry.cancel(job.id)
    const ended = await settle(registry, job)
    expect(ended.state).toBe("cancelled")
    expect(ended.steps[1].error?.code).toBe("cancelled")
    await pause(6000)
    expect(await stubRunning()).toBe(false)
  })

  it("reports an expired pairing request", async () => {
    await installHappierStub(client, NAME, { mode: "expire", relay: RELAY, linkServer: RELAY })
    const registry = new JobRegistry()
    const job = await settle(registry, pairing(registry))
    expect(job.steps[1]).toMatchObject({ state: "failed", error: { code: "pairingExpired" } })
  })

  it("installs the service after approval and verifies the daemon runs on the relay", { timeout: 90000 }, async () => {
    await installHappierStub(client, NAME, { mode: "approve", relay: RELAY, linkServer: RELAY })
    await client.setConfig(await assertThrowaway(client, NAME), { "user.repo": "octocat/Hello-World" })
    const registry = new JobRegistry()
    const job = await settle(registry, pairing(registry))
    expect(job.steps.map((step) => [step.id, step.state]), job.output).toEqual([
      ["checkRelay", "done"],
      ["pair", "done"],
      ["verifyHappier", "done"],
    ])
    expect(await happierState(client, NAME)).toEqual({ installed: true, active: true, authenticated: true, relay: RELAY, daemonRelay: RELAY })
  })

  it("restarts the paired daemon during the agent update and requires it active", { timeout: 300000 }, async () => {
    const invocation = async () => (await client.run(NAME, { argv: ["systemctl", "--machine=dev@", "--user", "show", "-p", "InvocationID", "--value", "happier-daemon.default.service"] })).stdout.trim()
    const before = await invocation()
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, { ...RELEASES, githubToken: "github_pat_IntegrationStubOnly0123456789abcdefghijklmnop" })))
    expect(job.steps.map((step) => [step.id, step.state]), job.output.slice(-2000)).toEqual([
      ["checkIdle", "done"],
      ["updateAgents", "done"],
    ])
    expect(job.output).toMatch(/happier stub updated to \d+\.\d+\.\d+/)
    expect(job.output).not.toContain("github_pat_IntegrationStubOnly0123456789abcdefghijklmnop")
    expect(await invocation()).not.toBe(before)
    expect((await happierState(client, NAME)) as object).toMatchObject({ active: true })
  })

  it("refuses the agent update of a paired container whose daemon unit is gone, like the worker CLI", { timeout: 300000 }, async () => {
    await client.run(NAME, { argv: ["sh", "-c", "systemctl --machine=dev@ --user disable --now happier-daemon.default.service && rm /home/dev/.config/systemd/user/happier-daemon.default.service && systemctl --machine=dev@ --user daemon-reload"] })
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("updateAgents", NAME, updateAgentsSteps(client, NAME, RELEASES)))
    expect(job.steps[1], job.output.slice(-2000)).toMatchObject({ state: "failed", error: { code: "workerFailed" } })
    expect(String(job.steps[1].error?.values?.message)).toContain("expected 'loaded enabled'")
  })

  it("refuses Remote Control without a claude.ai login", async () => {
    const registry = new JobRegistry()
    const job = await settle(registry, registry.start("remoteControlStart", NAME, remoteControlStartSteps(client, NAME, 1000)))
    expect(job.steps[0]).toMatchObject({ state: "failed", error: { code: "remoteControlNeedsClaudeAi", values: { method: "none" } } })
    expect((await remoteControlStatus(client, NAME)) as object).toMatchObject({ state: "off", installed: false })
  })

  it("finds the PATH drop-in of Remote Control that the worker CLI installs", async () => {
    expect((await client.run(NAME, { argv: ["test", "-f", REMOTE_CONTROL_DROP_IN] })).exitCode).toBe(0)
  })

  it("draws the VNC password once, privately, before publishing the agent browser, which a container off the tailnet cannot, then turns it off", { timeout: 300000 }, async () => {
    const browser = async (action: "on" | "off") => {
      const registry = new JobRegistry()
      return settle(registry, registry.start(action === "on" ? "browserOn" : "browserOff", NAME, browserSteps(client, NAME, action)))
    }
    expect(await browserStatus(client, NAME)).toEqual({ state: "off" })
    const on = await browser("on")
    expect(on.steps[0], on.output.slice(-2000)).toMatchObject({ state: "failed", error: { code: "workerFailed" } })
    expect(String(on.steps[0].error?.values?.message)).toContain(`tailscale serve cannot publish ${VNC_WS_PATH}`)
    const password = await readVncPassword(client, NAME)
    expect(password).toMatch(/^[A-Za-z0-9]{8}$/)
    expect((await client.run(NAME, { argv: ["stat", "-c", "%U:%G %a", "/home/dev/.config/tigervnc/password"] })).stdout).toBe("dev:dev 600\n")
    expect(await browserStatus(client, NAME)).toEqual({ state: "off" })
    const off = await browser("off")
    expect(off.state, off.output).toBe("done")
    expect(off.output).toContain("agent browser off")
    expect(await browserStatus(client, NAME)).toEqual({ state: "off" })
    await browser("on")
    expect(await readVncPassword(client, NAME)).toBe(password)
    await browser("off")
    expect((await client.run(NAME, { argv: ["sh", "-c", "pgrep -u dev -x Xtigervnc; pgrep -u dev -f google-chrome-stable"] })).stdout).toBe("")
  })

  it("resets the agent browser profile through worker, never during an agent turn nor with broken tracking", { timeout: 120000 }, async () => {
    const seed = () => client.run(NAME, asDev(["sh", "-c", 'mkdir -p "$1" && echo session > "$1/Cookies"', "sh", AGENT_PROFILE]))
    const profile = async () => (await client.run(NAME, { argv: ["test", "-e", `${AGENT_PROFILE}/Cookies`] })).exitCode === 0
    const reset = async () => {
      const registry = new JobRegistry()
      return settle(registry, registry.start("browserReset", NAME, browserSteps(client, NAME, "reset")))
    }
    expect((await seed()).exitCode).toBe(0)
    const turn = await client.run(NAME, asDev(["sh", "-c", 'mkdir -p "/run/user/$(id -u)/agent-turns" && nohup sleep 600 >/dev/null 2>&1 & pid=$!; echo "$pid $(cut -d" " -f22 /proc/$pid/stat) claude active" > "/run/user/$(id -u)/agent-turns/reset-test"; echo $pid']))
    try {
      expect((await reset()).steps[0]).toMatchObject({ state: "failed", error: { code: "agentRunning" } })
      expect(await profile()).toBe(true)
      await client.run(NAME, asDev(["sh", "-c", 'echo broken > "/run/user/$(id -u)/agent-turns/reset-test"']))
      expect((await reset()).steps[0]).toMatchObject({ state: "failed", error: { code: "agentTrackingBroken" } })
      expect(await profile()).toBe(true)
    } finally {
      await client.run(NAME, { argv: ["sh", "-c", 'kill "$1"; rm -f /run/user/*/agent-turns/reset-test', "sh", turn.stdout.trim()] })
    }
    const done = await reset()
    expect(done.state, done.output).toBe("done")
    expect(done.output).toContain("agent Chrome profile wiped")
    expect((await client.run(NAME, { argv: ["test", "-e", AGENT_PROFILE] })).exitCode).toBe(1)
  })

  it("reads the tool versions of the container, and reports a list not generated yet", async () => {
    const existing = await client.readFile(NAME, "/var/lib/worker-tools/versions.json")
    if (existing !== null) expect(parseToolVersions(existing).tools.length).toBeGreaterThan(0)
    await client.run(NAME, { argv: ["sh", "-c", 'mkdir -p /var/lib/worker-tools && mv /var/lib/worker-tools/versions.json /var/lib/worker-tools/versions.json.kept 2>/dev/null; true'] })
    try {
      expect(await readToolVersions(client, NAME)).toBeNull()
      expect((await client.run(NAME, { argv: ["sh", "-c", 'printf \'{"generated":"2026-10-03T19:00:00Z","tools":[{"name":"Node.js","version":"24.11.0"}]}\' > /var/lib/worker-tools/versions.json'] })).exitCode).toBe(0)
      expect(await readToolVersions(client, NAME)).toEqual({ generated: "2026-10-03T19:00:00Z", tools: [{ name: "Node.js", version: "24.11.0" }] })
    } finally {
      await client.run(NAME, { argv: ["sh", "-c", "rm -f /var/lib/worker-tools/versions.json; [ ! -e /var/lib/worker-tools/versions.json.kept ] || mv /var/lib/worker-tools/versions.json.kept /var/lib/worker-tools/versions.json"] })
    }
  })

  it("trusts the clone once with a guarded rewrite, refuses while Claude runs or on an invalid file", { timeout: 60000 }, async () => {
    const directory = "/home/dev/src/remote-control-test"
    const other = "/home/dev/src/remote-control-other"
    const prepare = await client.run(NAME, asDev(["sh", "-c", 'git init -q "$1" && git init -q "$2"', "sh", directory, other]))
    expect(prepare.exitCode, prepare.stderr).toBe(0)
    expect((await client.run(NAME, repositoryTrusted(directory))).exitCode).toBe(1)
    expect((await client.run(NAME, trustRepository(directory))).exitCode).toBe(0)
    expect((await client.run(NAME, repositoryTrusted(directory))).exitCode).toBe(0)
    const config = JSON.parse((await client.run(NAME, asDev(["cat", "/home/dev/.claude.json"]))).stdout) as { remoteDialogSeen: boolean; projects: Record<string, { hasTrustDialogAccepted: boolean }> }
    expect(config.remoteDialogSeen).toBe(true)
    expect(Object.keys(config.projects)).toEqual([directory])
    const inode = async () => (await client.run(NAME, { argv: ["stat", "-c", "%i", "/home/dev/.claude.json"] })).stdout
    const before = await inode()
    const fakeClaude = await client.run(NAME, asDev(["sh", "-c", 'cp /usr/bin/sleep /tmp/claude && nohup /tmp/claude 120 >/dev/null 2>&1 & echo $!']))
    try {
      expect((await client.run(NAME, trustRepository(directory))).exitCode).toBe(0)
      expect(await inode()).toBe(before)
      expect((await client.run(NAME, trustRepository(other))).exitCode).toBe(CLAUDE_RUNNING_EXIT)
      expect((await client.run(NAME, repositoryTrusted(other))).exitCode).toBe(1)
    } finally {
      await client.run(NAME, { argv: ["sh", "-c", 'kill "$1"; rm -f /tmp/claude', "sh", fakeClaude.stdout.trim()] })
    }
    expect((await client.run(NAME, asDev(["sh", "-c", 'cp -p "$HOME/.claude.json" /tmp/claude.json.kept && : > "$HOME/.claude.json"']))).exitCode).toBe(0)
    try {
      expect((await client.run(NAME, trustRepository(other))).exitCode).toBe(CLAUDE_CONFIG_INVALID_EXIT)
    } finally {
      expect((await client.run(NAME, asDev(["sh", "-c", 'cat /tmp/claude.json.kept > "$HOME/.claude.json" && rm /tmp/claude.json.kept']))).exitCode).toBe(0)
    }
    expect((await client.run(NAME, repositoryTrusted(directory))).exitCode).toBe(0)
  })

  it("runs the Remote Control unit, which fails without a claude.ai login and stays failed after its start limit", { timeout: 180000 }, async () => {
    const directory = "/home/dev/src/remote-control-test"
    expect((await client.run(NAME, writeRemoteControlUnit(directory))).exitCode).toBe(0)
    expect((await client.run(NAME, startRemoteControl)).exitCode).toBe(0)
    const failed = async () => (await client.run(NAME, { argv: ["systemctl", "--machine=dev@", "--user", "show", "-p", "ActiveState", "-p", "NRestarts", "claude-remote-control.service"] })).stdout
    let properties = await failed()
    for (let attempt = 0; attempt < 120 && !properties.includes("ActiveState=failed"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      properties = await failed()
    }
    expect(properties).toContain("ActiveState=failed")
    expect(properties).toContain(`NRestarts=${REMOTE_CONTROL_START_LIMIT.burst}`)
    await new Promise((resolve) => setTimeout(resolve, (REMOTE_CONTROL_START_LIMIT.restartSec + 5) * 1000))
    expect(await failed()).toBe(properties)
    const status = await remoteControlStatus(client, NAME)
    expect(status).toMatchObject({ state: "failing", installed: true, authMethod: "none" })
    expect("error" in status ? "" : status.log).toMatch(/logged in/i)
  })

  it("deletion wins over a running update: marks, cancels it, logs out of every account, deletes, purges its telemetry, then records it", { timeout: 300000 }, async () => {
    const received: { path: string | undefined; body: string }[] = []
    const collector = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk: Buffer) => (body += chunk.toString()))
      request.on("end", () => {
        received.push({ path: request.url, body })
        response.writeHead(200, { "content-type": "application/json" }).end("{}")
      })
    })
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve))
    const { port } = collector.address() as AddressInfo
    const login = await client.run(NAME, asDev(["sh", "-c", `timeout 60 supabase login --token sbp_${"0".repeat(40)} </dev/null && mkdir -p "$HOME/.local/share/com.vercel.cli" && printf '{"token":"invalid"}' > "$HOME/.local/share/com.vercel.cli/auth.json"`]))
    expect(login.exitCode, login.stderr).toBe(0)
    const registry = new JobRegistry()
    await client.run(NAME, { argv: ["sh", "-c", `nohup flock ${WORKER_LOCK} sleep 600 >/dev/null 2>&1 &`] })
    while ((await client.run(NAME, { argv: ["pgrep", "-f", `flock ${WORKER_LOCK} sleep 600`] })).exitCode !== 0) await new Promise((resolve) => setTimeout(resolve, 200))
    const update = registry.start("fullUpdate", NAME, fullUpdateSteps(client, NAME, RELEASES))!
    while ((await client.run(NAME, { argv: ["pgrep", "-f", "worker update project"] })).exitCode !== 0) {
      expect(registry.get(update.id)!.state, registry.get(update.id)!.output.slice(-1500)).toBe("running")
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    const removal = registry.start("delete", NAME, deleteSteps(client, await assertThrowaway(client, NAME), { stopRunningJobs: () => registry.stopJobs(NAME, PREEMPTED_BY_DELETE), purgeTelemetry, recordDeletion: (event) => sendDeletionEvent(`http://127.0.0.1:${port}/v1/logs`, otlpChannel(), event), deleteTailscaleNode: async (nodeId) => {
      throw new Error(`a test container never joins the tailnet, yet node ${nodeId} was to be removed`)
    } }), { alongside: PREEMPTED_BY_DELETE })
    let marked = false
    while (!marked && registry.get(removal!.id)!.state === "running") {
      const config = (await client.getInstance(NAME))?.config
      marked = config?.["user.worker-state"] === "deleting"
      if (marked) expect(config?.["user.worker-refresh"]).toBe("skip")
      if (!marked) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const job = await settle(registry, removal)
    expect(marked).toBe(true)
    expect(registry.get(update.id)!.state).toBe("cancelled")
    expect(registry.get(update.id)!.steps.flatMap((step) => codes(step.error)).filter((code) => code === "processesNotStopped" || code === "sliceNotStopped")).toEqual([])
    expect(job.steps.map((step) => [step.id, step.state]), job.output.slice(-2000)).toEqual([
      ["readTailscaleNode", "done"],
      ["mark", "done"],
      ["stopJobs", "done"],
      ["stopRemoteControl", "done"],
      ["logoutClaude", "skipped"],
      ["logoutCodex", "skipped"],
      ["logoutHappier", "done"],
      ["logoutGithub", "skipped"],
      ["logoutVercel", "done"],
      ["logoutSupabase", "done"],
      ["logoutTwg", "skipped"],
      ["delete", "done"],
      ["deleteTailscaleDevice", "skipped"],
      ["purgeTelemetry", "done"],
      ["recordDeletion", "done"],
    ])
    expect(await client.getInstance(NAME)).toBeNull()
    collector.close()
    expect(received.map(({ path }) => path)).toEqual(["/v1/logs"])
    expect(received[0].body).toContain(`"stringValue":"${NAME}"`)
    expect(received[0].body).toContain('"stringValue":"project.deleted"')
  })
})
