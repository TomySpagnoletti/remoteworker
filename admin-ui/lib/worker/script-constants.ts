import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

export const VNC_SERVE_PORT_NAME = "VNC_PORT"
const MAX_PORT = 65535

function single(script: string, file: string, name: string, pattern: string): string {
  const matches = [...script.matchAll(new RegExp(`^${name}=${pattern}$`, "gm"))]
  if (matches.length !== 1) throw new Error(`${name} must be assigned exactly once in scripts/${file} as ${name}=${pattern}, found ${matches.length}`)
  return matches[0][1]
}

function port(script: string, name: string): number {
  const value = Number(single(script, "worker", name, "([1-9][0-9]{0,4})"))
  if (value > MAX_PORT) throw new Error(`${name} in scripts/worker is ${value}, beyond the last TCP port ${MAX_PORT}`)
  return value
}

function underHome(script: string, devHome: string, name: string): string {
  return devHome + single(script, "worker", name, "\\$DEV_HOME(/[A-Za-z0-9._/-]+)")
}

export function extractReservedProjects(signozPurge: string): string[] {
  return single(signozPurge, "signoz-purge", "RESERVED_PROJECTS", "\\(([a-z0-9 -]+)\\)").split(" ")
}

export function extractLangfuseEnvironmentMax(throwaway: string): number {
  return Number(single(throwaway, "worker-throwaway", "LANGFUSE_ENVIRONMENT_MAX", "([1-9][0-9]*)"))
}

export function readReservedProjects(scripts: string): string[] {
  return extractReservedProjects(readFileSync(join(scripts, "signoz-purge"), "utf8"))
}

export const ADMIN_SERVICE_IDS = ["admin", "signoz", "langfuse", "happier"] as const

export type SiteConstants = { servicesFile: string; serviceName: string; serviceKeys: string[]; relayFile: string; relayVariable: string; projectsFile: string; projectPrefixKey: string; projectPrefixPattern: string; tailnetDomainPattern: string }

function unportable(value: string): string | null {
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\") {
      if (value[i + 1] !== ".") return value.slice(i, i + 2)
      i++
    } else if (value[i] === "[") {
      let j = value[i + 1] === "^" ? i + 2 : i + 1
      if (value[j] === "]") return value.slice(i, j + 1)
      for (; j < value.length && value[j] !== "]"; j++) if (value[j] === "\\" || value[j] === "[") return value.slice(i, j + 2)
      i = j
    } else if (value[i] === "{") {
      const bound = /^\{[0-9]+(,[0-9]*)?\}/.exec(value.slice(i))
      if (!bound) return value.slice(i, value.indexOf("}", i) + 1 || value.length)
      i += bound[0].length - 1
    } else if (value[i] === ".") return "."
    else if (value[i] === "(" && value[i + 1] === "?") return "(?"
    else if (value[i] === "?" && "*+?}".includes(value[i - 1] ?? "")) return value.slice(i - 1, i + 1)
  }
  return null
}

function pattern(script: string, file: string, name: string): string {
  const matches = [...script.matchAll(new RegExp(`^${name}=(?:'(\\^[^'\\s]+\\$)'|(\\^[^'\\s]+\\$))$`, "gm"))]
  if (matches.length !== 1) throw new Error(`${name} must be assigned exactly once in scripts/${file} as ${name}=^…$ or ${name}='^…$', found ${matches.length}`)
  const value = matches[0][1] ?? matches[0][2]
  const construct = unportable(value)
  if (construct !== null) throw new Error(`${name} in scripts/${file} uses ${construct}, which bash and JavaScript read differently (allowed: literals, \\., [...] without \\ or [, groups and greedy quantifiers {n}, {n,}, {n,m}, ?, *, +): ${value}`)
  try {
    new RegExp(value)
  } catch {
    throw new Error(`${name} in scripts/${file} is not a regular expression: ${value}`)
  }
  return value
}

export function extractRelayPattern(worker: string): string {
  return pattern(worker, "worker", "RELAY_URL_PATTERN")
}

