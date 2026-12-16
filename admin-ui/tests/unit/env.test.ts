import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { APP_ENV } from "../support/app-env"
import { parseEnv } from "@/lib/env"
import { incusCredentials } from "@/lib/incus"

describe("parseEnv", () => {
  it("accepts a complete environment", () => {
    expect(parseEnv(APP_ENV).INCUS_SERVER_NAME).toBe("worker")
  })

  it.each(["INCUS_SERVER_NAME", "HISTORY_DIR", "GITHUB_TOKEN", "TS_OAUTH_CLIENT_ID", "TS_OAUTH_CLIENT_SECRET"])("names %s when it is missing, with no default", (name) => {
    const rest: Record<string, string> = { ...APP_ENV }
    delete rest[name]
    expect(() => parseEnv(rest)).toThrow(`missing or invalid environment variables: ${name}`)
  })

  it.each(["TAILNET_DOMAIN", "INCUS_PROJECT", "TEMPLATE_IMAGE", "REFRESH_STATUS_FILE", "SIGNOZ_URL", "LANGFUSE_URL", "HAPPIER_URL"])("has no %s, a fixed or derived value", (name) => {
    expect(parseEnv({ ...APP_ENV, [name]: "x" })).not.toHaveProperty(name)
  })

  it.each(["", "tskey-auth-kUnit-x", "kUnitCNTRL"])("refuses TS_OAUTH_CLIENT_SECRET %j, which is not an OAuth client secret", (value) => {
    expect(() => parseEnv({ ...APP_ENV, TS_OAUTH_CLIENT_SECRET: value })).toThrow("missing or invalid environment variables: TS_OAUTH_CLIENT_SECRET")
  })

  it.each(["", "ghp_classicTokenNotFineGrained0123456789", "github_pat_short"])("refuses GITHUB_TOKEN %j, which is not a fine-grained token", (value) => {
    expect(() => parseEnv({ ...APP_ENV, GITHUB_TOKEN: value })).toThrow("missing or invalid environment variables: GITHUB_TOKEN")
  })

  it.each([
    "$argon2i$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo",
    "$argon2d$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo",
    "$argon2id$broken",
    "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ",
  ])("refuses ADMIN_PASSWORD_HASH %j, which is not a complete argon2id hash", (value) => {
    expect(() => parseEnv({ ...APP_ENV, ADMIN_PASSWORD_HASH: value })).toThrow("missing or invalid environment variables: ADMIN_PASSWORD_HASH")
  })

  it.each(["https://10.10.0.1:8443/", "http://10.10.0.1:8443", "https://10.10.0.1", "https://10.10.0.1:8443/1.0"])("refuses INCUS_URL %j, which is not https://<address>:<port>", (value) => {
    expect(() => parseEnv({ ...APP_ENV, INCUS_URL: value })).toThrow("missing or invalid environment variables: INCUS_URL")
  })

  it("takes INCUS_URL as written", () => {
    expect(parseEnv({ ...APP_ENV, INCUS_URL: "https://10.10.0.1:8443" }).INCUS_URL).toBe("https://10.10.0.1:8443")
  })
})

describe("Incus credentials checked at startup", () => {
  it("names the first key whose file is unreadable", () => {
    const own = join(import.meta.dirname, "env.test.ts")
    expect(() => incusCredentials({ ...APP_ENV, INCUS_CA: own, INCUS_CERT: own })).toThrow("INCUS_KEY unreadable: ENOENT")
    expect(() => incusCredentials(APP_ENV)).toThrow("INCUS_CA unreadable")
    expect(incusCredentials({ ...APP_ENV, INCUS_CA: own, INCUS_CERT: own, INCUS_KEY: own }).key.length).toBeGreaterThan(0)
  })
})

describe("admin-ui.service", () => {
  const setting = (text: string, key: string) => text.split("\n").filter((line) => line.startsWith(`${key}=`)).map((line) => line.slice(key.length + 1))

  it("lets the running server write only the HISTORY_DIR of .env.example, never its own code", () => {
    const unit = readFileSync(join(import.meta.dirname, "../../worker-scripts/admin-ui.service"), "utf8")
    const env = readFileSync(join(import.meta.dirname, "../../.env.example"), "utf8")
    expect(setting(unit, "ProtectSystem")).toEqual(["strict"])
    expect(setting(unit, "ProtectHome")).toEqual(["read-only"])
    expect(setting(unit, "ReadWritePaths")).toEqual(setting(env, "HISTORY_DIR"))
    expect(setting(env, "HISTORY_DIR")).toHaveLength(1)
  })
})
