import { SECRET_PATTERNS } from "@/lib/secret-patterns"

export const CLI_SETTINGS = {
  m365: { command: "microsoft-365-app", keys: { M365_CLIENT_ID: SECRET_PATTERNS.M365_CLIENT_ID, M365_TENANT_ID: SECRET_PATTERNS.M365_TENANT_ID } },
  gws: { command: "google-oauth", keys: { GOOGLE_OAUTH_CLIENT_ID: SECRET_PATTERNS.GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_PROJECT_ID: SECRET_PATTERNS.GOOGLE_OAUTH_PROJECT_ID, GOOGLE_OAUTH_CLIENT_SECRET: SECRET_PATTERNS.GOOGLE_OAUTH_CLIENT_SECRET } },
} as const

export type ConfiguredCli = keyof typeof CLI_SETTINGS

type Keys<C extends ConfiguredCli> = keyof (typeof CLI_SETTINGS)[C]["keys"]

export type CliConfig<C extends ConfiguredCli> = { ok: true; values: Record<Keys<C>, string> } | { ok: false; missing: Keys<C>[]; command: string }

export function cliConfig<C extends ConfiguredCli>(cli: C, source: Record<string, string | undefined> = process.env): CliConfig<C> {
  const { command, keys } = CLI_SETTINGS[cli]
  const entries = Object.entries(keys) as [Keys<C>, RegExp][]
  const missing = entries.filter(([key, pattern]) => !pattern.test(source[key as string] ?? "")).map(([key]) => key)
  if (missing.length > 0) return { ok: false, missing, command }
  return { ok: true, values: Object.fromEntries(entries.map(([key]) => [key, source[key as string]!])) as Record<Keys<C>, string> }
}
