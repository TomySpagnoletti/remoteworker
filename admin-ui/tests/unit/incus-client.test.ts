import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { Agent, MockAgent } from "undici"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Admission } from "@/lib/bounded-request"
import { asDev, compareAndWrite, INSTRUCTION_FILES, MISSING_FILE_BASE } from "@/lib/worker/commands"
import { execRequestBody, FILE_READ_LIMIT_BYTES, fileWriteHeaders, filePath, IncusClient, IncusError, instancePath, OutputCollector, parseFileInfo, parseIncusModified, scopedPath, STREAM_CAP_BYTES } from "@/lib/incus/client"

const ORIGIN = "https://incus.test:8443"
const DEADLINE_MS = 300

const sync = (metadata: unknown) => ({ type: "sync", status_code: 200, error_code: 0, error: "", operation: "", metadata })
const async = (operation: string) => ({ type: "async", status_code: 100, error_code: 0, error: "", operation, metadata: {} })
const failure = (code: number, message: string) => ({ type: "error", status_code: 0, error_code: code, error: message, operation: "", metadata: null })

let agent: MockAgent
let client: IncusClient

beforeEach(() => {
  agent = new MockAgent()
  agent.disableNetConnect()
  client = new IncusClient(ORIGIN, "projects", { dispatcher: agent, admission: new Admission(8) }, agent, DEADLINE_MS)
})

afterEach(async () => {
  agent.assertNoPendingInterceptors()
  await agent.close()
})

describe("request building", () => {
  it("encodes instance names and file paths", () => {
    expect(instancePath("a b/c")).toBe("/1.0/instances/a%20b%2Fc")
    expect(filePath("p", "/home/dev/.claude/CLAUDE.md")).toBe("/1.0/instances/p/files?path=%2Fhome%2Fdev%2F.claude%2FCLAUDE.md")
  })

  it("builds a non-interactive websocket exec with argv untouched", () => {
    const argv = ["gh", "repo", "clone", "o/r; rm -rf /", "/home/dev/r"]
    expect(execRequestBody({ argv, cwd: "/home/dev" })).toEqual({ command: argv, cwd: "/home/dev", environment: {}, "wait-for-websocket": true, interactive: false })
  })

  it("scopes every path to the Incus project", () => {
    expect(scopedPath("/1.0/instances", "projects")).toBe("/1.0/instances?project=projects")
    expect(scopedPath("/1.0/instances?recursion=2", "projects")).toBe("/1.0/instances?recursion=2&project=projects")
  })

  it("builds file write headers with owner and mode", () => {
    expect(fileWriteHeaders({ uid: 1001, gid: 1001, mode: "0644" })).toEqual({
      "content-type": "application/octet-stream",
      "x-incus-uid": "1001",
      "x-incus-gid": "1001",
      "x-incus-mode": "0644",
      "x-incus-type": "file",
      "x-incus-write": "overwrite",
    })
  })
})

