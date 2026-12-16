import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Agent } from "undici"
import { Admission } from "@/lib/bounded-request"
import { IncusClient } from "@/lib/incus/client"
import { resolveLinks } from "@/lib/worker/commands"

export type FakeNode = ({ type: "file"; content: Buffer; uid?: number; gid?: number; mode?: string } | { type: "directory"; uid?: number; gid?: number; mode?: string } | { type: "symlink"; target: string }) & { modified?: Date }

export const FAKE_MODIFIED = "2026-09-22 17:41:21.123456789 +0200 CEST"
export const FAKE_MODIFIED_ISO = "2026-09-22T15:41:21.123Z"
const PREFIX = "/1.0/instances/p/files"

const envelope = (metadata: unknown) => JSON.stringify({ type: "sync", status: "Success", status_code: 200, operation: "", error_code: 0, error: "", metadata })
const failure = (code: number) => JSON.stringify({ type: "error", status: "", status_code: 0, operation: "", error_code: code, error: code === 404 ? "Not Found" : "Failure", metadata: null })

export type FakeIncus = { client: IncusClient; nodes: Map<string, FakeNode>; requests: string[]; admission: Admission; close(): Promise<void> }

const MAX_SYMLINKS = 40

export function kernelResolve(nodes: Map<string, FakeNode>, path: string): [string, string] {
  let resolved: string[] = []
  let pending = path.split("/").filter(Boolean)
  let hops = 0
  let last: FakeNode | undefined = nodes.get("/")
  while (pending.length > 0) {
    const part = pending.shift()!
    if (part === ".") continue
    if (part === "..") {
      resolved.pop()
      continue
    }
    const candidate = `/${[...resolved, part].join("/")}`
    const node = nodes.get(candidate)
    if (!node || (pending.length > 0 && node.type === "file")) {
      for (const rest of [part, ...pending]) {
        if (rest === "..") resolved.pop()
        else if (rest !== ".") resolved.push(rest)
      }
      return ["missing", `/${resolved.join("/")}`]
    }
    if (node.type === "symlink") {
      if (++hops > MAX_SYMLINKS) return ["cycle", path]
      if (node.target.startsWith("/")) resolved = []
      pending = [...node.target.split("/").filter(Boolean), ...pending]
      continue
    }
    resolved.push(part)
    last = node
  }
  return [last?.type === "directory" ? "directory" : "file", `/${resolved.join("/")}`]
}

export async function fakeIncusFiles(initial: Record<string, FakeNode>, connections = 8): Promise<FakeIncus> {
  const nodes = new Map(Object.entries(initial))
  const requests: string[] = []
  const metadata = (node: FakeNode) => ({
    "x-incus-type": node.type,
    "x-incus-uid": String(node.type === "symlink" ? 0 : (node.uid ?? 0)),
    "x-incus-gid": String(node.type === "symlink" ? 0 : (node.gid ?? 0)),
    "x-incus-mode": node.type === "symlink" ? "0777" : (node.mode ?? (node.type === "directory" ? "0755" : "0644")),
    "x-incus-modified": node.modified ? `${node.modified.toISOString().replace("T", " ").replace("Z", "")} +0000 UTC` : FAKE_MODIFIED,
  })
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, "http://incus")
    const path = url.searchParams.get("path")!
    requests.push(`${request.method} ${path}`)
    if (url.pathname !== PREFIX || url.searchParams.get("project") !== "projects") {
      response.writeHead(400).end(failure(400))
      return
    }
    const node = nodes.get(path)
    if (request.method === "POST" && request.headers["x-incus-type"] === "directory") {
      if (node && node.type !== "directory") return response.writeHead(400, { "content-type": "application/json" }).end(failure(400))
      nodes.set(path, { type: "directory", uid: Number(request.headers["x-incus-uid"]), gid: Number(request.headers["x-incus-gid"]), mode: String(request.headers["x-incus-mode"]), modified: new Date() })
      return request.resume().on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(envelope({})))
    }
    if (request.method === "POST") {
      const file: FakeNode = { type: "file", content: Buffer.alloc(0), uid: Number(request.headers["x-incus-uid"]), gid: Number(request.headers["x-incus-gid"]), mode: String(request.headers["x-incus-mode"]), modified: new Date() }
      nodes.set(path, file)
      request.on("data", (chunk: Buffer) => (file.content = Buffer.concat([file.content, chunk])))
      request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(envelope({})))
      return
    }
    if (request.method === "DELETE") {
      if (!node) return response.writeHead(404, { "content-type": "application/json" }).end(failure(404))
      nodes.delete(path)
      return response.writeHead(200, { "content-type": "application/json" }).end(envelope({}))
    }
    if (!node) return response.writeHead(404, { "content-type": "application/json" }).end(failure(404))
    if (node.type === "file") {
      response.writeHead(200, { ...metadata(node), "content-type": "application/octet-stream", "content-length": String(node.content.length) })
      return response.end(request.method === "HEAD" ? undefined : node.content)
    }
    if (node.type === "symlink") return response.writeHead(200, metadata(node)).end(request.method === "HEAD" ? undefined : node.target)
    const prefix = path === "/" ? "/" : `${path}/`
    const children = [...nodes.keys()].filter((key) => key.startsWith(prefix) && key !== path && !key.slice(prefix.length).includes("/")).map((key) => key.slice(prefix.length))
    response.writeHead(200, { ...metadata(node), "content-type": "application/json" }).end(request.method === "HEAD" ? undefined : envelope(children))
  }
  const server = createServer(handle)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const dispatcher = new Agent({ connections, headersTimeout: 5000, bodyTimeout: 5000 })
  const admission = new Admission(connections)
  const client = new IncusClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "projects", { dispatcher, admission }, dispatcher, 5000)
  client.run = async (_name, command) => {
    if (command.argv[2] === resolveLinks([]).argv[2]) {
      const paths = command.argv.slice(4)
      requests.push(`RESOLVE ${paths.join(" ")}`)
      return { exitCode: 0, stdout: paths.map((path) => [path, ...kernelResolve(nodes, path)].join("\0") + "\0").join(""), stderr: "" }
    }
    if (command.argv[0] === "findmnt") {
      requests.push(`FINDMNT ${command.argv.at(-1)}`)
      return { exitCode: 0, stdout: "/\n", stderr: "" }
    }
    const [tool, flag, separator, source, target] = command.argv
    if (tool !== "ln" || flag !== "-T" || separator !== "--" || command.argv.length !== 5) throw new Error(`fake Incus cannot run ${command.argv.join(" ")}`)
    requests.push(`LINK ${source} ${target}`)
    if (nodes.has(target)) return { exitCode: 1, stdout: "", stderr: `ln: failed to create hard link '${target}': File exists` }
    const node = nodes.get(source)
    if (!node) return { exitCode: 1, stdout: "", stderr: `ln: failed to access '${source}': No such file or directory` }
    nodes.set(target, node)
    return { exitCode: 0, stdout: "", stderr: "" }
  }
  return {
    client,
    nodes,
    requests,
    admission,
    close: async () => {
      await dispatcher.close()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
