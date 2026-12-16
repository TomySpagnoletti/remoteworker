import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { promisify } from "node:util"
import { cache } from "react"
import { z } from "zod"
import { projectNameMax, TAILSCALE_LABEL_MAX } from "@/lib/project-name"
import { ADMIN_SERVICE_IDS } from "@/lib/worker/script-constants"
import { built } from "@/lib/built"
import { errorMessage } from "@/lib/settled"
import { childEnv } from "@/lib/child-env"

export const INCUS_PROJECT = "projects"
export const TEMPLATE_IMAGE = "template"
export const REFRESH_STATUS_FILE = "/var/lib/worker-refresh/status"
export const RETRY_STATUS_FILE = "/var/lib/worker-refresh/retry-status"
export const INTEGRITY_STATUS_FILE = "/var/lib/worker-refresh/integrity-status"
export const BACKUP_SUMMARY_FILE = "/var/lib/worker-backup/summary.json"
export const AUTOMATION_FILE = "/var/lib/worker-automation/automation.json"

const STATUS_TIMEOUT_MS = 10_000

export const SERVICES_FILE = built(process.env.WORKER_SERVICES_FILE, "WORKER_SERVICES_FILE", "worker-secret")
export const RELAY_FILE = built(process.env.WORKER_RELAY_FILE, "WORKER_RELAY_FILE", "worker-secret")
export const PROJECTS_FILE = built(process.env.WORKER_PROJECTS_FILE, "WORKER_PROJECTS_FILE", "worker-secret")
export const PROJECT_PREFIX_KEY = built(process.env.WORKER_PROJECT_PREFIX_KEY, "WORKER_PROJECT_PREFIX_KEY", "worker-secret")
const PROJECT_PREFIX = new RegExp(built(process.env.WORKER_PROJECT_PREFIX_PATTERN, "WORKER_PROJECT_PREFIX_PATTERN", "worker-secret"))
const TAILNET_DOMAIN = new RegExp(built(process.env.WORKER_TAILNET_DOMAIN_PATTERN, "WORKER_TAILNET_DOMAIN_PATTERN", "worker-secret"))
const RELAY_VARIABLE = built(process.env.WORKER_RELAY_VARIABLE, "WORKER_RELAY_VARIABLE", "worker-secret")
const RELAY_URL = new RegExp(built(process.env.WORKER_RELAY_PATTERN, "WORKER_RELAY_PATTERN", "worker"))
const SERVICE_LABEL = new RegExp(built(process.env.WORKER_SERVICE_NAME, "WORKER_SERVICE_NAME", "worker-secret"))
const SERVICE_KEY_LIST = built(process.env.WORKER_SERVICE_KEYS, "WORKER_SERVICE_KEYS", "worker-secret").split(" ")

export type AdminService = (typeof ADMIN_SERVICE_IDS)[number]

export type AdminServices = Record<AdminService, string>

export const SERVICE_KEYS = Object.fromEntries(ADMIN_SERVICE_IDS.map((id, index) => [id, SERVICE_KEY_LIST[index]])) as Record<AdminService, string>

export function parseAdminServices(text: string): AdminServices {
  const entries = envLines(SERVICES_FILE, text)
  const known: readonly string[] = Object.values(SERVICE_KEYS)
  const unknown = [...entries.keys()].filter((key) => !known.includes(key))
  if (unknown.length > 0) throw new Error(`${SERVICES_FILE}: unknown keys ${unknown.join(", ")}`)
  const missing = known.filter((key) => !entries.has(key))
  if (missing.length > 0) throw new Error(`${SERVICES_FILE}: missing ${missing.join(", ")}`)
  const invalid = known.filter((key) => !SERVICE_LABEL.test(entries.get(key)!))
  if (invalid.length > 0) throw new Error(`${SERVICES_FILE}: ${invalid.join(", ")} not a Tailscale service label`)
  const services = Object.fromEntries(Object.entries(SERVICE_KEYS).map(([service, key]) => [service, entries.get(key)!])) as AdminServices
  if (new Set(Object.values(services)).size !== known.length) throw new Error(`${SERVICES_FILE}: two services share a name`)
  return services
}

