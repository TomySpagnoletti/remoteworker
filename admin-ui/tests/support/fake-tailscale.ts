import { readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer, type Server } from "node:https"
import { join } from "node:path"
import { TAILSCALE_API } from "@/lib/tailscale"

export const TAILSCALE_HOST = new URL(TAILSCALE_API).hostname

export type FakeDevice = { nodeId: string; name: string; isExternal: boolean; tags: string[] }

export function answerTailscale(request: IncomingMessage, response: ServerResponse, devices: FakeDevice[]): void {
  const json = (status: number, body: unknown) => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))
  if (request.method === "POST" && request.url === "/api/v2/oauth/token") json(200, { access_token: "fake-tailscale-token" })
  else if (request.method === "GET" && request.url === "/api/v2/tailnet/-/devices") json(200, { devices })
  else json(404, { message: `fake Tailscale does not emulate ${request.method} ${request.url}` })
}

export function startFakeTailscale(port: number, certs: string, devices: FakeDevice[]): Promise<Server> {
  const server = createServer({ key: readFileSync(join(certs, "tailscale.key")), cert: readFileSync(join(certs, "tailscale.crt")) }, (request, response) => answerTailscale(request, response, devices))
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)))
}
