import { describe, expect, it } from "vitest"
import { gwsConsent, loopbackRedirect, m365DeviceLogin, twgDeviceLogin, parseCliStatus, vercelDeviceLogin, agentRefusal, parseAgentActivity, parseWorkerExitCodes, parseToolVersions, parseBrowserState, happierLink, happierLinkSecrets, happierLinkServer, withoutQrCode, parseClaudeAuthMethod, parseRemoteControlState, isLoginUrl, parseHappierService, parseHappierStatus, loginUrl, parseDeviceCode, parseHostKey, parseRefreshStatus, parseTailscaleStatus, stripAnsi } from "@/lib/worker/parse"
import { BROWSER_UNITS, browserState } from "@/lib/worker/commands"
import { happierStatusJson, PAIRED, RELAY } from "../support/happier-status"

const CODEX_DEVICE_AUTH = [
  "Welcome to Codex [v\u001b[90m0.156.1\u001b[0m]",
  "\u001b[90mOpenAI's command-line coding agent\u001b[0m",
  "",
  "Follow these steps to sign in with ChatGPT using device code authorization:",
  "",
  "1. Open this link in your browser and sign in to your account",
  "   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m",
  "",
  "2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m",
  "   \u001b[94mTANP-5ZZCD\u001b[0m",
  "",
].join("\n")

const CLAUDE_LOGIN = [
  "Opening browser to sign in…",
  "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile&state=NKRhXY2BBh7TNGH6uN-2MXH3OAYhwGv2sg5_vjW10OM",
  "Paste code here if prompted > ",
].join("\n")

describe("stripAnsi", () => {
  it("removes color, cursor and OSC sequences", () => {
    expect(stripAnsi("\u001b[1;32mok\u001b[0m \u001b[2K\u001b[1Gdone \u001b]8;;https://x\u0007link\u001b]8;;\u0007")).toBe("ok done link")
  })
})

describe("codex device auth output", () => {
  it("yields the verification URL without escape codes", () => {
    expect(loginUrl(CODEX_DEVICE_AUTH)).toBe("https://auth.openai.com/codex/device")
  })

  it("yields the one-time code", () => {
    expect(parseDeviceCode(CODEX_DEVICE_AUTH)).toBe("TANP-5ZZCD")
  })

  it("yields nothing before the code is printed", () => {
    expect(parseDeviceCode(CODEX_DEVICE_AUTH.split("2. Enter")[0])).toBeUndefined()
  })
})

describe("claude login output", () => {
  it("yields the full authorize URL", () => {
    const url = loginUrl(CLAUDE_LOGIN)
    expect(url).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?code=true&/)
    expect(url).toMatch(/state=NKRhXY2BBh7TNGH6uN-2MXH3OAYhwGv2sg5_vjW10OM$/)
  })

  it("does not mistake the URL for a device code", () => {
    expect(parseDeviceCode("Paste code here if prompted > ")).toBeUndefined()
  })
})

describe("isLoginUrl", () => {
  it.each(["https://claude.com/cai/oauth/authorize?x=1", "https://claude.ai/login", "https://console.claude.ai/x", "https://auth.openai.com/codex/device"])("accepts %s", (url) => {
    expect(isLoginUrl(url)).toBe(true)
  })

  it.each(["http://claude.com/x", "https://claude.com.evil.example/x", "https://evilclaude.com/x", "https://openai.com/x", "https://user@claude.com/x", "https://claude.com:8443/x", "https://auth.openai.com.evil/x", "not a url"])("rejects %s", (url) => {
    expect(isLoginUrl(url)).toBe(false)
  })

  it("skips foreign URLs and keeps the first login URL", () => {
    expect(loginUrl("see https://evil.example/a then https://claude.ai/b\n")).toBe("https://claude.ai/b")
    expect(loginUrl("only https://evil.example/a\n")).toBeUndefined()
  })

  it("waits for the end of a URL or code split across output chunks", () => {
    expect(loginUrl("visit: https://claude.com/cai/oauth/authorize?code=true&cli")).toBeUndefined()
    expect(loginUrl("visit: https://claude.com/cai/oauth/authorize?code=true&client_id=x\n")).toBe("https://claude.com/cai/oauth/authorize?code=true&client_id=x")
    expect(parseDeviceCode("   TANP-5Z")).toBeUndefined()
    expect(parseDeviceCode("   TANP-5ZZCD\u001b[0m\n")).toBe("TANP-5ZZCD")
  })
})

