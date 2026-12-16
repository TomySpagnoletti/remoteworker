import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { adminServiceUrl, parseAdminServices, parseTailnetDomain, rememberedDomain, SERVICES_FILE, TAILNET_DOMAIN_MAX_AGE_MS, tailnetDomain } from "@/lib/site"

const SERVICES = "SERVICE_ADMIN=s-0a1b2c3d\nSERVICE_SIGNOZ=s-4e5f6a7b\nSERVICE_LANGFUSE=s-8c9d0e1f\nSERVICE_HAPPIER=s-2a3b4c5d\n"

describe("tailnet domain", () => {
  const status = (backend: string, suffix: string) => JSON.stringify({ BackendState: backend, MagicDNSSuffix: suffix, Self: { DNSName: "admin-node.example.ts.net." } })

  it("is the MagicDNS suffix of the admin node", () => {
    expect(parseTailnetDomain(status("Running", "example.ts.net"))).toBe("example.ts.net")
  })

  it.each([
    ["a node off the tailnet", status("NeedsLogin", "example.ts.net")],
    ["a missing tailnet suffix", status("Running", "")],
    ["a suffix that is not a domain", status("Running", "example.ts.net.")],
    ["a suffix carrying a URL", status("Running", "evil.example/x")],
  ])("refuses %s", (_, json) => {
    expect(() => parseTailnetDomain(json)).toThrow()
  })

  it("accepts exactly the suffixes bash accepts with TAILNET_DOMAIN_PATTERN of scripts/worker-secret", () => {
    const suffixes = ["example.ts.net", "tail-1a2b.ts.net", "a.b", "", "example", "example.ts.net.", ".example.ts.net", "Example.ts.net", "evil.example/x", "a..b", "exa mple.ts.net"]
    const script = `eval "$(grep '^TAILNET_DOMAIN_PATTERN=' "$1")"; shift; for d; do [[ $d =~ $TAILNET_DOMAIN_PATTERN ]] && echo 1 || echo 0; done`
    const bash = execFileSync("bash", ["-c", script, "bash", join(import.meta.dirname, "../../worker-scripts/worker-secret"), ...suffixes], { encoding: "utf8" }).trim().split("\n")
    const accepted = (suffix: string) => {
      try {
        parseTailnetDomain(status("Running", suffix))
        return "1"
      } catch {
        return "0"
      }
    }
    expect(suffixes.map(accepted)).toEqual(bash)
    expect(bash.slice(0, 3)).toEqual(["1", "1", "1"])
  })
})

describe("admin service names", () => {
  it("reads the four Tailscale service labels the host writes, and builds each URL from them and the tailnet domain", () => {
    const services = parseAdminServices(SERVICES)
    expect(services).toEqual({ admin: "s-0a1b2c3d", signoz: "s-4e5f6a7b", langfuse: "s-8c9d0e1f", happier: "s-2a3b4c5d" })
    expect(adminServiceUrl("example.ts.net", services, "signoz")).toBe("https://s-4e5f6a7b.example.ts.net")
    expect(adminServiceUrl("renamed.ts.net", services, "happier")).toBe("https://s-2a3b4c5d.renamed.ts.net")
  })

  it.each([
    ["a missing key", SERVICES.replace("SERVICE_HAPPIER=s-2a3b4c5d\n", ""), "missing SERVICE_HAPPIER"],
    ["an empty value", SERVICES.replace("s-2a3b4c5d", ""), "SERVICE_HAPPIER not a Tailscale service label"],
    ["a quoted value", SERVICES.replace("s-2a3b4c5d", '"s-2a3b4c5d"'), "SERVICE_HAPPIER not a Tailscale service label"],
    ["a label that is not a DNS label", SERVICES.replace("s-2a3b4c5d", "S_2A"), "SERVICE_HAPPIER not a Tailscale service label"],
    ["two services under one name", SERVICES.replace("s-2a3b4c5d", "s-0a1b2c3d"), "two services share a name"],
    ["a key set twice", `${SERVICES}SERVICE_ADMIN=s-ffffffff\n`, "SERVICE_ADMIN set twice"],
    ["an unknown key", `${SERVICES}SERVICE_GRAFANA=s-ffffffff\n`, "unknown keys SERVICE_GRAFANA"],
    ["a comment", `# names\n${SERVICES}`, "is not KEY=value"],
    ["a blank line", SERVICES.replace("\n", "\n\n"), "is not KEY=value"],
    ["an empty file", "", "missing SERVICE_ADMIN, SERVICE_SIGNOZ, SERVICE_LANGFUSE, SERVICE_HAPPIER"],
  ])("refuses %s, naming the file", (_, text, message) => {
    expect(() => parseAdminServices(text)).toThrow(`${SERVICES_FILE}: `)
    expect(() => parseAdminServices(text)).toThrow(message)
  })
})

describe("rememberedDomain", () => {
  it("reads a domain once per period and shares a read in flight", async () => {
    let clock = 0
    let reads = 0
    const read = rememberedDomain(async () => ({ domain: `example${reads++}.ts.net` }), TAILNET_DOMAIN_MAX_AGE_MS, () => clock)
    const [first, second] = await Promise.all([read(), read()])
    expect(first).toEqual({ domain: "example0.ts.net" })
    expect(second).toBe(first)
    clock = TAILNET_DOMAIN_MAX_AGE_MS - 1
    expect(await read()).toBe(first)
    clock = TAILNET_DOMAIN_MAX_AGE_MS
    expect(await read()).toEqual({ domain: "example1.ts.net" })
    expect(reads).toBe(2)
  })

  it("keeps no failure: the next request reads again", async () => {
    const results: Array<{ domain: string } | { error: string }> = [{ error: "tailscaled not running" }, { domain: "example.ts.net" }]
    let reads = 0
    const read = rememberedDomain(async () => results[reads++], TAILNET_DOMAIN_MAX_AGE_MS, () => 0)
    const [first, second] = await Promise.all([read(), read()])
    expect(first).toEqual({ error: "tailscaled not running" })
    expect(second).toBe(first)
    expect(await read()).toEqual({ domain: "example.ts.net" })
    expect(reads).toBe(2)
  })
})

describe("tailnet domain read", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("runs tailscale status with PATH alone, never the UI secrets", async () => {
    const bin = mkdtempSync(join(tmpdir(), "site-tailscale-"))
    try {
      writeFileSync(join(bin, "tailscale"), `#!/bin/sh\n[ "$*" = "status --json --peers=false" ] || exit 64\nprintf '{"BackendState": "Running", "MagicDNSSuffix": "%sexample.ts.net"}\\n' "\${SESSION_SECRET:+leaked.}"\n`)
      chmodSync(join(bin, "tailscale"), 0o755)
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`)
      vi.stubEnv("SESSION_SECRET", "unit-session-secret")
      expect(await tailnetDomain()).toEqual({ domain: "example.ts.net" })
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })
})
