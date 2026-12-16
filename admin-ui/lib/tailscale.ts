import { Agent } from "undici"
import { z } from "zod"
import { Admission, boundedRequest, type HttpChannel } from "@/lib/bounded-request"
import { built } from "@/lib/built"
import { WORKER_TAG } from "@/lib/worker/commands"
import { AUTH_KEY_REQUEST_FILE, parseAuthKeyRequest, type AuthKeyRequest } from "@/lib/worker/script-constants"

export const TAILSCALE_API = "https://api.tailscale.com"

export type TailscaleApi = { baseUrl: string; clientId: string; clientSecret: string; channel: HttpChannel }

const TIMEOUT_MS = 10_000
const CONNECTIONS = 2

const tokenSchema = z.object({ access_token: z.string().min(1) })

export function tailscaleChannel(): HttpChannel {
  return { dispatcher: new Agent({ connect: { timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS, connections: CONNECTIONS }), admission: new Admission(CONNECTIONS) }
}

function request<T>(api: TailscaleApi, path: string, options: { method: "GET" | "POST" | "DELETE"; headers: Record<string, string>; body?: string }, read: (status: number, body: string) => T): Promise<T> {
  const url = `${api.baseUrl}${path}`
  return boundedRequest({
    channel: api.channel,
    url,
    options,
    read: async (response) => read(response.statusCode, await response.body.text()),
    deadlineMs: TIMEOUT_MS,
    timedOut: () => new Error(`Tailscale API ${path}: no complete answer within ${TIMEOUT_MS} ms`),
  })
}

export async function accessToken(api: TailscaleApi): Promise<string> {
  const body = new URLSearchParams({ client_id: api.clientId, client_secret: api.clientSecret, grant_type: "client_credentials" }).toString()
  return request(api, "/api/v2/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }, (status, text) => {
    if (status !== 200) throw new Error(`Tailscale OAuth token refused (${status}): ${text.trim()}`)
    return tokenSchema.parse(JSON.parse(text)).access_token
  })
}

const deviceSchema = z.object({ nodeId: z.string().min(1), name: z.string().min(1), isExternal: z.boolean(), tags: z.array(z.string()).optional() })
const devicesSchema = z.object({ devices: z.array(deviceSchema) })

export async function tailnetHostnames(api: TailscaleApi, domain: string): Promise<string[]> {
  const token = await accessToken(api)
  const devices = await request(api, "/api/v2/tailnet/-/devices", { method: "GET", headers: { authorization: `Bearer ${token}` } }, (status, text) => {
    if (status !== 200) throw new Error(`Tailscale refused to list devices (${status}): ${text.trim()}`)
    return devicesSchema.parse(JSON.parse(text)).devices
  })
  const suffix = `.${domain}`
  return devices.flatMap((device) => (!device.isExternal && device.name.endsWith(suffix) && !device.name.slice(0, -suffix.length).includes(".") ? [device.name.slice(0, -suffix.length)] : []))
}

export async function deleteWorkerDevice(api: TailscaleApi, nodeId: string): Promise<void> {
  const token = await accessToken(api)
  const path = `/api/v2/device/${encodeURIComponent(nodeId)}`
  const headers = { authorization: `Bearer ${token}` }
  const device = await request(api, path, { method: "GET", headers }, (status, text) => {
    if (status === 404) throw new Error(`Tailscale has no device ${nodeId} visible to the OAuth client (already removed, or not tagged for it)`)
    if (status !== 200) throw new Error(`Tailscale refused to read device ${nodeId} (${status}): ${text.trim()}`)
    return deviceSchema.parse(JSON.parse(text))
  })
  if (device.nodeId !== nodeId || device.isExternal || !device.tags?.includes(WORKER_TAG)) throw new Error(`Tailscale device ${nodeId} (${device.name}) is not a ${WORKER_TAG} device of this tailnet: not removed`)
  await request(api, path, { method: "DELETE", headers }, (status, text) => {
    if (status === 404) throw new Error(`Tailscale has no device ${nodeId} visible to the OAuth client (already removed, or not tagged for it)`)
    if (status !== 200) throw new Error(`Tailscale refused to delete device ${nodeId} (${status}): ${text.trim()}`)
  })
}

export const AUTH_KEY_REQUEST: AuthKeyRequest = parseAuthKeyRequest(built(process.env.WORKER_AUTH_KEY_REQUEST, "WORKER_AUTH_KEY_REQUEST", AUTH_KEY_REQUEST_FILE))

export type AuthKey = { id: string; key: string }

export class AuthKeyNotDeleted extends Error {
  constructor(
    readonly id: string,
    message: string
  ) {
    super(message)
    this.name = "AuthKeyNotDeleted"
  }
}

const authKeyIdSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9]+$/) })
const authKeySecretSchema = z.object({ key: z.string().regex(/^tskey-auth-[A-Za-z0-9]+-[A-Za-z0-9]+$/) })

export async function createWorkerAuthKey(api: TailscaleApi): Promise<AuthKey> {
  const token = await accessToken(api)
  const body = JSON.stringify(AUTH_KEY_REQUEST)
  const answer = await request(api, "/api/v2/tailnet/-/keys", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body }, (status, text) => {
    if (status !== 200) throw new Error(`Tailscale refused to create an auth key (${status}): ${text.trim()}`)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new Error("Tailscale answered the auth key creation with a body that is not JSON")
    }
  })
  const id = authKeyIdSchema.safeParse(answer)
  if (!id.success) throw new Error("Tailscale answered the auth key creation without a valid key id")
  const secret = authKeySecretSchema.safeParse(answer)
  if (secret.success) return { id: id.data.id, key: secret.data.key }
  try {
    await deleteAuthKey(api, id.data.id)
  } catch (error) {
    throw new AuthKeyNotDeleted(id.data.id, `Tailscale answered its creation without a valid secret, then its deletion failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  throw new Error(`Tailscale answered the creation of auth key ${id.data.id} without a valid secret: key deleted`)
}

export async function deleteAuthKey(api: TailscaleApi, id: string): Promise<void> {
  const token = await accessToken(api)
  await request(api, `/api/v2/tailnet/-/keys/${encodeURIComponent(id)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }, (status, text) => {
    if (status !== 200) throw new Error(`Tailscale refused to delete auth key ${id} (${status}): ${text.trim()}`)
  })
}
