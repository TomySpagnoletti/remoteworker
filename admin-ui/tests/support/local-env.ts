import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"

export const NON_SECRET_KEYS = ["INCUS_URL", "INCUS_SERVER_NAME", "INCUS_CA", "INCUS_CERT", "INCUS_KEY", "OTLP_LOGS_URL"] as const

export type NonSecretEnv = Record<(typeof NON_SECRET_KEYS)[number], string>

function localEnv<K extends string>(keys: readonly K[]): Record<K, string> {
  const file = parseEnv(readFileSync(join(import.meta.dirname, "../../.env.local"), "utf8"))
  return Object.fromEntries(
    keys.map((key) => {
      const value = file[key]
      if (!value) throw new Error(`${key} missing from .env.local`)
      return [key, value]
    })
  ) as Record<K, string>
}

export function localNonSecretEnv(): NonSecretEnv {
  return localEnv(NON_SECRET_KEYS)
}

export function localTailscaleClient(): { clientId: string; clientSecret: string } {
  const { TS_OAUTH_CLIENT_ID, TS_OAUTH_CLIENT_SECRET } = localEnv(["TS_OAUTH_CLIENT_ID", "TS_OAUTH_CLIENT_SECRET"])
  return { clientId: TS_OAUTH_CLIENT_ID, clientSecret: TS_OAUTH_CLIENT_SECRET }
}
