import "./tests/support/worker-env"
import { defineConfig, devices } from "@playwright/test"
import { appServer, BROWSER_USE, identityProxy } from "./tests/support/app-server"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { certificate } from "./tests/support/certificate"
import { E2E_CERTS, E2E_IDENTITY_PORT, E2E_OTLP_PORT, E2E_PORT, E2E_SERVER_LOG, E2E_TAILSCALE_PORT } from "./tests/support/e2e"
import { TAILSCALE_HOST } from "./tests/support/fake-tailscale"
import { localNonSecretEnv } from "./tests/support/local-env"

if (!process.env.E2E_CERTS_PREPARED) {
  mkdirSync(E2E_CERTS, { recursive: true })
  certificate(E2E_CERTS, "tailscale", TAILSCALE_HOST)
  process.env.E2E_CERTS_PREPARED = "1"
}

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/support/e2e-setup.ts",
  timeout: 300000,
  expect: { timeout: 60000 },
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${E2E_IDENTITY_PORT}`, ...BROWSER_USE },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], locale: "fr-FR" } }],
  webServer: [
    {
      ...appServer(E2E_PORT, {
        ...localNonSecretEnv(),
        OTLP_LOGS_URL: `http://127.0.0.1:${E2E_OTLP_PORT}/v1/logs`,
        REDIRECTED_HOSTS: JSON.stringify({ [TAILSCALE_HOST]: E2E_TAILSCALE_PORT }),
        NODE_EXTRA_CA_CERTS: join(E2E_CERTS, "tailscale.crt"),
        NODE_OPTIONS: `--import ${join(import.meta.dirname, "tests/support/redirect-hosts.mjs")}`,
      }),
      command: `node server.mjs 2>&1 | tee -a '${E2E_SERVER_LOG}'`,
      stdout: "pipe",
    },
    identityProxy(E2E_IDENTITY_PORT, E2E_PORT),
  ],
})
