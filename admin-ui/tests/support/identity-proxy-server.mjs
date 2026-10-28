import { request } from "node:http"

export function forwardWithIdentity(target, login) {
  return (incoming, outgoing) => {
    const upstream = request({ host: "127.0.0.1", port: target, method: incoming.method, path: incoming.url, headers: { ...incoming.headers, "tailscale-user-login": login } }, (response) => {
      outgoing.writeHead(response.statusCode, response.statusMessage, response.rawHeaders)
      response.pipe(outgoing)
    })
    upstream.on("error", () => (outgoing.headersSent ? outgoing.destroy() : outgoing.writeHead(502).end()))
    incoming.on("aborted", () => upstream.destroy())
    incoming.pipe(upstream)
  }
}