describe("command-line tool logins", () => {
  it("reads the Vercel device URL and its code, only from vercel.com", () => {
    expect(vercelDeviceLogin("> \n  Visit https://vercel.com/oauth/device?user_code=TTLB-HWVP\n\nWaiting for authentication...\n")).toEqual({ url: "https://vercel.com/oauth/device?user_code=TTLB-HWVP", code: "TTLB-HWVP" })
    expect(vercelDeviceLogin("Visit https://vercel.com.evil.example/oauth/device?user_code=TTLB-HWVP\n")).toBeUndefined()
    expect(vercelDeviceLogin("Visit https://vercel.com/oauth/device?user_code=TTLB-HW")).toBeUndefined()
    expect(vercelDeviceLogin("Visit https://vercel.com/docs?user_code=TTLB-HWVP\n")).toBeUndefined()
  })

  it("reads the TWG device page and code from its plain terminal output, carriage returns and colours included", () => {
    const out = "\u001b[1m  TWG Login (OAuth)\u001b[0m\r\n  🔐 OAuth Device Authentication\r\n  Visit: https://auth.atlassian.com/oauth/activate?user_code=1A72-0170\r\n  Code:  1A72-0170\r\n  ⚠️  Only approve this request if you initiated it from your terminal.\r\n"
    expect(twgDeviceLogin(out)).toEqual({ url: "https://auth.atlassian.com/oauth/activate?user_code=1A72-0170", code: "1A72-0170" })
    expect(twgDeviceLogin(out.replace("Code:  1A72-0170", "Code:  9Z99-0000"))).toBeUndefined()
    expect(twgDeviceLogin(out.replace("auth.atlassian.com", "auth.atlassian.com.evil.example"))).toBeUndefined()
    expect(twgDeviceLogin("  Visit: https://auth.atlassian.com/oauth/activate?user_code=1A72-0170\r\n  Code:  1A72-01")).toBeUndefined()
  })

  it("reads the Microsoft device page and code", () => {
    expect(m365DeviceLogin("🌶️  To sign in, use a web browser to open the page https://login.microsoft.com/device and enter the code LTFHYMSFV to authenticate.\n")).toEqual({ url: "https://login.microsoft.com/device", code: "LTFHYMSFV" })
    expect(m365DeviceLogin("To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ABC123XYZ to authenticate.\n")).toEqual({ url: "https://microsoft.com/devicelogin", code: "ABC123XYZ" })
    expect(m365DeviceLogin("open the page https://login.microsoft.com.evil.example/device and enter the code LTFHYMSFV to authenticate.\n")).toBeUndefined()
    expect(m365DeviceLogin("open the page https://login.microsoft.com/device and enter the code LTFHYM")).toBeUndefined()
  })

  it("reads the Google consent URL and the port of its local callback", () => {
    const url = "https://accounts.google.com/o/oauth2/auth?scope=openid&access_type=offline&redirect_uri=http://localhost:34519&response_type=code&client_id=1-a.apps.googleusercontent.com"
    expect(gwsConsent(`Open this URL in your browser to authenticate:\n\n  ${url}\n`)).toEqual({ url, port: 34519 })
    expect(gwsConsent(`  ${url.replace("http://localhost:34519", "http://evil.example:34519")}\n`)).toBeUndefined()
    expect(gwsConsent(`  ${url.replace("http://localhost:34519", "http://localhost")}\n`)).toBeUndefined()
  })

  it.each([
    ["http://localhost:34519/?code=4/0Ab&scope=openid", "http://localhost:34519/?code=4/0Ab&scope=openid"],
    [" http://127.0.0.1:34519/?state=x&code=c ", "http://127.0.0.1:34519/?state=x&code=c"],
    ["https://localhost:34519/?code=c", null],
    ["http://localhost:34520/?code=c", null],
    ["http://user:pw@localhost:34519/?code=c", null],
    ["http://localhost.evil.example:34519/?code=c", null],
    ["http://localhost:34519/?error=access_denied", null],
    ["localhost:34519/?code=c", null],
  ])("accepts as the callback of port 34519 only a local http address with a code: %s", (pasted, expected) => {
    expect(loopbackRedirect(pasted, 34519)).toBe(expected)
  })

  const result = (exitCode: number, stdout: string, stderr = "") => ({ exitCode, stdout, stderr })
  const TELEMETRY = "Vercel CLI 62.5.0 (Node.js 24.21.0)\n> NOTE: The Vercel CLI now collects telemetry regarding usage of the CLI.\n> This information is used to shape the CLI roadmap and prioritize features.\n> You can learn more, including how to opt-out if you'd not like to participate in this program, by visiting the following URL:\n> https://vercel.com/docs/cli/about-telemetry\n"

  it.each([
    ["gh", result(0, "github.com\n  ✓ Logged in to github.com account octocat (keyring)\n"), { loggedIn: true }],
    ["gh", result(1, "", "You are not logged into any GitHub hosts. To log in, run: gh auth login\n"), { loggedIn: false }],
    ["gh", result(1, "github.com\n  X Failed to log in to github.com account someone (/home/dev/.config/gh/hosts.yml)\n  - The token in /home/dev/.config/gh/hosts.yml is invalid.\n"), { error: "github.com X Failed to log in to github.com account someone (/home/dev/.config/gh/hosts.yml) - The token in /home/dev/.config/gh/hosts.yml is invalid. (exit 1)" }],
    ["vercel", result(0, "octocat\n", "Vercel CLI 62.5.0\n"), { loggedIn: true }],
    ["vercel", result(1, "", `${TELEMETRY}> Logged out.\n> Run \`vercel deploy --temporary\` to create a temporary deployment you can claim later, or \`vercel login\` to log in.\n`), { loggedIn: false }],
    ["vercel", result(1, "", `${TELEMETRY}Error: The specified token is not valid. Use \`vercel login\` to generate a new token.\n`), { error: "Error: The specified token is not valid. Use `vercel login` to generate a new token. (exit 1)" }],
    ["supabase", result(0, "4b1e…\n"), { loggedIn: true }],
    ["supabase", result(1, "", "Access token not provided. Supply an access token by running `supabase login` or setting the SUPABASE_ACCESS_TOKEN environment variable.\nTry rerunning the command with --debug to troubleshoot the error.\n"), { loggedIn: false }],
    ["supabase", result(1, "", "Authentication failed: your access token is invalid or has expired. Run `supabase login` to re-authenticate.\n"), { error: "Authentication failed: your access token is invalid or has expired. Run `supabase login` to re-authenticate. (exit 1)" }],
    ["m365", result(0, '"Logged out"\n'), { loggedIn: false }],
    ["m365", result(0, '{"connectedAs":"admin@contoso.onmicrosoft.com","authType":"deviceCode","appId":"x","appTenant":"y","cloudType":"Public"}\n'), { loggedIn: true }],
    ["m365", result(0, '{"error":"post_request_failed"}\n'), { error: '{"error":"post_request_failed"} (exit 0)' }],
    ["m365", result(1, "", "boom\n"), { error: "boom (exit 1)" }],
    ["gws", result(0, '{"auth_method":"none","storage":"none"}\n'), { loggedIn: false }],
    ["gws", result(0, '{"auth_method":"oauth2","storage":"encrypted","token_valid":true,"user":"admin@example.org"}\n'), { loggedIn: true }],
    ["gws", result(0, '{"auth_method":"oauth2","token_valid":false,"token_error":"invalid_grant: Token has been expired or revoked."}\n'), { error: "invalid_grant: Token has been expired or revoked." }],
    ["gws", result(0, '{"auth_method":"oauth2","storage":"encrypted"}\n'), { error: '{"auth_method":"oauth2","storage":"encrypted"} (exit 0)' }],
    ["gws", result(0, '{"auth_method":"none","client_config_error":"Invalid client_secret.json format: missing field `project_id`"}\n'), { error: "Invalid client_secret.json format: missing field `project_id`" }],
    ["gws", result(5, "", "internal\n"), { error: "internal (exit 5)" }],
    ["twg", result(0, '{"ok": true}\n'), { loggedIn: true }],
    ["twg", result(77, '{"ok": false, "error": {"code": "AUTH_REQUIRED", "statusCode": 401, "message": "Not authenticated"}}\n'), { loggedIn: false }],
    ["twg", result(77, '{"ok": false, "error": {"code": "TOKEN_EXPIRED", "statusCode": 401}}\n'), { error: '{"ok": false, "error": {"code": "TOKEN_EXPIRED", "statusCode": 401}} (exit 77)' }],
    ["twg", result(1, "", "twg: network unreachable\n"), { error: "twg: network unreachable (exit 1)" }],
  ] as const)("reads the %s status %j", (cli, output, state) => {
    expect(parseCliStatus(cli, output)).toEqual(state)
  })
})

