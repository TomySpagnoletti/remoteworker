import "./tests/support/worker-env"
import { join } from "node:path"
import { defineConfig, devices } from "@playwright/test"
import { appServer, BROWSER_USE, identityProxy } from "./tests/support/app-server"
import { FAKE_APIS_PORT, FAKE_INCUS_PORT, FIXTURE_BIN, FIXTURE_CERTS, FIXTURE_HOST, FIXTURE_SERVER_NAME, REDIRECTED_HOST_DIRS, SCREENSHOT_IDENTITY_PORT, SCREENSHOT_PORT } from "./tests/support/fixture/paths"
import { prepareFixture } from "./tests/support/fixture/prepare"
import { TAILSCALE_HOST } from "./tests/support/fake-tailscale"

prepareFixture()

export default defineConfig({
  testDir: "tests/screenshots",
  globalSetup: "./tests/support/fixture/setup.ts",
  timeout: 120000,
  expect: { timeout: 15000 },
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${SCREENSHOT_IDENTITY_PORT}`, ...BROWSER_USE },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], locale: "fr-FR" } }],
  webServer: [
    appServer(SCREENSHOT_PORT, {
      INCUS_URL: `https://127.0.0.1:${FAKE_INCUS_PORT}`,
      INCUS_SERVER_NAME: FIXTURE_SERVER_NAME,
      INCUS_CA: join(FIXTURE_CERTS, "server.crt"),
      INCUS_CERT: join(FIXTURE_CERTS, "client.crt"),
      INCUS_KEY: join(FIXTURE_CERTS, "client.key"),
      OTLP_LOGS_URL: "http://127.0.0.1:9/v1/logs",
      GOOGLE_OAUTH_CLIENT_ID: "",
      GOOGLE_OAUTH_PROJECT_ID: "",
      GOOGLE_OAUTH_CLIENT_SECRET: "",
      PATH: `${FIXTURE_BIN}:${process.env.PATH}`,
      FIXTURE_HOST,
      FIXTURE_REDIRECTED_DIRS: JSON.stringify(REDIRECTED_HOST_DIRS),
      REDIRECTED_HOSTS: JSON.stringify({ "api.github.com": FAKE_APIS_PORT, "github.com": FAKE_APIS_PORT, [TAILSCALE_HOST]: FAKE_APIS_PORT }),
      NODE_EXTRA_CA_CERTS: join(FIXTURE_CERTS, "apis.crt"),
      NODE_OPTIONS: `--import ${join(import.meta.dirname, "tests/support/redirect-hosts.mjs")} --import ${join(import.meta.dirname, "tests/support/fixture/preload.mjs")}`,
    }),
    identityProxy(SCREENSHOT_IDENTITY_PORT, SCREENSHOT_PORT),
  ],
})
