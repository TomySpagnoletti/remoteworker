import { readFileSync } from "node:fs"
import { createServer, type Server } from "node:https"
import { FakeTailscale, TAILSCALE_HOST } from "../fake-tailscale"
import { FAKE_APIS_PORT, FIXTURE_CERTS, FIXTURE_PREFIX, FIXTURE_TAILNET } from "./paths"
import { PROJECTS } from "./world"

export const STALE_DEVICE = `${FIXTURE_PREFIX}gamma`

const DEVICES = [...PROJECTS.filter((project) => project.tailscale).map((project) => ({ nodeId: `n${project.name}CNTRL`, name: `${project.hostname}.${FIXTURE_TAILNET}`, isExternal: false, tags: ["tag:worker"] })), { nodeId: "nStaleCNTRL", name: `${STALE_DEVICE}.${FIXTURE_TAILNET}`, isExternal: false, tags: [] }]

export function startFakeApis(): Promise<Server> {
  const tailscale = new FakeTailscale(DEVICES)
  const server = createServer({ key: readFileSync(`${FIXTURE_CERTS}/apis.key`), cert: readFileSync(`${FIXTURE_CERTS}/apis.crt`) }, (request, response) => {
    const url = new URL(request.url!, `https://${request.headers.host}`)
    if (url.hostname === TAILSCALE_HOST) return tailscale.answer(request, response)
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body))
    if (url.hostname === "api.github.com" && url.pathname === "/user") return json(200, { login: "fixture-user" }, { "x-oauth-scopes": "repo, workflow", "github-authentication-token-expiration": "2026-12-31 23:59:59 UTC" })
    if (url.hostname === "api.github.com" && url.pathname.startsWith("/repos/")) return json(200, { full_name: url.pathname.slice(7) })
    if (url.hostname === "github.com" && url.pathname.endsWith(".git/info/refs")) return response.writeHead(403).end("Permission denied")
    json(404, { message: `fixture does not emulate ${url.hostname}${url.pathname}` })
  })
  return new Promise((resolve) => server.listen(FAKE_APIS_PORT, "127.0.0.1", () => resolve(server)))
}