describe("parseHostKey", () => {
  it("accepts one ed25519 public key line, with or without comment", () => {
    expect(parseHostKey("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOmk+/x= root@alpha\n")).toBe("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOmk+/x= root@alpha")
    expect(parseHostKey("ssh-ed25519 AAAAC3Nza")).toBe("ssh-ed25519 AAAAC3Nza")
  })

  it.each(["", "ssh-rsa AAAA root@x", "ssh-ed25519 AAAA\nssh-ed25519 BBBB", "ssh-ed25519 AAAA root\rx", "ssh-ed25519 AA;AA", " ssh-ed25519 AAAA", "ssh-ed25519  AAAA"])("rejects %j", (output) => {
    expect(parseHostKey(output)).toBeUndefined()
  })
})

describe("parseRefreshStatus", () => {
  it("refuses a status with an unreadable line", () => {
    expect(parseRefreshStatus("2026-09-18T18:00:04+02:00 run started\ngarbage\n")).toBeNull()
    expect(parseRefreshStatus("yesterday run started\n")).toBeNull()
  })

  it("parses entries and flags failures, reboots and actions needed", () => {
    const entries = parseRefreshStatus(
      [
        "2026-09-18T18:00:04+02:00 run                  started",
        "2026-09-18T18:00:26+02:00 seed                 ok",
        "2026-09-18T18:00:30+02:00 alpha                FAILED: update failed",
        "2026-09-18T18:00:31+02:00 host                 REBOOT NEEDED: running 6.12.1, installed 6.12.2",
        "2026-09-18T18:00:32+02:00 beta                 ok, ACTION NEEDED: Remote Control failed, re-enable it from the admin UI",
        "",
      ].join("\n")
    )
    expect(entries).toEqual([
      { time: "2026-09-18T18:00:04+02:00", scope: "run", message: "started", alert: false },
      { time: "2026-09-18T18:00:26+02:00", scope: "seed", message: "ok", alert: false },
      { time: "2026-09-18T18:00:30+02:00", scope: "alpha", message: "FAILED: update failed", alert: true },
      { time: "2026-09-18T18:00:31+02:00", scope: "host", message: "REBOOT NEEDED: running 6.12.1, installed 6.12.2", alert: true },
      { time: "2026-09-18T18:00:32+02:00", scope: "beta", message: "ok, ACTION NEEDED: Remote Control failed, re-enable it from the admin UI", alert: true },
    ])
  })
})