describe("IncusClient", () => {
  it("lists instances with their state", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances?recursion=1", "projects"), method: "GET" }).reply(200, sync([{ name: "alpha", status: "Running" }]))
    expect(await client.listInstances()).toEqual([{ name: "alpha", status: "Running" }])
  })

  it("returns null for a missing instance", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances/ghost", "projects"), method: "GET" }).reply(404, failure(404, "Instance not found"))
    expect(await client.getInstance("ghost")).toBeNull()
  })

  it("raises other API errors", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances/alpha", "projects"), method: "GET" }).reply(403, failure(403, "Certificate is restricted"))
    await expect(client.getInstance("alpha")).rejects.toEqual(new IncusError("Certificate is restricted", 403))
  })

  it("creates from the seed image alias and waits for the operation", async () => {
    let sent: unknown
    const pool = agent.get(ORIGIN)
    pool
      .intercept({
        path: scopedPath("/1.0/instances", "projects"),
        method: "POST",
        body: (body) => {
          sent = JSON.parse(body)
          return true
        },
      })
      .reply(202, async("/1.0/operations/op1"))
    pool.intercept({ path: scopedPath("/1.0/operations/op1/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op1", status_code: 103, err: "", metadata: null }))
    pool.intercept({ path: scopedPath("/1.0/operations/op1/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op1", status_code: 200, err: "", metadata: null }))
    await client.createFromImage("t-ui-x", "template", ["default", "project"], { "user.worker-refresh": "skip" })
    expect(sent).toEqual({ name: "t-ui-x", source: { type: "image", alias: "template" }, profiles: ["default", "project"], config: { "user.worker-refresh": "skip" } })
  })

  it("cancels a cancellable operation on abort and waits for it before rejecting", async () => {
    const pool = agent.get(ORIGIN)
    const controller = new AbortController()
    const order: string[] = []
    pool.intercept({ path: scopedPath("/1.0/instances", "projects"), method: "POST" }).reply(202, async("/1.0/operations/op3"))
    pool
      .intercept({ path: scopedPath("/1.0/operations/op3/wait?timeout=5", "projects"), method: "GET" })
      .reply(() => {
        controller.abort(new Error("stop"))
        order.push("poll")
        return { statusCode: 200, data: sync({ id: "op3", status_code: 103, err: "", may_cancel: true, metadata: null }) }
      })
    pool.intercept({ path: scopedPath("/1.0/operations/op3", "projects"), method: "DELETE" }).reply(() => {
      order.push("delete")
      return { statusCode: 200, data: sync(null) }
    })
    pool.intercept({ path: scopedPath("/1.0/operations/op3/wait?timeout=5", "projects"), method: "GET" }).reply(() => {
      order.push("settled")
      return { statusCode: 200, data: sync({ id: "op3", status_code: 401, err: "cancelled", metadata: null }) }
    })
    await expect(client.createFromImage("t-ui-x", "template", ["default", "project"], {}, { signal: controller.signal })).rejects.toThrow("stop")
    expect(order).toEqual(["poll", "delete", "settled"])
  })

  it("does not cancel an uncancellable operation but waits for it before rejecting", async () => {
    const pool = agent.get(ORIGIN)
    const controller = new AbortController()
    pool.intercept({ path: scopedPath("/1.0/instances/a/state", "projects"), method: "PUT" }).reply(202, async("/1.0/operations/op4"))
    pool
      .intercept({ path: scopedPath("/1.0/operations/op4/wait?timeout=5", "projects"), method: "GET" })
      .reply(() => {
        controller.abort(new Error("stop"))
        return { statusCode: 200, data: sync({ id: "op4", status_code: 103, err: "", may_cancel: false, metadata: null }) }
      })
    pool.intercept({ path: scopedPath("/1.0/operations/op4/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op4", status_code: 200, err: "", metadata: null }))
    await expect(client.changeState("a", "start", false, { signal: controller.signal })).rejects.toThrow("stop")
  })

  it("gives up on an operation past its total deadline", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath("/1.0/instances/a", "projects"), method: "DELETE" }).reply(202, async("/1.0/operations/op5"))
    pool.intercept({ path: scopedPath("/1.0/operations/op5/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op5", status_code: 103, err: "", may_cancel: false, metadata: null }))
    pool.intercept({ path: scopedPath("/1.0/operations/op5/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op5", status_code: 400, err: "gone", metadata: null }))
    await expect(client.deleteInstance("a", { deadlineMs: 0 })).rejects.toMatchObject({ status: 408 })
  })

  it("reads the operation directly when the bounded wait times out", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath("/1.0/instances/a/state", "projects"), method: "PUT" }).reply(202, async("/1.0/operations/op6"))
    pool.intercept({ path: scopedPath("/1.0/operations/op6/wait?timeout=5", "projects"), method: "GET" }).reply(504, failure(504, "context deadline exceeded"))
    pool.intercept({ path: scopedPath("/1.0/operations/op6", "projects"), method: "GET" }).reply(200, sync({ id: "op6", status_code: 103, err: "", metadata: null }))
    pool.intercept({ path: scopedPath("/1.0/operations/op6/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op6", status_code: 200, err: "", metadata: null }))
    await client.changeState("a", "start")
  })

  it("refuses to start an operation once aborted", async () => {
    const controller = new AbortController()
    controller.abort(new Error("already"))
    await expect(client.changeState("a", "stop", true, { signal: controller.signal })).rejects.toThrow("already")
  })

  it("surfaces a failed operation", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath("/1.0/instances/a/state", "projects"), method: "PUT" }).reply(202, async("/1.0/operations/op2"))
    pool.intercept({ path: scopedPath("/1.0/operations/op2/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op2", status_code: 400, err: "boom", metadata: null }))
    await expect(client.changeState("a", "start")).rejects.toEqual(new IncusError("boom", 400))
  })

  it("sends a forced stop then a delete", async () => {
    let stateBody: unknown
    const pool = agent.get(ORIGIN)
    pool
      .intercept({
        path: scopedPath("/1.0/instances/a/state", "projects"),
        method: "PUT",
        body: (body) => {
          stateBody = JSON.parse(body)
          return true
        },
      })
      .reply(200, sync(null))
    pool.intercept({ path: scopedPath("/1.0/instances/a", "projects"), method: "DELETE" }).reply(200, sync(null))
    await client.changeState("a", "stop", true)
    await client.deleteInstance("a")
    expect(stateBody).toEqual({ action: "stop", force: true, timeout: 30 })
  })

  it("patches configuration keys", async () => {
    let sent: unknown
    agent
      .get(ORIGIN)
      .intercept({
        path: scopedPath("/1.0/instances/a", "projects"),
        method: "PATCH",
        body: (body) => {
          sent = JSON.parse(body)
          return true
        },
      })
      .reply(200, sync(null))
    await client.setConfig("a", { "user.worker-refresh": "skip" })
    expect(sent).toEqual({ config: { "user.worker-refresh": "skip" } })
  })

  it("reads a file and returns null when it is missing", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath(filePath("a", "/f"), "projects"), method: "GET" }).reply(200, "hello\n", { headers: { "x-incus-type": "file", "x-incus-uid": "1001", "x-incus-gid": "1001", "x-incus-mode": "0644" } })
    pool.intercept({ path: scopedPath(filePath("a", "/g"), "projects"), method: "GET" }).reply(404, failure(404, "not found"))
    expect(await client.readFile("a", "/f")).toBe("hello\n")
    expect(await client.readFile("a", "/g")).toBeNull()
  })

  it("raises the message of an Incus error envelope on a failed file read, the raw body otherwise", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath(filePath("a", "/f"), "projects"), method: "GET" }).reply(500, failure(500, "read failed"))
    pool.intercept({ path: scopedPath(filePath("a", "/g"), "projects"), method: "GET" }).reply(502, "bad gateway")
    await expect(client.readFile("a", "/f")).rejects.toMatchObject({ message: "read failed", status: 500 })
    await expect(client.readFile("a", "/g")).rejects.toMatchObject({ message: "bad gateway", status: 502 })
  })

  it("reads a file of exactly the limit and aborts one byte beyond", async () => {
    const pool = agent.get(ORIGIN)
    const headers = { "x-incus-type": "file" }
    pool.intercept({ path: scopedPath(filePath("a", "/max"), "projects"), method: "GET" }).reply(200, "a".repeat(FILE_READ_LIMIT_BYTES), { headers })
    pool.intercept({ path: scopedPath(filePath("a", "/big"), "projects"), method: "GET" }).reply(200, "a".repeat(FILE_READ_LIMIT_BYTES + 1), { headers })
    expect((await client.readFile("a", "/max"))?.length).toBe(FILE_READ_LIMIT_BYTES)
    await expect(client.readFile("a", "/big")).rejects.toMatchObject({ status: 413 })
  })

  it("refuses to read a directory as a file", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath(filePath("a", "/d"), "projects"), method: "GET" }).reply(200, sync(["x"]), { headers: { "x-incus-type": "directory" } })
    await expect(client.readFile("a", "/d")).rejects.toBeInstanceOf(IncusError)
  })

  it("reads the owner of a path", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath(filePath("a", "/home/dev"), "projects"), method: "GET" }).reply(200, sync([]), { headers: { "x-incus-type": "directory", "x-incus-uid": "1001", "x-incus-gid": "1002", "x-incus-mode": "0750" } })
    expect(await client.fileOwner("a", "/home/dev")).toEqual({ uid: 1001, gid: 1002, mode: "0750" })
  })

  it("writes a file with owner, mode and overwrite headers", async () => {
    let headers: Record<string, string> = {}
    let body = ""
    agent
      .get(ORIGIN)
      .intercept({
        path: scopedPath(filePath("a", "/home/dev/.claude/CLAUDE.md"), "projects"),
        method: "POST",
        headers: (given) => {
          headers = given as Record<string, string>
          return true
        },
        body: (given) => {
          body = given
          return true
        },
      })
      .reply(200, sync({}))
    await client.writeFile("a", "/home/dev/.claude/CLAUDE.md", "# rules\n", { uid: 1001, gid: 1001, mode: "0644" })
    expect(body).toBe("# rules\n")
    expect(headers).toMatchObject({ "x-incus-uid": "1001", "x-incus-gid": "1001", "x-incus-mode": "0644", "x-incus-type": "file", "x-incus-write": "overwrite" })
  })

  it("raises when exec cannot start", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances/a/exec", "projects"), method: "POST" }).reply(400, failure(400, "Instance is not running"))
    await expect(client.exec("a", { argv: ["true"] })).rejects.toEqual(new IncusError("Instance is not running", 400))
  })

  it("gives up on a request without headers at the absolute deadline", async () => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances/a", "projects"), method: "GET" }).reply(200, sync({})).delay(DEADLINE_MS * 5)
    const started = Date.now()
    await expect(client.getInstance("a")).rejects.toMatchObject({ status: 408 })
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS * 3)
  })

  it.each([
    ["a one-line script wrapped for dev", asDev(["bash", "-c", "sleep 1", "bash"]), "dev sleep"],
    ["the save script of an instruction file", compareAndWrite(INSTRUCTION_FILES.claude, MISSING_FILE_BASE, MISSING_FILE_BASE), `save of ${INSTRUCTION_FILES.claude}`],
  ])("gives up on the exec request of %s at its deadline, named by the label of the caller only", async (_, command, label) => {
    agent.get(ORIGIN).intercept({ path: scopedPath("/1.0/instances/a/exec", "projects"), method: "POST" }).reply(202, async("/1.0/operations/op7")).delay(DEADLINE_MS * 5)
    const started = Date.now()
    await expect(client.run("a", command, { deadline: { ms: 50, label } })).rejects.toMatchObject({ status: 408, message: `${label}: deadline of 50 ms exceeded` })
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS)
  })

  it("waits for the exec operation to end before rejecting when its streams cannot open", async () => {
    const pool = agent.get(ORIGIN)
    const order: string[] = []
    pool.intercept({ path: scopedPath("/1.0/instances/a/exec", "projects"), method: "POST" }).reply(202, { ...async("/1.0/operations/op8"), metadata: { id: "op8", status_code: 103, err: "", metadata: { fds: { control: "c", "0": "i", "1": "o", "2": "e" } } } })
    pool.intercept({ path: scopedPath("/1.0/operations/op8/wait?timeout=5", "projects"), method: "GET" }).reply(() => {
      order.push("settled")
      return { statusCode: 200, data: sync({ id: "op8", status_code: 400, err: "Timed out waiting for websockets to connect", metadata: null }) }
    })
    await expect(client.exec("a", { argv: ["true"] }).then(() => order.push("returned"), () => order.push("rejected"))).resolves.toBeDefined()
    expect(order).toEqual(["settled", "rejected"])
  })
})

