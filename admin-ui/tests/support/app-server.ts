import { join } from "node:path"
import argon2 from "@node-rs/argon2"
import { E2E_CLI_CONFIG, E2E_HISTORY_DIR, E2E_PASSWORD, E2E_SESSION_SECRET, E2E_TAILSCALE_LOGIN, E2E_TS_AUTHKEY } from "./e2e"

export const BROWSER_USE = {
  locale: "fr-FR",
  trace: "off",
  screenshot: "off",
  video: "off",
} as const

export function identityProxy(port: number, target: number) {
  return {
    command: `node ${join(import.meta.dirname, "identity-proxy.mjs")}`,
    url: `http://127.0.0.1:${port}/login`,
    reuseExistingServer: false,
    env: { IDENTITY_PROXY_PORT: String(port), IDENTITY_PROXY_TARGET: String(target), IDENTITY_PROXY_LOGIN: E2E_TAILSCALE_LOGIN },
  }
}

export function appServer(port: number, env: Record<string, string>) {
  return {
    command: "node server.mjs",
    url: `http://127.0.0.1:${port}/login`,
    reuseExistingServer: false,
    env: {
      // keeps next start from loading the production .env.local into the test server
      __NEXT_PROCESSED_ENV: "true",
      NODE_ENV: "production",
      PORT: String(port),
      ADMIN_PASSWORD_HASH: argon2.hashSync(E2E_PASSWORD),
      ADMIN_TAILSCALE_LOGIN: E2E_TAILSCALE_LOGIN,
      SESSION_SECRET: E2E_SESSION_SECRET,
      TS_AUTHKEY: E2E_TS_AUTHKEY,
      GITHUB_TOKEN: "github_pat_E2eInvalidTokenForUpdatesOnly0123456789abcdef",
      TS_OAUTH_CLIENT_ID: "kE2eInvalidCNTRL",
      TS_OAUTH_CLIENT_SECRET: "tskey-client-kE2eInvalidCNTRL-invalid",
      HISTORY_DIR: E2E_HISTORY_DIR,
      ...E2E_CLI_CONFIG,
      ...env,
    },
  }
}