describe("parseTailscaleStatus", () => {
  it("reads the backend state and the MagicDNS name of the node without its final dot", () => {
    expect(parseTailscaleStatus('{"BackendState":"Running","Self":{"DNSName":"proj-alpha-1.tail0.ts.net.","HostName":"alpha"}}')).toEqual({ backendState: "Running", dnsName: "proj-alpha-1.tail0.ts.net" })
  })

  it("reports no name for a node that is not logged in", () => {
    expect(parseTailscaleStatus('{"BackendState":"NeedsLogin","Self":{"DNSName":""}}')).toEqual({ backendState: "NeedsLogin", dnsName: null })
  })

  it("refuses output it cannot read", () => {
    expect(() => parseTailscaleStatus("not json")).toThrow()
    expect(() => parseTailscaleStatus('{"BackendState":"Running"}')).toThrow()
  })
})

describe("happier parsing", () => {
  it("extracts the complete terminal link only", () => {
    const output = "\u001b[1m█▀▀▀▀▀█\u001b[0m\nhappier://terminal?key=abc%2B123&expiresAt=9\nhttps://relay/terminal/connect#key=abc\n"
    expect(happierLink(output)).toBe("happier://terminal?key=abc%2B123&expiresAt=9")
    expect(happierLink("happier://terminal?key=ab")).toBeUndefined()
    expect(happierLink("https://relay/terminal/connect#key=abc\n")).toBeUndefined()
  })

  it("reads the decoded server of a terminal link", () => {
    expect(happierLinkServer("happier://terminal?key=k&server=https%3A%2F%2Fs-2a3b4c5d.example.ts.net&pairingSecret=s")).toBe("https://s-2a3b4c5d.example.ts.net")
    expect(happierLinkServer("happier://terminal?key=k&expiresAt=1")).toBeNull()
  })

  it("lists the key and pairing secret of a terminal link as the web link repeats them", () => {
    expect(happierLinkSecrets("happier://terminal?key=Qm9vdA_12-3&server=https%3A%2F%2Frelay&pairingSecret=c2VjcmV0&createdAt=1&expiresAt=9")).toEqual(["Qm9vdA_12-3", "c2VjcmV0"])
    expect(happierLinkSecrets("happier://terminal?expiresAt=9&key=")).toEqual([])
  })

  it("drops the terminal QR code and keeps every other line", () => {
    expect(withoutQrCode(`${"=".repeat(8)}\n          █▀▀▀▀▀█ ▄▀▄ █▀▀▀▀▀█\n          █ ███ █  ▀▄ █ ███ █\n\nhappier://terminal?key=k\n          ▀▀▀▀▀▀▀ ▀▄▀`)).toBe(`${"=".repeat(8)}\n\nhappier://terminal?key=k\n`)
  })

  it("reads the active relay, credentials and the relay of the service daemon", () => {
    expect(parseHappierStatus(happierStatusJson())).toEqual({ relay: RELAY, authenticated: false, daemonRelay: null })
    expect(parseHappierStatus(happierStatusJson(PAIRED))).toEqual({ relay: RELAY, authenticated: true, daemonRelay: RELAY })
    expect(parseHappierStatus(happierStatusJson({ ...PAIRED, expired: true })).authenticated).toBe(false)
  })

  it("binds the daemon to a relay only when the service started it and every startup entry agrees", () => {
    expect(parseHappierStatus(happierStatusJson({ ...PAIRED, serviceManaged: false })).daemonRelay).toBeNull()
    expect(parseHappierStatus(happierStatusJson({ ...PAIRED, running: false })).daemonRelay).toBeNull()
    expect(parseHappierStatus(happierStatusJson({ ...PAIRED, startupRelays: [RELAY, "https://other.example"] })).daemonRelay).toBeNull()
    expect(parseHappierStatus(happierStatusJson({ ...PAIRED, startupRelays: ["https://other.example"] })).daemonRelay).toBe("https://other.example")
  })

  it("refuses a configuration that resolves to another server than its active profile", () => {
    expect(() => parseHappierStatus(happierStatusJson({ resolved: "https://api.happier.dev" }))).toThrow("while its active profile is")
  })

  it("refuses output it cannot read", () => {
    expect(() => parseHappierStatus("garbage")).toThrow()
    expect(() => parseHappierStatus('{"ok":true,"report":{}}')).toThrow()
  })

  it("reads the daemon unit state", () => {
    expect(parseHappierService("enabled\nactive\n")).toEqual({ installed: true, active: true })
    expect(parseHappierService("not-found\ninactive\n")).toEqual({ installed: false, active: false })
    expect(() => parseHappierService("Failed to connect to bus\n")).toThrow("unexpected")
  })
})

