import { appendFileSync } from "node:fs"
import { createServer } from "node:http"
import { E2E_CERTS, E2E_OTLP_FILE, E2E_OTLP_PORT, E2E_TAILSCALE_FILE, E2E_TAILSCALE_PORT, removeOwnE2eDir } from "./e2e"
import { FakeTailscale, startFakeTailscale } from "./fake-tailscale"

export default async function setup() {
  const otlp = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      appendFileSync(E2E_OTLP_FILE, `${JSON.stringify({ path: request.url, body: JSON.parse(body) })}\n`)
      response.writeHead(200, { "content-type": "application/json" })
      response.end("{}")
    })
  })
  await new Promise<void>((resolve) => otlp.listen(E2E_OTLP_PORT, "127.0.0.1", resolve))
  const tailscale = await startFakeTailscale(E2E_TAILSCALE_PORT, E2E_CERTS, new FakeTailscale([], E2E_TAILSCALE_FILE))
  return async () => {
    for (const server of [otlp, tailscale]) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
    removeOwnE2eDir()
  }
}