describe("exec streams", () => {
  it("open their WebSocket upgrades on the stream dispatcher, never on the admitted request pool", async () => {
    const upgrades: string[] = []
    const server = createServer()
    server.on("upgrade", (request, socket) => {
      upgrades.push(request.url ?? "")
      socket.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const requests = new MockAgent()
    requests.disableNetConnect()
    const streams = new Agent()
    const admission = new Admission(1)
    const pool = requests.get(origin)
    pool.intercept({ path: scopedPath("/1.0/instances/a/exec", "projects"), method: "POST" }).reply(202, { ...async("/1.0/operations/op9"), metadata: { id: "op9", status_code: 103, err: "", metadata: { fds: { control: "c", "0": "i", "1": "o", "2": "e" } } } })
    pool.intercept({ path: scopedPath("/1.0/operations/op9/wait?timeout=5", "projects"), method: "GET" }).reply(200, sync({ id: "op9", status_code: 400, err: "Timed out waiting for websockets to connect", metadata: null }))
    try {
      await expect(new IncusClient(origin, "projects", { dispatcher: requests, admission }, streams, DEADLINE_MS).exec("a", { argv: ["true"] })).rejects.toMatchObject({ message: "cannot open exec stream" })
      expect(upgrades.map((url) => new URL(url, origin).searchParams.get("secret")).sort()).toEqual(["c", "e", "i", "o"])
      expect(admission.pending).toBe(0)
      requests.assertNoPendingInterceptors()
    } finally {
      await Promise.all([requests.close(), streams.close()])
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe("absolute request deadline against a real socket", () => {
  let server: Server
  let origin: string
  let requestSocketClosed: Promise<void>

  beforeEach(async () => {
    server = createServer((request, response) => {
      requestSocketClosed = new Promise((resolve) => request.socket.once("close", () => resolve()))
      response.writeHead(200, { "content-type": "application/json" })
      response.write('{"type":"sync","metadata":')
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  it("covers a body that never completes and closes its connection", async () => {
    const dispatcher = new Agent({ headersTimeout: 60_000, bodyTimeout: 60_000 })
    const slow = new IncusClient(origin, "projects", { dispatcher, admission: new Admission(8) }, dispatcher, DEADLINE_MS)
    const started = Date.now()
    await expect(slow.getInstance("a")).rejects.toMatchObject({ status: 408 })
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS * 3)
    await expect(Promise.race([requestSocketClosed.then(() => "closed"), new Promise((resolve) => setTimeout(() => resolve("open"), 200))])).resolves.toBe("closed")
    await dispatcher.close()
  })
})

describe("OutputCollector", () => {
  const bytes = (text: string) => new TextEncoder().encode(text)

  it("keeps everything below the cap", () => {
    const collector = new OutputCollector(16)
    collector.push(bytes("hello "))
    collector.push(bytes("world"))
    expect(collector.text()).toBe("hello world")
  })

  it("keeps only the last cap bytes", () => {
    const collector = new OutputCollector(8)
    for (const chunk of ["0123", "4567", "89ab", "cdef"]) collector.push(bytes(chunk))
    expect(collector.text()).toBe("89abcdef")
    const single = new OutputCollector(4)
    single.push(bytes("0123456789"))
    expect(single.text()).toBe("6789")
  })

  it("caps a 3 MiB stream at 1 MiB", () => {
    const collector = new OutputCollector(STREAM_CAP_BYTES)
    for (let i = 0; i < 48; i++) collector.push(new Uint8Array(64 * 1024).fill(97 + (i % 26)))
    const text = collector.text()
    expect(text.length).toBe(STREAM_CAP_BYTES)
    expect(text.endsWith("v".repeat(64 * 1024))).toBe(true)
  })

  it("streams decoded chunks, including UTF-8 split across chunks", () => {
    const seen: string[] = []
    const collector = new OutputCollector(64, (chunk) => seen.push(chunk))
    const encoded = bytes("é")
    collector.push(encoded.subarray(0, 1))
    collector.push(encoded.subarray(1))
    expect(seen.join("")).toBe("é")
  })

  it("survives a throwing listener", () => {
    const collector = new OutputCollector(64, () => {
      throw new Error("listener bug")
    })
    expect(() => collector.push(bytes("x"))).not.toThrow()
    expect(collector.text()).toBe("x")
  })
})

describe("file metadata", () => {
  const modified = "2026-09-22 17:41:21 +0000 UTC"

  it("parses the modification time Incus formats like Go, with or without fraction and in any zone", () => {
    expect(parseIncusModified(modified)).toBe("2026-09-22T17:41:21.000Z")
    expect(parseIncusModified("2026-09-22 19:41:21.5 +0200 CEST")).toBe("2026-09-22T17:41:21.500Z")
    expect(parseIncusModified("2026-09-22 12:11:21.123456789 -0530 X")).toBe("2026-09-22T17:41:21.123Z")
    expect(() => parseIncusModified("2026-09-22T17:41:21Z")).toThrow(IncusError)
  })

  it("reads type, size and date, and refuses an unknown type or a file without length", () => {
    expect(parseFileInfo({ "x-incus-type": "file", "x-incus-modified": modified, "content-length": "42" })).toEqual({ type: "file", size: 42, modified: "2026-09-22T17:41:21.000Z" })
    expect(parseFileInfo({ "x-incus-type": "directory", "x-incus-modified": modified })).toEqual({ type: "directory", size: null, modified: "2026-09-22T17:41:21.000Z" })
    expect(parseFileInfo({ "x-incus-type": "symlink", "x-incus-modified": modified })).toMatchObject({ type: "symlink", size: null })
    expect(() => parseFileInfo({ "x-incus-type": "fifo", "x-incus-modified": modified })).toThrow("X-Incus-Type")
    expect(() => parseFileInfo({ "x-incus-type": "file", "x-incus-modified": modified })).toThrow("Content-Length")
    expect(() => parseFileInfo({ "x-incus-type": "file", "x-incus-modified": modified, "content-length": "" })).toThrow("Content-Length")
  })

  it("asks metadata with HEAD, null when missing, an error otherwise", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath(filePath("a", "/f"), "projects"), method: "HEAD" }).reply(200, "", { headers: { "x-incus-type": "file", "x-incus-modified": modified, "content-length": "7" } })
    pool.intercept({ path: scopedPath(filePath("a", "/g"), "projects"), method: "HEAD" }).reply(404, "")
    pool.intercept({ path: scopedPath(filePath("a", "/h"), "projects"), method: "HEAD" }).reply(500, "")
    expect(await client.fileInfo("a", "/f")).toEqual({ type: "file", size: 7, modified: "2026-09-22T17:41:21.000Z" })
    expect(await client.fileInfo("a", "/g")).toBeNull()
    await expect(client.fileInfo("a", "/h")).rejects.toMatchObject({ status: 500 })
  })

  it("lists a directory and refuses anything else", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath(filePath("a", "/d"), "projects"), method: "GET" }).reply(200, sync(["x", ".y"]), { headers: { "x-incus-type": "directory" } })
    pool.intercept({ path: scopedPath(filePath("a", "/f"), "projects"), method: "GET" }).reply(200, "content", { headers: { "x-incus-type": "file" } })
    pool.intercept({ path: scopedPath(filePath("a", "/m"), "projects"), method: "GET" }).reply(404, failure(404, "not found"))
    pool.intercept({ path: scopedPath(filePath("a", "/bad"), "projects"), method: "GET" }).reply(200, sync([1]), { headers: { "x-incus-type": "directory" } })
    expect(await client.listDirectory("a", "/d")).toEqual(["x", ".y"])
    await expect(client.listDirectory("a", "/f")).rejects.toMatchObject({ status: 400 })
    await expect(client.listDirectory("a", "/m")).rejects.toMatchObject({ status: 404 })
    await expect(client.listDirectory("a", "/bad")).rejects.toMatchObject({ status: 502 })
  })

  it("deletes a file, a missing one being already gone", async () => {
    const pool = agent.get(ORIGIN)
    pool.intercept({ path: scopedPath(filePath("a", "/f"), "projects"), method: "DELETE" }).reply(200, sync({}))
    pool.intercept({ path: scopedPath(filePath("a", "/g"), "projects"), method: "DELETE" }).reply(404, failure(404, "not found"))
    pool.intercept({ path: scopedPath(filePath("a", "/h"), "projects"), method: "DELETE" }).reply(500, failure(500, "busy"))
    await client.deleteFile("a", "/f")
    await client.deleteFile("a", "/g")
    await expect(client.deleteFile("a", "/h")).rejects.toThrow("busy")
  })
})
