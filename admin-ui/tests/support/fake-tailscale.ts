import { randomBytes } from "node:crypto"
import { appendFileSync, readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer, type Server } from "node:https"
import { join } from "node:path"
import { TAILSCALE_API } from "@/lib/tailscale"

export const TAILSCALE_HOST = new URL(TAILSCALE_API).hostname

export type FakeDevice = { nodeId: string; name: string; isExternal: boolean; tags: string[] }

export type KeyRequest = { method: string; path: string; body?: unknown; issued?: { id: string; key: string } }

const KEY_PATH = /^\/api\/v2\/tailnet\/-\/keys\/([^/]+)$/

export class FakeTailscale {
  private readonly live = new Set<string>()

  constructor(
    private readonly devices: FakeDevice[],
    private readonly journal?: string
  ) {}

  answer(request: IncomingMessage, response: ServerResponse): void {
    let text = ""
    request.on("data", (chunk: Buffer) => (text += chunk.toString()))
    request.on("end", () => this.reply(request, text, response))
  }

  private record(entry: KeyRequest): void {
    if (this.journal) appendFileSync(this.journal, `${JSON.stringify(entry)}\n`)
  }

  private reply(request: IncomingMessage, text: string, response: ServerResponse): void {
    const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
    const keyPath = KEY_PATH.exec(request.url ?? "")
    if (request.method === "POST" && request.url === "/api/v2/oauth/token") json(200, { access_token: "fake-tailscale-token" })
    else if (request.method === "GET" && request.url === "/api/v2/tailnet/-/devices") json(200, { devices: this.devices })
    else if (request.method === "POST" && request.url === "/api/v2/tailnet/-/keys") {
      const id = `k${randomBytes(6).toString("hex")}CNTRL`
      const issued = { id, key: `tskey-auth-${id}-fake${randomBytes(16).toString("hex")}` }
      const body: unknown = JSON.parse(text)
      this.live.add(id)
      this.record({ method: "POST", path: request.url, body, issued })
      json(200, { ...issued, keyType: "auth", ...(body as object) })
    } else if (request.method === "DELETE" && keyPath) {
      const id = decodeURIComponent(keyPath[1])
      this.record({ method: "DELETE", path: request.url! })
      if (this.live.delete(id)) response.writeHead(200).end()
      else json(404, { message: `fake Tailscale has no key ${id}` })
    } else json(404, { message: `fake Tailscale does not emulate ${request.method} ${request.url}` })
  }
}

export function readKeyRequests(journal: string): KeyRequest[] {
  return readFileSync(journal, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as KeyRequest)
}

export function startFakeTailscale(port: number, certs: string, tailscale: FakeTailscale): Promise<Server> {
  const server = createServer({ key: readFileSync(join(certs, "tailscale.key")), cert: readFileSync(join(certs, "tailscale.crt")) }, (request, response) => tailscale.answer(request, response))
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)))
}
