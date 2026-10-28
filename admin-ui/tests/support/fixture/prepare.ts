import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { certificate } from "../certificate"
import { TAILSCALE_HOST } from "../fake-tailscale"
import { E2E_DIR } from "../e2e"
import { FIXTURE_BIN, FIXTURE_CERTS, FIXTURE_HOST, FIXTURE_TAILSCALE_DOWN, FIXTURE_PREFIX, FIXTURE_SERVER_NAME, FIXTURE_TAILNET, hostFile } from "./paths"
import { adminServiceUrl, PROJECT_PREFIX_KEY, PROJECTS_FILE, RELAY_FILE, SERVICE_KEYS, SERVICES_FILE } from "@/lib/site"
import { FIXTURE_SERVICES } from "../services"
import { writeWorld } from "./world"

export function prepareFixture(): void {
  if (process.env.FIXTURE_PREPARED) return
  try {
    build()
  } catch (error) {
    rmSync(E2E_DIR, { recursive: true, force: true })
    throw error
  }
  process.env.FIXTURE_PREPARED = "1"
}

function build() {
  mkdirSync(FIXTURE_CERTS, { recursive: true })
  mkdirSync(FIXTURE_BIN, { recursive: true })
  mkdirSync(FIXTURE_HOST, { recursive: true })
  certificate(FIXTURE_CERTS, "server", FIXTURE_SERVER_NAME)
  certificate(FIXTURE_CERTS, "client", "admin-ui")
  certificate(FIXTURE_CERTS, "apis", "api.github.com", "github.com", TAILSCALE_HOST)
  writeFileSync(join(FIXTURE_BIN, "tailscale"), `#!/bin/sh\n[ "$*" = "status --json --peers=false" ] || { echo "fixture tailscale: $* is not emulated" >&2; exit 2; }\n[ ! -e '${FIXTURE_TAILSCALE_DOWN}' ] || { echo "fixture tailscale: tailscaled is not running" >&2; exit 1; }\nprintf '%s\\n' '${JSON.stringify({ BackendState: "Running", MagicDNSSuffix: FIXTURE_TAILNET })}'\n`, { mode: 0o755 })
  mkdirSync(dirname(hostFile(SERVICES_FILE)), { recursive: true })
  writeFileSync(hostFile(SERVICES_FILE), Object.entries(FIXTURE_SERVICES).map(([service, label]) => `${SERVICE_KEYS[service as keyof typeof SERVICE_KEYS]}=${label}\n`).join(""))
  writeFileSync(hostFile(PROJECTS_FILE), `${PROJECT_PREFIX_KEY}=${FIXTURE_PREFIX}\n`)
  writeFileSync(hostFile(RELAY_FILE), `HAPPIER_PUBLIC_SERVER_URL=${adminServiceUrl(FIXTURE_TAILNET, FIXTURE_SERVICES, "happier")}\nHAPPIER_WEBAPP_URL=${adminServiceUrl(FIXTURE_TAILNET, FIXTURE_SERVICES, "happier")}\n`)
  writeWorld()
}