export function extractSiteConstants(workerSecret: string): SiteConstants {
  const file = "worker-secret"
  const serviceName = pattern(workerSecret, file, "SERVICE_NAME")
  const serviceKeys = single(workerSecret, file, "SERVICES", "\\(((?:[A-Z_]+=\\S+ ?)+)\\)")
    .split(" ")
    .map((entry) => entry.slice(0, entry.indexOf("=")))
  const expected = ADMIN_SERVICE_IDS.map((id) => `SERVICE_${id.toUpperCase()}`)
  if (serviceKeys.join(" ") !== expected.join(" ")) throw new Error(`SERVICES in scripts/${file} names ${serviceKeys.join(" ")}, the interface knows ${expected.join(" ")} in that order`)
  const site = single(workerSecret, file, "ADMIN_SITE", "(/[a-z0-9_/-]+)")
  const relayKey = single(workerSecret, file, "RELAY_KEY", "([A-Z_]+)")
  if (!serviceKeys.includes(relayKey)) throw new Error(`RELAY_KEY in scripts/${file} is ${relayKey}, not one of SERVICES`)
  const relays = single(workerSecret, file, "URL_FILES", "\\(((?:[a-z0-9_.-]+=[a-z0-9_-]+:[A-Z_]+:[A-Z_,]+ ?)+)\\)")
    .split(" ")
    .map((entry) => /^([^=]+)=[^:]+:([^:]+):([A-Z_]+)/.exec(entry)!)
    .filter((match) => match[2] === relayKey)
  if (relays.length !== 1) throw new Error(`URL_FILES in scripts/${file} must name exactly one file for RELAY_KEY ${relayKey}, found ${relays.length}`)
  return {
    servicesFile: `${site}/${single(workerSecret, file, "SERVICES_FILE", "([a-z0-9_.-]+)")}`,
    serviceName,
    serviceKeys,
    relayFile: `${site}/${relays[0][1]}`,
    relayVariable: relays[0][3],
    projectsFile: `${site}/${single(workerSecret, file, "PROJECTS_FILE", "([a-z0-9_.-]+)")}`,
    projectPrefixKey: single(workerSecret, file, "PROJECT_PREFIX_KEY", "([A-Z_]+)"),
    projectPrefixPattern: pattern(workerSecret, file, "PROJECT_PREFIX_PATTERN"),
    tailnetDomainPattern: pattern(workerSecret, file, "TAILNET_DOMAIN_PATTERN"),
  }
}

const SECRET_PATTERN_NAMES = {
  TS_OAUTH_CLIENT_SECRET: "TS_OAUTH_CLIENT_SECRET_PATTERN",
  GITHUB_TOKEN: "GITHUB_TOKEN_PATTERN",
  M365_CLIENT_ID: "GUID",
  M365_TENANT_ID: "GUID",
  GOOGLE_OAUTH_CLIENT_ID: "GOOGLE_OAUTH_CLIENT_ID_PATTERN",
  GOOGLE_OAUTH_PROJECT_ID: "GOOGLE_OAUTH_PROJECT_ID_PATTERN",
  GOOGLE_OAUTH_CLIENT_SECRET: "GOOGLE_OAUTH_CLIENT_SECRET_PATTERN",
} as const

export type SecretKey = keyof typeof SECRET_PATTERN_NAMES

export function extractSecretPatterns(workerSecret: string, worker: string): Record<SecretKey, string> {
  const patterns = Object.fromEntries(Object.entries(SECRET_PATTERN_NAMES).map(([key, name]) => [key, pattern(workerSecret, "worker-secret", name)])) as Record<SecretKey, string>
  const workerToken = pattern(worker, "worker", SECRET_PATTERN_NAMES.GITHUB_TOKEN)
  if (workerToken !== patterns.GITHUB_TOKEN) throw new Error(`${SECRET_PATTERN_NAMES.GITHUB_TOKEN} differs between scripts/worker (${workerToken}) and scripts/worker-secret (${patterns.GITHUB_TOKEN})`)
  return patterns
}

export type BackupMessages = { messages: Record<string, string[]>; numbers: string[] }

function templateArguments(file: string, code: string, template: string): string[] {
  const names = [...template.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1])
  const bad = names.find((name) => !/^[a-z_]+$/.test(name))
  if (bad !== undefined || /\{\{|\}\}/.test(template)) throw new Error(`MESSAGES of scripts/${file}: ${code} must use plain {name} arguments only, found ${bad === undefined ? "a doubled brace" : `{${bad}}`}`)
  return [...new Set(names)]
}

