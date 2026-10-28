import { randomBytes, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, type Stats } from "node:fs"
import { createServer, type Server } from "node:https"
import type { IncomingMessage, ServerResponse } from "node:http"
import { WebSocketServer, type WebSocket } from "ws"
import { runFixture } from "./exec"
import { FIXTURE_CERTS, FIXTURE_INSTANCES, inRootfs } from "./paths"
import { instanceOf, readProject, recordRequest } from "./world"

type Operation = { id: string; instance: string; argv: string[]; secrets: Record<"0" | "1" | "2" | "control", string>; sockets: Partial<Record<"0" | "1" | "2" | "control", WebSocket>>; stdin: Buffer[]; stdinEnded: boolean; delayed: boolean; exitCode: number | null; done: Promise<void>; finish(): void }

const PROJECT_MEMORY_GIB = 24
const INSTANCE_LIMIT = 4

const sync = (metadata: unknown) => JSON.stringify({ type: "sync", status: "Success", status_code: 200, operation: "", error_code: 0, error: "", metadata })
const failure = (code: number, error: string) => JSON.stringify({ type: "error", status: "", status_code: 0, operation: "", error_code: code, error, metadata: null })

function modified(stats: Stats): string {
  const date = stats.mtime.toISOString()
  return `${date.slice(0, 10)} ${date.slice(11, 19)}.${date.slice(20, 23)}000000 +0000 UTC`
}

