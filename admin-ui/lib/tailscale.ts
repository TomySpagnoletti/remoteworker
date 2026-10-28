import { Agent } from "undici"
import { z } from "zod"
import { Admission, boundedRequest, type HttpChannel } from "@/lib/bounded-request"
import { WORKER_TAG } from "@/lib/worker/commands"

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

async function accessToken(api: TailscaleApi): Promise<string> {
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
