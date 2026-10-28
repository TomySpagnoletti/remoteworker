import { createServer } from "node:http"
import { SERVER_REQUEST_TIMEOUT_MS } from "./upload-limits.mjs"

export const APP_HOSTNAME = "127.0.0.1"

// next start keeps Node's 5-minute requestTimeout, which would cut every upload: this server carries the upload limit
export function appServer(handle) {
  const server = createServer((request, response) => handle(request, response))
  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS
  return server
}