describe("Remote Control parsing", () => {
  it("reads the login method of claude auth status", () => {
    expect(parseClaudeAuthMethod('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}')).toBe("claude.ai")
    expect(parseClaudeAuthMethod('{"loggedIn":false,"authMethod":"none"}')).toBe("none")
    expect(() => parseClaudeAuthMethod("Not logged in")).toThrow()
  })

  const unit = (load: string, active: string, sub: string, restarts: number, ready: "ready" | "waiting", log = "") => `NRestarts=${restarts}\nLoadState=${load}\nActiveState=${active}\nSubState=${sub}\nExecMainStartTimestamp=@1790000000\n---\n${ready}\n---\n${log}`

  it.each([
    [unit("not-found", "inactive", "dead", 0, "waiting"), { state: "off", installed: false }],
    [unit("loaded", "active", "running", 0, "ready"), { state: "active", installed: true }],
    [unit("loaded", "active", "running", 0, "waiting", "Enable Remote Control? (y/n)"), { state: "registering", installed: true, log: "Enable Remote Control? (y/n)" }],
    [unit("loaded", "activating", "auto-restart", 3, "waiting", "You must be logged in\n"), { state: "failing", installed: true, restarts: 3, log: "You must be logged in" }],
    [unit("loaded", "failed", "failed", 5, "waiting", "boom"), { state: "failing", restarts: 5 }],
    [unit("loaded", "inactive", "dead", 0, "waiting"), { state: "off", installed: true }],
    [unit("loaded", "activating", "start", 0, "waiting"), { state: "starting" }],
    [unit("loaded", "deactivating", "stop-sigterm", 0, "ready"), { state: "stopping", installed: true }],
    [unit("bad-setting", "inactive", "dead", 0, "waiting"), { state: "broken", installed: true }],
    [unit("masked", "inactive", "dead", 0, "waiting"), { state: "broken", installed: true }],
  ])("reads the unit state %j", (output, state) => {
    expect(parseRemoteControlState(output)).toMatchObject(state)
  })

  it("refuses a state it does not know", () => {
    expect(() => parseRemoteControlState(unit("loaded", "maintenance", "x", 0, "waiting"))).toThrow("unexpected remote control state")
    expect(() => parseRemoteControlState("LoadState=loaded\n")).toThrow("unexpected remote control state")
  })
})