export function extractBackupMessages(helper: string): BackupMessages {
  const file = "worker-backup-helper"
  const blocks = [...helper.matchAll(/^MESSAGES = \{\n((?:    "[a-z_]+": "[^"\\\n]*",\n)+)\}$/gm)]
  if (blocks.length !== 1) throw new Error(`MESSAGES must be assigned exactly once in scripts/${file} as one "code": "template" entry per line, found ${blocks.length}`)
  const messages = Object.fromEntries([...blocks[0][1].matchAll(/^    "([a-z_]+)": "([^"\\\n]*)",$/gm)].map(([, code, template]) => [code, templateArguments(file, code, template)]))
  const sets = [...helper.matchAll(/^NUMBERS = \{((?:"[a-z_]+"(?:, )?)+)\}$/gm)]
  if (sets.length !== 1) throw new Error(`NUMBERS must be assigned exactly once in scripts/${file} as a set of quoted argument names, found ${sets.length}`)
  const numbers = sets[0][1].split(", ").map((name) => name.slice(1, -1))
  return { messages, numbers }
}

export type WorkerConstants = { vncServePort: number; vncDisplayPort: number; vncWsPath: string; browserUnits: string[]; devHome: string; vncPasswordPath: string; happierUnit: string; lockWaitSeconds: number }

function devHomeOf(worker: string): string {
  return single(worker, "worker", "DEV_HOME", "(/[a-z0-9_/-]+)")
}

export function extractAgentProfile(worker: string): string {
  return underHome(worker, devHomeOf(worker), "CHROME_PROFILE")
}

export function extractWorkerConstants(worker: string): WorkerConstants {
  const devHome = devHomeOf(worker)
  return {
    vncServePort: port(worker, VNC_SERVE_PORT_NAME),
    vncDisplayPort: port(worker, "VNC_DISPLAY_PORT"),
    vncWsPath: single(worker, "worker", "VNC_WS_PATH", "(/[a-z0-9-]+)"),
    browserUnits: single(worker, "worker", "BROWSER_UNITS", "\\(([a-z0-9@. -]+)\\)").split(" "),
    devHome,
    vncPasswordPath: underHome(worker, devHome, "VNC_PASSWORD"),
    happierUnit: single(worker, "worker", "HAPPIER_UNIT", "([A-Za-z0-9@._-]+\\.service)"),
    lockWaitSeconds: Number(single(worker, "worker", "LOCK_WAIT", "([1-9][0-9]*)")),
  }
}

export const AUTH_KEY_REQUEST_FILE = "tailscale-auth-key.json"

const authKeyRequestSchema = z.strictObject({
  capabilities: z.strictObject({ devices: z.strictObject({ create: z.strictObject({ reusable: z.boolean(), ephemeral: z.boolean(), preauthorized: z.boolean(), tags: z.array(z.string().regex(/^tag:[a-z0-9-]+$/)).min(1) }) }) }),
  expirySeconds: z.number().int().positive(),
})

export type AuthKeyRequest = z.infer<typeof authKeyRequestSchema>

export function parseAuthKeyRequest(text: string): AuthKeyRequest {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`scripts/${AUTH_KEY_REQUEST_FILE} is not JSON`)
  }
  const parsed = authKeyRequestSchema.safeParse(json)
  if (!parsed.success) throw new Error(`scripts/${AUTH_KEY_REQUEST_FILE} is not an auth key request of the form {"capabilities": {"devices": {"create": {"reusable", "ephemeral", "preauthorized", "tags"}}}, "expirySeconds"}: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`)
  return parsed.data
}

export function workerBuildEnv(scripts: string): Record<string, string> {
  const workerScript = readFileSync(join(scripts, "worker"), "utf8")
  const workerSecret = readFileSync(join(scripts, "worker-secret"), "utf8")
  const worker = extractWorkerConstants(workerScript)
  const site = extractSiteConstants(workerSecret)
  const backup = extractBackupMessages(readFileSync(join(scripts, "worker-backup-helper"), "utf8"))
  return {
    WORKER_BACKUP_MESSAGES: JSON.stringify(backup.messages),
    WORKER_BACKUP_NUMBERS: backup.numbers.join(" "),
    WORKER_RELAY_FILE: site.relayFile,
    WORKER_RELAY_VARIABLE: site.relayVariable,
    WORKER_RELAY_PATTERN: extractRelayPattern(workerScript),
    WORKER_SECRET_PATTERNS: JSON.stringify(extractSecretPatterns(workerSecret, workerScript)),
    WORKER_SERVICES_FILE: site.servicesFile,
    WORKER_PROJECTS_FILE: site.projectsFile,
    WORKER_PROJECT_PREFIX_KEY: site.projectPrefixKey,
    WORKER_PROJECT_PREFIX_PATTERN: site.projectPrefixPattern,
    WORKER_TAILNET_DOMAIN_PATTERN: site.tailnetDomainPattern,
    WORKER_SERVICE_NAME: site.serviceName,
    WORKER_SERVICE_KEYS: site.serviceKeys.join(" "),
    WORKER_RESERVED_PROJECTS: readReservedProjects(scripts).join(" "),
    WORKER_LANGFUSE_ENVIRONMENT_MAX: String(extractLangfuseEnvironmentMax(readFileSync(join(scripts, "worker-throwaway"), "utf8"))),
    WORKER_VNC_SERVE_PORT: String(worker.vncServePort),
    WORKER_VNC_DISPLAY_PORT: String(worker.vncDisplayPort),
    WORKER_VNC_WS_PATH: worker.vncWsPath,
    WORKER_BROWSER_UNITS: worker.browserUnits.join(" "),
    WORKER_DEV_HOME: worker.devHome,
    WORKER_VNC_PASSWORD_PATH: worker.vncPasswordPath,
    WORKER_HAPPIER_UNIT: worker.happierUnit,
    WORKER_LOCK_WAIT_SECONDS: String(worker.lockWaitSeconds),
    WORKER_AUTH_KEY_REQUEST: JSON.stringify(parseAuthKeyRequest(readFileSync(join(scripts, AUTH_KEY_REQUEST_FILE), "utf8"))),
  }
}
