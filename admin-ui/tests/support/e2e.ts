import { randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const E2E_PORT = 3101
export const E2E_OTLP_PORT = 3102
export const E2E_TAILSCALE_PORT = 3103
export const E2E_IDENTITY_PORT = 3104

process.env.E2E_ADMIN_PASSWORD ??= randomBytes(24).toString("base64url")
process.env.E2E_SESSION_SECRET ??= randomBytes(32).toString("hex")
if (process.env.E2E_DIR === undefined) {
  process.env.E2E_DIR = mkdtempSync(join(tmpdir(), "admin-ui-e2e-"))
  process.env.E2E_DIR_OWNER = String(process.pid)
}
process.env.E2E_TAILSCALE_LOGIN ??= `e2e-${randomBytes(6).toString("hex")}@example.test`
process.env.E2E_M365_CLIENT_ID ??= randomUUID()
process.env.E2E_M365_TENANT_ID ??= randomUUID()
process.env.E2E_GOOGLE_SUFFIX ??= randomBytes(12).toString("hex")

export const E2E_PASSWORD = process.env.E2E_ADMIN_PASSWORD
export const E2E_SESSION_SECRET = process.env.E2E_SESSION_SECRET
export const E2E_TAILSCALE_LOGIN = process.env.E2E_TAILSCALE_LOGIN
export const E2E_CLI_CONFIG = {
  M365_CLIENT_ID: process.env.E2E_M365_CLIENT_ID,
  M365_TENANT_ID: process.env.E2E_M365_TENANT_ID,
  GOOGLE_OAUTH_CLIENT_ID: `100000000000-e2e${process.env.E2E_GOOGLE_SUFFIX}.apps.googleusercontent.com`,
  GOOGLE_OAUTH_PROJECT_ID: `worker-e2e-${process.env.E2E_GOOGLE_SUFFIX.slice(0, 12)}`,
  GOOGLE_OAUTH_CLIENT_SECRET: `GOCSPX-e2e${process.env.E2E_GOOGLE_SUFFIX}`,
}
export const E2E_DIR = process.env.E2E_DIR

export function removeOwnE2eDir(): void {
  if (process.env.E2E_DIR_OWNER === String(process.pid)) rmSync(E2E_DIR, { recursive: true, force: true })
}
export const E2E_HISTORY_DIR = join(E2E_DIR, "history")
export const E2E_OTLP_FILE = join(E2E_DIR, "otlp.jsonl")
export const E2E_TAILSCALE_FILE = join(E2E_DIR, "tailscale-keys.jsonl")
export const E2E_SERVER_LOG = join(E2E_DIR, "server.log")
export const E2E_CERTS = join(E2E_DIR, "certs")