describe("parseBrowserState", () => {
  const units = (...states: [string, string][]) => states.map(([file, active], index) => (index % 2 ? `UnitFileState=${file}\nActiveState=${active}\n` : `ActiveState=${active}\nUnitFileState=${file}\n`)).join("\n")
  const on: [string, string] = ["enabled", "active"]
  const off: [string, string] = ["disabled", "inactive"]

  it.each([
    [[on, on, on], "on"],
    [[on, ["enabled", "activating"], on], "starting"],
    [[["enabled", "failed"], ["enabled", "inactive"], on], "failing"],
    [[on, on, ["enabled", "failed"]], "failing"],
    [[off, off, off], "off"],
    [[on, on, off], "mismatch"],
    [[on, off, off], "mismatch"],
    [[["disabled", "active"], off, off], "stopping"],
    [[off, off, ["disabled", "active"]], "stopping"],
    [[["disabled", "failed"], off, off], "off"],
  ] as [[string, string][], string][])("reads %j as %s", (states, state) => {
    expect(parseBrowserState(units(...states))).toBe(state)
  })

  it("reads the VNC display, Chrome and the VNC bridge, every unit counted", () => {
    expect(BROWSER_UNITS).toEqual(["agent-vnc.service", "agent-chrome.service", "agent-vnc-bridge.service"])
    expect(browserState.argv.at(-1)).toContain("show -p UnitFileState -p ActiveState agent-vnc.service agent-chrome.service agent-vnc-bridge.service")
  })

  it("refuses masked, missing or partial units", () => {
    expect(() => parseBrowserState(units(["masked", "inactive"], on, on))).toThrow("unexpected agent browser state")
    expect(() => parseBrowserState(units(["", "inactive"], ["", "inactive"], ["", "inactive"]))).toThrow("unexpected agent browser state")
    expect(() => parseBrowserState(units(on, on))).toThrow("unexpected agent browser state")
    expect(() => parseBrowserState("UnitFileState=enabled\nActiveState=active\n")).toThrow("unexpected agent browser state")
  })
})