function envLines(file: string, text: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const line of text.split("\n").filter((line, index, all) => !(line === "" && index === all.length - 1))) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line)
    if (!match) throw new Error(`${file}: line ${JSON.stringify(line)} is not KEY=value`)
    if (entries.has(match[1])) throw new Error(`${file}: ${match[1]} set twice`)
    entries.set(match[1], match[2])
  }
  return entries
}

export function parseRelay(text: string): string {
  const relay = envLines(RELAY_FILE, text).get(RELAY_VARIABLE)
  if (relay === undefined) throw new Error(`${RELAY_FILE}: missing ${RELAY_VARIABLE}`)
  if (!RELAY_URL.test(relay)) throw new Error(`${RELAY_FILE}: ${RELAY_VARIABLE}=${relay} is not the https URL of a relay`)
  return relay
}

export function parseProjectPrefix(text: string): string {
  const entries = envLines(PROJECTS_FILE, text)
  const unknown = [...entries.keys()].filter((key) => key !== PROJECT_PREFIX_KEY)
  if (unknown.length > 0) throw new Error(`${PROJECTS_FILE}: unknown keys ${unknown.join(", ")}`)
  const prefix = entries.get(PROJECT_PREFIX_KEY)
  if (prefix === undefined) throw new Error(`${PROJECTS_FILE}: missing ${PROJECT_PREFIX_KEY}`)
  if (!PROJECT_PREFIX.test(prefix)) throw new Error(`${PROJECTS_FILE}: ${PROJECT_PREFIX_KEY}=${prefix} does not match ${PROJECT_PREFIX.source}`)
  if (projectNameMax(prefix) < 1) throw new Error(`${PROJECTS_FILE}: ${PROJECT_PREFIX_KEY}=${prefix} leaves no room for a project name in ${TAILSCALE_LABEL_MAX} characters`)
  return prefix
}

export const projectPrefix = cache(async (): Promise<{ prefix: string } | { error: string }> => {
  try {
    return { prefix: parseProjectPrefix(await readFile(PROJECTS_FILE, "utf8")) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
})

export const happierRelay = cache(async (): Promise<{ relay: string } | { error: string }> => {
  try {
    return { relay: parseRelay(await readFile(RELAY_FILE, "utf8")) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
})

export const adminServices = cache(async (): Promise<{ services: AdminServices } | { error: string }> => {
  try {
    return { services: parseAdminServices(await readFile(SERVICES_FILE, "utf8")) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
})

const statusSchema = z.object({ BackendState: z.literal("Running"), MagicDNSSuffix: z.string().regex(TAILNET_DOMAIN) })

export function parseTailnetDomain(json: string): string {
  return statusSchema.parse(JSON.parse(json)).MagicDNSSuffix
}

export type TailnetDomain = { domain: string } | { error: string }

async function readTailnetDomain(): Promise<TailnetDomain> {
  try {
    return { domain: parseTailnetDomain((await promisify(execFile)("tailscale", ["status", "--json", "--peers=false"], { timeout: STATUS_TIMEOUT_MS, env: childEnv() })).stdout) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export const tailnetDomain = cache(readTailnetDomain)

export const TAILNET_DOMAIN_MAX_AGE_MS = 60_000

export function rememberedDomain(read: () => Promise<TailnetDomain>, maxAgeMs: number, now: () => number = Date.now): () => Promise<TailnetDomain> {
  let last: { at: number; value: Promise<TailnetDomain> } | null = null
  return () => {
    if (last && now() - last.at < maxAgeMs) return last.value
    const current = { at: now(), value: read() }
    last = current
    void current.value.then((result) => {
      if ("error" in result && last === current) last = null
    })
    return current.value
  }
}

export const recentTailnetDomain = rememberedDomain(readTailnetDomain, TAILNET_DOMAIN_MAX_AGE_MS)

export function adminServiceUrl(domain: string, services: AdminServices, service: AdminService): string {
  return `https://${services[service]}.${domain}`
}
