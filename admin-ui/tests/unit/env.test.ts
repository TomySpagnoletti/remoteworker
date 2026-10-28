import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { APP_ENV } from "../support/app-env"
import { parseEnv } from "@/lib/env"

describe("parseEnv", () => {
  it("accepts a complete environment", () => {
    expect(parseEnv(APP_ENV).INCUS_SERVER_NAME).toBe("worker")
  })

  it.each(["INCUS_SERVER_NAME", "HISTORY_DIR", "GITHUB_TOKEN", "TS_AUTHKEY", "TS_OAUTH_CLIENT_ID", "TS_OAUTH_CLIENT_SECRET"])("names %s when it is missing, with no default", (name) => {
    const rest: Record<string, string> = { ...APP_ENV }
    delete rest[name]
    expect(() => parseEnv(rest)).toThrow(`missing or invalid environment variables: ${name}`)
  })

  it.each(["", "tskey-unit", "tskey-client-kUnit-x"])("refuses TS_AUTHKEY %j, which is not an auth key", (value) => {
    expect(() => parseEnv({ ...APP_ENV, TS_AUTHKEY: value })).toThrow("missing or invalid environment variables: TS_AUTHKEY")
  })

  it.each(["TAILNET_DOMAIN", "INCUS_PROJECT", "TEMPLATE_IMAGE", "REFRESH_STATUS_FILE", "SIGNOZ_URL", "LANGFUSE_URL", "HAPPIER_URL"])("has no %s, a fixed or derived value", (name) => {
    expect(parseEnv({ ...APP_ENV, [name]: "x" })).not.toHaveProperty(name)
  })

  it.each(["", "tskey-auth-kUnit-x", "kUnitCNTRL"])("refuses TS_OAUTH_CLIENT_SECRET %j, which is not an OAuth client secret", (value) => {
    expect(() => parseEnv({ ...APP_ENV, TS_OAUTH_CLIENT_SECRET: value })).toThrow("missing or invalid environment variables: TS_OAUTH_CLIENT_SECRET")
  })

  it("refuses an empty GITHUB_TOKEN, whose form only the worker command of each container checks", () => {
    expect(() => parseEnv({ ...APP_ENV, GITHUB_TOKEN: "" })).toThrow("missing or invalid environment variables: GITHUB_TOKEN")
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
