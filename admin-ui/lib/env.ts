import { z } from "zod"
import { deriveSessionKey, type SessionKey } from "@/lib/auth/session"
import { SECRET_PATTERNS } from "@/lib/secret-patterns"

const text = z.string().min(1)
const ARGON2ID = /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/

const schema = z.object({
  ADMIN_PASSWORD_HASH: z.string().regex(ARGON2ID),
  ADMIN_TAILSCALE_LOGIN: text,
  SESSION_SECRET: z.string().min(32),
  INCUS_URL: z.string().regex(/^https:\/\/[^/\s]+:\d+$/),
  INCUS_SERVER_NAME: text,
  INCUS_CA: text,
  INCUS_CERT: text,
  INCUS_KEY: text,
  HISTORY_DIR: text,
  OTLP_LOGS_URL: z.url(),
  GITHUB_TOKEN: z.string().regex(SECRET_PATTERNS.GITHUB_TOKEN),
  TS_OAUTH_CLIENT_ID: text,
  TS_OAUTH_CLIENT_SECRET: z.string().regex(SECRET_PATTERNS.TS_OAUTH_CLIENT_SECRET),
})

export type Env = z.infer<typeof schema>

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.safeParse(source)
  if (parsed.success) return parsed.data
  const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))]
  throw new Error(`missing or invalid environment variables: ${names.join(", ")}`)
}

let cached: Env | undefined

export function env(): Env {
  cached ??= parseEnv(process.env)
  return cached
}

export function sessionKey(): SessionKey {
  return deriveSessionKey(env().SESSION_SECRET, env().ADMIN_PASSWORD_HASH)
}