describe("parseToolVersions", () => {
  const versions = { generated: "2026-10-03T19:00:00Z", tools: [{ name: "Node.js", version: "24.11.0" }, { name: "Claude Code", version: "2.1.290" }] }

  it("reads the generation date and every tool", () => {
    expect(parseToolVersions(JSON.stringify(versions))).toEqual(versions)
  })

  it.each([
    ["no generation date", { tools: versions.tools }],
    ["a local date", { ...versions, generated: "2026-10-03 21:00" }],
    ["a tool without version", { ...versions, tools: [{ name: "Node.js", version: "" }] }],
    ["no tool list", { generated: versions.generated }],
  ])("refuses %s", (_, value) => {
    expect(() => parseToolVersions(JSON.stringify(value))).toThrow()
  })
})

describe("parseAgentActivity", () => {
  const CODES = { idle: 0, busy: 10, broken: 11 }
  const report = (busy: boolean | null, error: string | null, claude: object[] = [], codex: object[] = []) => JSON.stringify({ busy, error, agents: { claude: { busy: claude.length > 0, sessions: claude }, codex: { busy: codex.length > 0, sessions: codex } } })
  const session = (state: string) => ({ session: "s", pid: 1, state, reason: "r" })

  it("reads idle, busy with the agents and the first activity, and broken with its cause, with the codes of the container", () => {
    expect(parseAgentActivity(CODES, 0, report(false, null))).toEqual({ state: "idle" })
    expect(parseAgentActivity(CODES, 10, report(true, null, [], [session("terminals")]))).toEqual({ state: "busy", agents: "codex", activity: "terminals" })
    expect(parseAgentActivity(CODES, 10, report(true, null, [session("active")], [session("background")]))).toEqual({ state: "busy", agents: "claude, codex", activity: "active" })
    expect(parseAgentActivity(CODES, 11, report(null, "invalid marker x"))).toEqual({ state: "broken", error: "invalid marker x" })
  })

  it("counts any other exit code as broken tracking", () => {
    expect(parseAgentActivity(CODES, 64, "")).toEqual({ state: "broken", error: "worker agent-status exited with 64: " })
    expect(parseAgentActivity(CODES, 1, "Traceback")).toEqual({ state: "broken", error: "worker agent-status exited with 1: Traceback" })
  })

  it.each([
    ["an exit code contradicting the report", 10, report(false, null)],
    ["a busy report without a session", 10, report(true, null)],
    ["output that is not the report", 0, "busy"],
  ])("refuses %s", (_, exitCode, stdout) => {
    expect(() => parseAgentActivity(CODES, exitCode, stdout)).toThrow()
  })

  it("reads the report echoed by a refusal, Python or JSON spacing alike", () => {
    expect(agentRefusal(`noise\nworker: an agent is working: ${report(true, null, [session("background")])}\n`)).toEqual({ state: "busy", agents: "claude", activity: "background" })
    expect(agentRefusal('worker: agent tracking broken: {"busy": null, "error": "journal unreadable", "agents": {"claude": {"busy": false, "sessions": []}, "codex": {"busy": false, "sessions": []}}}')).toEqual({ state: "broken", error: "journal unreadable" })
    expect(() => agentRefusal("refused without a report")).toThrow("no worker agent-status report")
  })
})

describe("parseWorkerExitCodes", () => {
  it("reads the exit codes the worker command of the container announces", () => {
    const codes = { failure: 1, usage: 64, tracking_broken: 74, lock_busy: 75, agent_busy: 76, agent_status: { busy: 10, idle: 0, broken: 11 } }
    expect(parseWorkerExitCodes(JSON.stringify(codes))).toEqual(codes)
    expect(() => parseWorkerExitCodes(JSON.stringify({ ...codes, lock_busy: "75" }))).toThrow()
    expect(() => parseWorkerExitCodes("usage: worker …")).toThrow()
  })
})
