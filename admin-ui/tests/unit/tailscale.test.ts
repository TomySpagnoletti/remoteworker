import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { AUTH_KEY_REQUEST, AuthKeyNotDeleted, createWorkerAuthKey, deleteAuthKey, deleteWorkerDevice, tailnetHostnames, tailscaleChannel, type TailscaleApi } from "@/lib/tailscale"
import { TAILSCALE_UP_TIMEOUT_SECONDS, WORKER_TAG } from "@/lib/worker/commands"
import { parseTailscaleNode, tailscaleProfileSaved } from "@/lib/worker/parse"

type Seen = { method: string | undefined; url: string | undefined; authorization: string | undefined; contentType: string | undefined; body: string }

const servers: ReturnType<typeof createServer>[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

async function tailscale(answer: (seen: Seen, response: ServerResponse) => void): Promise<{ api: TailscaleApi; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((request: IncomingMessage, response) => {
    let body = ""
    request.on("data", (chunk: Buffer) => (body += chunk.toString()))
    request.on("end", () => {
      const entry = { method: request.method, url: request.url, authorization: request.headers.authorization, contentType: request.headers["content-type"], body }
      seen.push(entry)
      answer(entry, response)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { api: { baseUrl: `http://127.0.0.1:${port}`, clientId: "kTestCNTRL", clientSecret: "tskey-client-kTestCNTRL-s3cret", channel: tailscaleChannel() }, seen }
}

const json = (response: ServerResponse, status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body))

const WORKER = { isExternal: false, tags: ["tag:worker"] }
const device = (nodeId: string, name: string, extra: object = WORKER) => ({ id: nodeId.slice(1, -5), nodeId, name, hostname: "container-hostname", ...extra })

describe("tailnetHostnames", () => {
  const answering = (devices: object[]) => tailscale((request, response) => (request.url === "/api/v2/oauth/token" ? json(response, 200, { access_token: "tok-1" }) : json(response, 200, { devices })))

  it("lists the devices with a client-credentials token and gives the names held in this tailnet, matched on the whole MagicDNS name, whatever their tag", async () => {
    const { api, seen } = await answering([device("nFooCNTRL", "proj-foo.example.ts.net"), device("nLaptopCNTRL", "proj-foo-1.example.ts.net", { isExternal: false }), device("nSharedCNTRL", "proj-bar.other.ts.net", { isExternal: true, tags: ["tag:worker"] }), device("nNearCNTRL", "proj-baz.example.ts.net.evil.ts.net"), device("nSubCNTRL", "a.proj-qux.example.ts.net")])
    expect(await tailnetHostnames(api, "example.ts.net")).toEqual(["proj-foo", "proj-foo-1"])
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST /api/v2/oauth/token", "GET /api/v2/tailnet/-/devices"])
    expect(seen[1].authorization).toBe("Bearer tok-1")
  })

  it("never counts a device shared from another tailnet, even under a name of this one", async () => {
    const { api } = await answering([device("nSharedCNTRL", "proj-foo.example.ts.net", { isExternal: true })])
    expect(await tailnetHostnames(api, "example.ts.net")).toEqual([])
  })

  it("refuses a listing it cannot read", async () => {
    const refused = await tailscale((request, response) => (request.url === "/api/v2/oauth/token" ? json(response, 200, { access_token: "tok-1" }) : json(response, 403, { message: "forbidden" })))
    await expect(tailnetHostnames(refused.api, "example.ts.net")).rejects.toThrow("Tailscale refused to list devices (403)")
    const untyped = await answering([{ nodeId: "nFooCNTRL", name: "proj-foo.example.ts.net" }])
    await expect(tailnetHostnames(untyped.api, "example.ts.net")).rejects.toThrow()
  })
})

describe("deleteWorkerDevice", () => {
  const answering = (body: object | null, deleted = 200) =>
    tailscale((request, response) => {
      if (request.url === "/api/v2/oauth/token") return json(response, 200, { access_token: "tok-1", token_type: "Bearer", expires_in: 3600 })
      if (request.method === "GET") return body === null ? json(response, 404, { message: "not found" }) : json(response, 200, body)
      return deleted === 200 ? response.writeHead(200).end() : json(response, deleted, { message: "missing scope devices:core" })
    })

  it("takes a client-credentials token, reads the device by its ID, then deletes it", async () => {
    const { api, seen } = await answering(device("nAlphaCNTRL", "proj-alpha.example.ts.net"))
    await deleteWorkerDevice(api, "nAlphaCNTRL")
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST /api/v2/oauth/token", "GET /api/v2/device/nAlphaCNTRL", "DELETE /api/v2/device/nAlphaCNTRL"])
    expect(seen[0].contentType).toBe("application/x-www-form-urlencoded")
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toEqual({ client_id: "kTestCNTRL", client_secret: "tskey-client-kTestCNTRL-s3cret", grant_type: "client_credentials" })
    expect(seen[0].authorization).toBeUndefined()
    expect(seen.slice(1).map(({ authorization }) => authorization)).toEqual(["Bearer tok-1", "Bearer tok-1"])
    expect(seen[2].body).toBe("")
  })

  it.each([
    ["a device shared from another tailnet", device("nAlphaCNTRL", "proj-alpha.other.ts.net", { isExternal: true, tags: ["tag:worker"] })],
    ["a device without tags", device("nAlphaCNTRL", "proj-alpha.example.ts.net", { isExternal: false })],
    ["a device of another tag", device("nAlphaCNTRL", "proj-alpha.example.ts.net", { isExternal: false, tags: ["tag:host"] })],
    ["another device than the one asked", device("nOtherCNTRL", "proj-alpha.example.ts.net")],
  ])("never deletes %s", async (_, body) => {
    const { api, seen } = await answering(body)
    await expect(deleteWorkerDevice(api, "nAlphaCNTRL")).rejects.toThrow("is not a tag:worker device of this tailnet: not removed")
    expect(seen.some(({ method }) => method === "DELETE")).toBe(false)
  })

  it("reports a refused token without trying anything else", async () => {
    const { api, seen } = await tailscale((_, response) => json(response, 401, { message: "invalid client" }))
    await expect(deleteWorkerDevice(api, "nAlphaCNTRL")).rejects.toThrow('Tailscale OAuth token refused (401): {"message":"invalid client"}')
    expect(seen).toHaveLength(1)
    const malformed = await tailscale((_, response) => json(response, 200, { token: "tok" }))
    await expect(deleteWorkerDevice(malformed.api, "nAlphaCNTRL")).rejects.toThrow()
    expect(malformed.seen).toHaveLength(1)
  })

  it("never counts a device it cannot see as removed", async () => {
    const { api } = await answering(null)
    await expect(deleteWorkerDevice(api, "nGoneCNTRL")).rejects.toThrow("Tailscale has no device nGoneCNTRL visible to the OAuth client")
  })

  it("reports a refused deletion", async () => {
    const { api } = await answering(device("nAlphaCNTRL", "proj-alpha.example.ts.net"), 403)
    await expect(deleteWorkerDevice(api, "nAlphaCNTRL")).rejects.toThrow("Tailscale refused to delete device nAlphaCNTRL (403)")
  })

  it("escapes the node ID into a single path segment", async () => {
    const { api, seen } = await answering(device("n/../x", "proj-alpha.example.ts.net"))
    await deleteWorkerDevice(api, "n/../x")
    expect(seen.slice(1).map(({ url }) => url)).toEqual(["/api/v2/device/n%2F..%2Fx", "/api/v2/device/n%2F..%2Fx"])
  })
})

describe("auth keys of new project containers", () => {
  const KEY = { id: "kNewKeyCNTRL", key: "tskey-auth-kNewKeyCNTRL-s3cretMaterial", keyType: "auth", ...AUTH_KEY_REQUEST }
  const answering = (created: { status: number; body: object }, deleted = 200) =>
    tailscale((request, response) => {
      if (request.url === "/api/v2/oauth/token") return json(response, 200, { access_token: "tok-1" })
      if (request.method === "POST") return json(response, created.status, created.body)
      return deleted === 200 ? response.writeHead(200).end() : json(response, deleted, { message: "forbidden" })
    })

  it("is, in scripts/tailscale-auth-key.json, a single-use, pre-approved, non-ephemeral key of the worker tag that outlives tailscale up by one minute", () => {
    expect(AUTH_KEY_REQUEST).toEqual({ capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: [WORKER_TAG] } } }, expirySeconds: TAILSCALE_UP_TIMEOUT_SECONDS + 60 })
  })

  it("asks for the key of scripts/tailscale-auth-key.json, and gives its id and secret", async () => {
    const { api, seen } = await answering({ status: 200, body: KEY })
    expect(await createWorkerAuthKey(api)).toEqual({ id: "kNewKeyCNTRL", key: "tskey-auth-kNewKeyCNTRL-s3cretMaterial" })
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(["POST /api/v2/oauth/token", "POST /api/v2/tailnet/-/keys"])
    expect(seen[1].authorization).toBe("Bearer tok-1")
    expect(seen[1].contentType).toBe("application/json")
    expect(JSON.parse(seen[1].body)).toEqual(AUTH_KEY_REQUEST)
  })

  it.each([
    ["a refusal", { status: 403, body: { message: "calling actor does not have enough permissions to perform this function" } }, "Tailscale refused to create an auth key (403): "],
    ["an answer without a key id", { status: 200, body: { ...KEY, id: undefined } }, "Tailscale answered the auth key creation without a valid key id"],
  ])("reports %s, never quoting a key", async (_, created, message) => {
    const { api, seen } = await answering(created)
    const error = await createWorkerAuthKey(api).then(() => null, (reason: Error) => reason)
    expect(error?.message).toContain(message)
    expect(error?.message).not.toContain("s3cretMaterial")
    expect(seen.some(({ method }) => method === "DELETE")).toBe(false)
  })

  it("reports a 200 answer that is not JSON with a fixed message, never quoting the body", async () => {
    const { api } = await tailscale((request, response) => (request.url === "/api/v2/oauth/token" ? json(response, 200, { access_token: "tok-1" }) : response.writeHead(200).end('{"id": "kNewKeyCNTRL", "key": "tskey-auth-kNewKeyCNTRL-s3cretMaterial"')))
    await expect(createWorkerAuthKey(api)).rejects.toThrow(/^Tailscale answered the auth key creation with a body that is not JSON$/)
  })

  it.each([
    ["without the secret", { ...KEY, key: undefined }],
    ["with another kind of key", { ...KEY, key: "tskey-client-kNewKeyCNTRL-s3cretMaterial" }],
  ])("deletes a key whose creation answer comes %s, then fails, never quoting it", async (_, body) => {
    const { api, seen } = await answering({ status: 200, body })
    const error = await createWorkerAuthKey(api).then(() => null, (reason: Error) => reason)
    expect(error?.message).toBe("Tailscale answered the creation of auth key kNewKeyCNTRL without a valid secret: key deleted")
    expect(seen.filter(({ method }) => method === "DELETE").map(({ url }) => url)).toEqual(["/api/v2/tailnet/-/keys/kNewKeyCNTRL"])
  })

  it("names the key it could not delete after a creation answer without a valid secret", async () => {
    const { api } = await answering({ status: 200, body: { ...KEY, key: undefined } }, 500)
    const error = await createWorkerAuthKey(api).then(() => null, (reason: Error) => reason)
    expect(error).toBeInstanceOf(AuthKeyNotDeleted)
    expect(error).toMatchObject({ id: "kNewKeyCNTRL", message: 'Tailscale answered its creation without a valid secret, then its deletion failed: Tailscale refused to delete auth key kNewKeyCNTRL (500): {"message":"forbidden"}' })
  })

  it("deletes a key by its id, escaped into a single path segment", async () => {
    const { api, seen } = await answering({ status: 200, body: KEY })
    await deleteAuthKey(api, "kNewKeyCNTRL")
    await deleteAuthKey(api, "k/../x")
    expect(seen.filter(({ method }) => method === "DELETE").map(({ url, authorization, body }) => [url, authorization, body])).toEqual([
      ["/api/v2/tailnet/-/keys/kNewKeyCNTRL", "Bearer tok-1", ""],
      ["/api/v2/tailnet/-/keys/k%2F..%2Fx", "Bearer tok-1", ""],
    ])
  })

  it("reports a refused deletion", async () => {
    const { api } = await answering({ status: 200, body: KEY }, 403)
    await expect(deleteAuthKey(api, "kNewKeyCNTRL")).rejects.toThrow("Tailscale refused to delete auth key kNewKeyCNTRL (403)")
  })
})

describe("parseTailscaleNode", () => {
  it("gives the stable node ID of a running node and nothing for a node that never joined", () => {
    expect(parseTailscaleNode(JSON.stringify({ BackendState: "Running", Self: { ID: "nAlphaCNTRL", DNSName: "proj-alpha.example.ts.net." } }))).toBe("nAlphaCNTRL")
    expect(parseTailscaleNode(JSON.stringify({ BackendState: "NeedsLogin", Self: { ID: "", DNSName: "" } }))).toBeNull()
    expect(parseTailscaleNode(JSON.stringify({ BackendState: "NeedsLogin" }))).toBeNull()
  })

  it("keeps the node ID whatever the state, and refuses a joined state without one", () => {
    expect(parseTailscaleNode(JSON.stringify({ BackendState: "Stopped", Self: { ID: "nAlphaCNTRL" } }))).toBe("nAlphaCNTRL")
    expect(parseTailscaleNode(JSON.stringify({ BackendState: "NeedsLogin", Self: { ID: "nAlphaCNTRL" } }))).toBe("nAlphaCNTRL")
    expect(() => parseTailscaleNode(JSON.stringify({ BackendState: "Running", Self: { ID: "" } }))).toThrow("tailscale is Running but reports no node ID")
    expect(() => parseTailscaleNode(JSON.stringify({ BackendState: "Stopped" }))).toThrow("tailscale is Stopped but reports no node ID")
  })
})

describe("tailscaleProfileSaved", () => {
  const state = (entries: Record<string, string>) => JSON.stringify(entries)

  it("tells a node that logged in once from one that never did, by the profiles tailscaled saved", () => {
    expect(tailscaleProfileSaved(state({ _machinekey: btoa("privkey:k") }))).toBe(false)
    expect(tailscaleProfileSaved(state({ _machinekey: btoa("privkey:k"), _profiles: btoa("{}") }))).toBe(false)
    expect(tailscaleProfileSaved(state({ _machinekey: btoa("privkey:k"), _profiles: btoa(JSON.stringify({ a1b2: { ID: "a1b2" } })) }))).toBe(true)
  })

  it.each([
    ["no JSON", '{"_machinekey": "privkey:secret'],
    ["a value that is not encoded bytes", '{"_machinekey": "privkey:secret", "_profiles": 3}'],
    ["profiles that are not a JSON object", state({ _machinekey: "privkey:secret", _profiles: btoa("[1]") })],
    ["profiles that are not base64", state({ _machinekey: "privkey:secret", _profiles: "privkey:secret!" })],
  ])("refuses a state with %s, never quoting it", (_, text) => {
    let message = ""
    try {
      tailscaleProfileSaved(text)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/tailscaled\.state/)
    expect(message).not.toContain("privkey")
  })
})
