import { describe, expect, it } from "vitest"
import { z } from "zod"
import { accessToken, AUTH_KEY_REQUEST, createWorkerAuthKey, deleteAuthKey, TAILSCALE_API, tailscaleChannel } from "@/lib/tailscale"
import { localTailscaleClient } from "../support/local-env"

const api = { baseUrl: TAILSCALE_API, ...localTailscaleClient(), channel: tailscaleChannel() }

const keySchema = z.object({ id: z.string(), keyType: z.string(), capabilities: z.unknown(), expirySeconds: z.number().optional(), created: z.string(), expires: z.string(), invalid: z.boolean().optional() })

async function tailnetApi(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  return fetch(`${TAILSCALE_API}/api/v2/tailnet/-${path}`, { ...init, headers: { authorization: `Bearer ${await accessToken(api)}`, ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(10_000) })
}

async function readKey(id: string) {
  const response = await tailnetApi(`/keys/${encodeURIComponent(id)}`)
  if (response.status === 404) return null
  expect(response.status).toBe(200)
  return keySchema.parse(await response.json())
}

async function activeKeyIds(): Promise<string[]> {
  const response = await tailnetApi("/keys")
  expect(response.status).toBe(200)
  return (z.object({ keys: z.array(z.object({ id: z.string() })).nullable() }).parse(await response.json()).keys ?? []).map((key) => key.id)
}

describe("auth key of a new project container, against the real Tailscale API with the OAuth client of .env.local", () => {
  it("has a token whose scope and tags fields hold exactly the scopes and the tag of the setup", async () => {
    const response = await fetch(`${TAILSCALE_API}/api/v2/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: api.clientId, client_secret: api.clientSecret, grant_type: "client_credentials" }).toString(), signal: AbortSignal.timeout(10_000) })
    expect(response.status).toBe(200)
    const token = (await response.json()) as Record<string, unknown>
    const seen = { scope: typeof token.scope === "string" ? token.scope.split(" ").sort() : token.scope, tags: token.tags }
    expect(seen).toEqual({ scope: ["auth_keys", "devices:core", "devices:core:read", "devices:posture_attributes:read", "policy_file:read"], tags: "tag:worker" })
  })

  it("refuses a key for a tag other than tag:worker", async () => {
    const response = await tailnetApi("/keys", { method: "POST", body: JSON.stringify({ capabilities: { devices: { create: { ...AUTH_KEY_REQUEST.capabilities.devices.create, tags: ["tag:host"] } } }, expirySeconds: AUTH_KEY_REQUEST.expirySeconds }) })
    const created = response.status === 200 ? z.object({ id: z.string() }).parse(await response.json()).id : null
    try {
      expect(response.status).toBe(400)
    } finally {
      if (created) await deleteAuthKey(api, created)
    }
  })

  it("is created with exactly the production capabilities and expiry, then deleted and gone, never used by a device", async () => {
    const { id, key } = await createWorkerAuthKey(api)
    let deleted = false
    try {
      expect(key.startsWith(`tskey-auth-${id}-`), "the secret names its key id").toBe(true)
      const created = await readKey(id)
      expect(created && { keyType: created.keyType, capabilities: created.capabilities, invalid: created.invalid ?? false }).toEqual({ keyType: "auth", capabilities: AUTH_KEY_REQUEST.capabilities, invalid: false })
      expect(Math.abs(Date.parse(created!.expires) - Date.parse(created!.created) - AUTH_KEY_REQUEST.expirySeconds * 1000)).toBeLessThanOrEqual(1000)
      expect(await activeKeyIds()).toContain(id)
      await deleteAuthKey(api, id)
      deleted = true
      const gone = await readKey(id)
      expect(gone === null || gone.invalid === true, "deleted key still valid").toBe(true)
      expect(await activeKeyIds()).not.toContain(id)
    } finally {
      if (!deleted) await deleteAuthKey(api, id)
    }
  })
})