function lstat(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

function names(): string[] {
  return readdirSync(FIXTURE_INSTANCES).sort()
}

function operationStatus(operation: Operation) {
  return { id: operation.id, class: "websocket", status_code: operation.exitCode === null ? 103 : 200, err: "", may_cancel: false, metadata: operation.exitCode === null ? { fds: operation.secrets } : { return: operation.exitCode } }
}

export function startFakeIncus(port: number): Promise<Server> {
  const operations = new Map<string, Operation>()
  const sockets = new WebSocketServer({ noServer: true })

  const reply = (response: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(body)

  function files(request: IncomingMessage, response: ServerResponse, instance: string, path: string) {
    if (request.method === "GET") recordRequest(instance, `read ${path}`)
    if (request.method === "GET" && readProject(instance).unreadable?.includes(path)) return reply(response, 500, failure(500, `fixture Incus: reading ${path} failed`))
    let host: string
    try {
      host = inRootfs(instance, path)
    } catch (error) {
      request.resume()
      return reply(response, 403, failure(403, (error as Error).message))
    }
    const stats = lstat(host)
    if (request.method === "POST") {
      const mode = Number.parseInt(String(request.headers["x-incus-mode"]), 8)
      if (request.headers["x-incus-type"] === "directory") {
        if (stats && !stats.isDirectory()) return request.resume().on("end", () => reply(response, 400, failure(400, `fixture Incus: ${path} exists and is not a directory`)))
        mkdirSync(host, { recursive: true, mode })
        return request.resume().on("end", () => reply(response, 200, sync({})))
      }
      if (stats && !stats.isFile()) return request.resume().on("end", () => reply(response, 400, failure(400, `fixture Incus: ${path} exists and is not a regular file`)))
      const target = createWriteStream(host, { mode })
      target.on("error", (error) => reply(response, 500, failure(500, `fixture Incus: writing ${path} failed: ${error.message}`)))
      request.pipe(target)
      target.on("finish", () => reply(response, 200, sync({})))
      return
    }
    if (!stats) return reply(response, 404, failure(404, "Not Found"))
    if (request.method === "DELETE") {
      rmSync(host, { recursive: false, force: false })
      return reply(response, 200, sync({}))
    }
    const type = stats.isSymbolicLink() ? "symlink" : stats.isDirectory() ? "directory" : "file"
    const headers: Record<string, string> = { "x-incus-type": type, "x-incus-uid": String(stats.uid), "x-incus-gid": String(stats.gid), "x-incus-mode": `0${(stats.mode & 0o7777).toString(8)}`, "x-incus-modified": modified(stats) }
    if (type === "file") {
      const delay = readProject(instance).readDelayMs
      if (request.method === "GET" && delay) {
        const body = readFileSync(host)
        return void setTimeout(() => response.writeHead(200, { ...headers, "content-type": "application/octet-stream", "content-length": String(body.length) }).end(body), delay)
      }
      response.writeHead(200, { ...headers, "content-type": "application/octet-stream", "content-length": String(stats.size) })
      if (request.method === "HEAD") return response.end()
      return createReadStream(host).pipe(response)
    }
    if (request.method === "HEAD") return response.writeHead(200, headers).end()
    if (type === "symlink") return response.writeHead(200, headers).end(readlinkSync(host))
    return reply(response, 200, sync(readdirSync(host)), headers)
  }

  function exec(request: IncomingMessage, response: ServerResponse, instance: string) {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      const { command } = JSON.parse(body) as { command: string[] }
      recordRequest(instance, `exec ${command.join(" ")}`)
      const id = randomUUID()
      let finish: () => void = () => undefined
      const done = new Promise<void>((resolve) => (finish = resolve))
      const secret = () => randomBytes(16).toString("hex")
      const operation: Operation = { id, instance, argv: command, secrets: { "0": secret(), "1": secret(), "2": secret(), control: secret() }, sockets: {}, stdin: [], stdinEnded: false, delayed: false, exitCode: null, done, finish }
      operations.set(id, operation)
      reply(response, 202, JSON.stringify({ type: "async", status: "Operation created", status_code: 100, operation: `/1.0/operations/${id}`, error_code: 0, error: "", metadata: operationStatus(operation) }))
    })
  }

  function maybeRun(operation: Operation) {
    const { sockets: open } = operation
    if (!operation.stdinEnded || !open["0"] || !open["1"] || !open["2"] || !open.control || operation.exitCode !== null) return
    const delay = readProject(operation.instance).execDelayMs
    if (delay && !operation.delayed) {
      operation.delayed = true
      setTimeout(() => maybeRun(operation), delay)
      return
    }
    const result = runFixture(operation.instance, operation.argv, Buffer.concat(operation.stdin))
    if (result.stdout) open["1"].send(Buffer.from(result.stdout))
    if (result.stderr) open["2"].send(Buffer.from(result.stderr))
    operation.exitCode = result.exitCode
    for (const socket of Object.values(open)) socket.close()
    operation.finish()
  }

  async function operationRequest(request: IncomingMessage, response: ServerResponse, id: string, wait: boolean, timeoutS: number) {
    const operation = operations.get(id)
    if (!operation) return reply(response, 404, failure(404, "Operation not found"))
    if (request.method === "DELETE") return reply(response, 200, sync({}))
    if (wait) await Promise.race([operation.done, new Promise((resolve) => setTimeout(resolve, timeoutS * 1000))])
    reply(response, 200, sync(operationStatus(operation)))
  }

  const server = createServer({ key: readFileSync(`${FIXTURE_CERTS}/server.key`), cert: readFileSync(`${FIXTURE_CERTS}/server.crt`), ca: readFileSync(`${FIXTURE_CERTS}/client.crt`), requestCert: true, rejectUnauthorized: true }, (request, response) => {
    const url = new URL(request.url!, "https://incus")
    if (url.searchParams.get("project") !== "projects") return reply(response, 400, failure(400, "fixture Incus serves the projects project only"))
    const path = url.pathname
    const instance = path.match(/^\/1\.0\/instances\/([^/]+)(\/.*)?$/)
    const operation = path.match(/^\/1\.0\/operations\/([^/]+)(\/wait)?$/)
    if (path === "/1.0/instances" && request.method === "GET") return reply(response, 200, sync(names().map((name) => instanceOf(readProject(name)))))
    if (path === "/1.0/projects/projects/state") {
      const used = names().map(readProject).filter((project) => project.status === "Running").length
      return reply(response, 200, sync({ resources: { instances: { Limit: INSTANCE_LIMIT, Usage: names().length }, memory: { Limit: 110 * 1024 ** 3, Usage: used * PROJECT_MEMORY_GIB * 1024 ** 3 } } }))
    }
    if (path === "/1.0/profiles/default") return reply(response, 200, sync({ name: "default", config: {} }))
    if (path === "/1.0/profiles/project") return reply(response, 200, sync({ name: "project", config: { "limits.memory": `${PROJECT_MEMORY_GIB}GiB` } }))
    if (operation) return void operationRequest(request, response, operation[1], operation[2] !== undefined, Number(url.searchParams.get("timeout") ?? "0"))
    if (instance) {
      const name = decodeURIComponent(instance[1])
      if (!names().includes(name)) return reply(response, 404, failure(404, "Instance not found"))
      if (instance[2] === undefined && request.method === "GET") return readProject(name).instanceUnreadable ? reply(response, 500, failure(500, `fixture Incus: reading ${name} failed`)) : reply(response, 200, sync(instanceOf(readProject(name))))
      if (instance[2] === "/files") return files(request, response, name, url.searchParams.get("path")!)
      if (instance[2] === "/exec" && request.method === "POST") return exec(request, response, name)
    }
    reply(response, 501, failure(501, `fixture Incus does not emulate ${request.method} ${path}`))
  })

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url!, "https://incus")
    const match = url.pathname.match(/^\/1\.0\/operations\/([^/]+)\/websocket$/)
    const operation = match ? operations.get(match[1]) : undefined
    const fd = operation && (Object.entries(operation.secrets).find(([, secret]) => secret === url.searchParams.get("secret"))?.[0] as keyof Operation["secrets"] | undefined)
    if (!operation || !fd) return socket.destroy()
    sockets.handleUpgrade(request, socket, head, (ws) => {
      operation.sockets[fd] = ws
      ws.on("error", () => undefined)
      if (fd === "control")
        ws.on("message", (data: Buffer) => {
          const message = JSON.parse(data.toString()) as { command: string; signal?: number }
          if (message.command !== "signal" || operation.exitCode !== null) return
          operation.exitCode = 128 + message.signal!
          for (const socket of Object.values(operation.sockets)) socket.close()
          operation.finish()
        })
      if (fd === "0")
        ws.on("message", (data: Buffer, binary: boolean) => {
          if (binary) operation.stdin.push(Buffer.from(data))
          else if (data.length === 0) {
            operation.stdinEnded = true
            maybeRun(operation)
          }
        })
      maybeRun(operation)
    })
  })

  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)))
}
