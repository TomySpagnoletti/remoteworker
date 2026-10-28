import { describe, expect, it } from "vitest"
import { cliConfig } from "@/lib/cli-config"
import { parseEnv } from "@/lib/env"
import { APP_ENV } from "../support/app-env"

const M365 = { M365_CLIENT_ID: "9c1e7a4b-2d3f-4b6a-8e5c-1f0a7d9b3c24", M365_TENANT_ID: "0b5d6f2e-6c1a-4e8f-9d3b-7a2c4e1f8a90" }
const GOOGLE = { GOOGLE_OAUTH_CLIENT_ID: "123456789012-abcdefghij0123456789klmnopqrstuv.apps.googleusercontent.com", GOOGLE_OAUTH_PROJECT_ID: "worker-workspace-01", GOOGLE_OAUTH_CLIENT_SECRET: "GOCSPX-g00gleS3cretValue_0123456789" }

describe("installation values of the command-line tool connections", () => {
  it("are optional at startup: the interface runs without them", () => {
    expect(() => parseEnv(APP_ENV)).not.toThrow()
  })

  it("name every missing or malformed value of one connection, and the worker-secret command that sets them", () => {
    expect(cliConfig("m365", {})).toEqual({ ok: false, missing: ["M365_CLIENT_ID", "M365_TENANT_ID"], command: "microsoft-365-app" })
    expect(cliConfig("m365", { ...M365, M365_TENANT_ID: "contoso" })).toEqual({ ok: false, missing: ["M365_TENANT_ID"], command: "microsoft-365-app" })
    expect(cliConfig("gws", { ...GOOGLE, GOOGLE_OAUTH_CLIENT_SECRET: "" })).toEqual({ ok: false, missing: ["GOOGLE_OAUTH_CLIENT_SECRET"], command: "google-oauth" })
  })

  it("keep each connection independent of the other", () => {
    expect(cliConfig("m365", M365)).toEqual({ ok: true, values: M365 })
    expect(cliConfig("gws", M365)).toMatchObject({ ok: false, command: "google-oauth" })
    expect(cliConfig("gws", GOOGLE)).toEqual({ ok: true, values: GOOGLE })
  })
})
