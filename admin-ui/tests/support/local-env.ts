import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"

export const NON_SECRET_KEYS = ["INCUS_URL", "INCUS_SERVER_NAME", "INCUS_CA", "INCUS_CERT", "INCUS_KEY", "OTLP_LOGS_URL"] as const

export type NonSecretEnv = Record<(typeof NON_SECRET_KEYS)[number], string>

export function localNonSecretEnv(): NonSecretEnv {
  const file = parseEnv(readFileSync(join(import.meta.dirname, "../../.env.local"), "utf8"))
  return Object.fromEntries(
    NON_SECRET_KEYS.map((key) => {
      const value = file[key]
      if (!value) throw new Error(`${key} missing from .env.local`)
      return [key, value]
    })
  ) as NonSecretEnv
}
