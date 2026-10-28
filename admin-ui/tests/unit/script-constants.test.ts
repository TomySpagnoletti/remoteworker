import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { extractBackupMessages, extractRelayPattern, extractReservedProjects, extractSiteConstants, extractWorkerConstants, VNC_SERVE_PORT_NAME } from "@/lib/worker/script-constants"
import { BACKUP_MESSAGES } from "@/lib/backups"
import { parseProjectPrefix, parseRelay, PROJECTS_FILE, RELAY_FILE, SERVICE_KEYS, SERVICES_FILE } from "@/lib/site"
import { AGENT_PROFILE, BROWSER_UNITS, DEV_HOME, VNC_DISPLAY_PORT, VNC_PASSWORD_PATH, VNC_SERVE_PORT, VNC_WS_PATH } from "@/lib/worker/commands"

const script = (lines: string[]) => ["#!/bin/bash", ...lines, "main"].join("\n")
const VALID = [
  "DEV_HOME=/home/dev",
  "HAPPIER_UNIT=happier-daemon.default.service",
  "VNC_PASSWORD=$DEV_HOME/.config/tigervnc/password",
  "CHROME_PROFILE=$DEV_HOME/.config/agent-chrome",
  `${VNC_SERVE_PORT_NAME}=6080`,
  "VNC_DISPLAY_PORT=5901",
  "VNC_WS_PATH=/vnc-ws",
  "BROWSER_UNITS=(agent-vnc.service agent-chrome.service agent-vnc-bridge.service)",
]
const replacing = (prefix: string, line: string) => VALID.map((entry) => (entry.startsWith(prefix) ? line : entry))

describe("constants read from scripts/worker at build", () => {
  it("reads every shared value, each assigned once as a literal, paths under DEV_HOME expanded", () => {
    expect(extractWorkerConstants(script(VALID))).toEqual({
      vncServePort: 6080,
      vncDisplayPort: 5901,
      vncWsPath: "/vnc-ws",
      browserUnits: ["agent-vnc.service", "agent-chrome.service", "agent-vnc-bridge.service"],
      devHome: "/home/dev",
      vncPasswordPath: "/home/dev/.config/tigervnc/password",
      agentProfile: "/home/dev/.config/agent-chrome",
      happierUnit: "happier-daemon.default.service",
    })
  })

  it.each([
    ["a missing value", VALID.slice(1)],
    ["a value assigned twice", [...VALID, "VNC_WS_PATH=/other"]],
    ["a quoted value", replacing("VNC_WS_PATH=", 'VNC_WS_PATH="/vnc-ws"')],
    ["an expansion other than $DEV_HOME", replacing(`${VNC_SERVE_PORT_NAME}=`, `${VNC_SERVE_PORT_NAME}=$PORT`)],
    ["a path outside $DEV_HOME", replacing("VNC_PASSWORD=", "VNC_PASSWORD=/etc/vnc/password")],
    ["a port that is not a number", replacing("VNC_DISPLAY_PORT=", "VNC_DISPLAY_PORT=0x170d")],
    ["a port beyond 65535", replacing("VNC_DISPLAY_PORT=", "VNC_DISPLAY_PORT=65536")],
  ])("refuses %s", (_case, lines) => {
    expect(() => extractWorkerConstants(script(lines))).toThrow("scripts/worker")
  })

  it("accepts the last TCP port", () => {
    expect(extractWorkerConstants(script(replacing("VNC_DISPLAY_PORT=", "VNC_DISPLAY_PORT=65535"))).vncDisplayPort).toBe(65535)
  })

  it("reads the reserved project names of signoz-purge, refusing a second assignment", () => {
    expect(extractReservedProjects("RESERVED_PROJECTS=(admin template)\n")).toEqual(["admin", "template"])
    expect(() => extractReservedProjects("RESERVED_PROJECTS=(admin template)\nRESERVED_PROJECTS=(admin)\n")).toThrow("scripts/signoz-purge")
    expect(() => extractReservedProjects("RESERVED=(admin)\n")).toThrow("scripts/signoz-purge")
  })

  it("gives the interface the values of the shipped scripts/worker", () => {
    expect(VNC_WS_PATH).toMatch(/^\/[a-z0-9-]+$/)
    for (const value of [VNC_SERVE_PORT, VNC_DISPLAY_PORT]) expect(Number.isInteger(value) && value > 0 && value <= 65535).toBe(true)
    expect(VNC_DISPLAY_PORT).not.toBe(VNC_SERVE_PORT)
    expect(BROWSER_UNITS).toContain("agent-vnc-bridge.service")
    for (const path of [VNC_PASSWORD_PATH, AGENT_PROFILE]) expect(path.startsWith(`${DEV_HOME}/`)).toBe(true)
  })
})

describe("admin service names read from scripts/worker-secret at build", () => {
  const SITE = ["ADMIN_SITE=/etc/worker/site", "SERVICES_FILE=services.env", "RELAY_KEY=SERVICE_HAPPIER", "PROJECTS_FILE=projects.env", "PROJECT_PREFIX_KEY=PROJECT_HOSTNAME_PREFIX", "PROJECT_PREFIX_PATTERN=^[a-z][a-z0-9-]{0,30}-$", "SERVICE_NAME=^[a-z][a-z0-9-]{0,62}$", "SERVICES=(SERVICE_ADMIN=http://127.0.0.1:3100 SERVICE_SIGNOZ=http://127.0.0.1:8080 SERVICE_LANGFUSE=http://127.0.0.1:3000 SERVICE_HAPPIER=http://127.0.0.1:3005)", "URL_FILES=(langfuse-urls.env=langfuse-langfuse-web-1:SERVICE_LANGFUSE:NEXTAUTH_URL happier-urls.env=happier-relay-1:SERVICE_HAPPIER:HAPPIER_PUBLIC_SERVER_URL,HAPPIER_WEBAPP_URL)"]
  const replaced = (prefix: string, line: string) => SITE.map((entry) => (entry.startsWith(prefix) ? line : entry))

  it("reads the file of admin, the label rule and the keys of the four services", () => {
    expect(extractSiteConstants(script(SITE))).toEqual({ servicesFile: "/etc/worker/site/services.env", serviceName: "^[a-z][a-z0-9-]{0,62}$", serviceKeys: ["SERVICE_ADMIN", "SERVICE_SIGNOZ", "SERVICE_LANGFUSE", "SERVICE_HAPPIER"], relayFile: "/etc/worker/site/happier-urls.env", relayVariable: "HAPPIER_PUBLIC_SERVER_URL", projectsFile: "/etc/worker/site/projects.env", projectPrefixKey: "PROJECT_HOSTNAME_PREFIX", projectPrefixPattern: "^[a-z][a-z0-9-]{0,30}-$" })
  })

  it("reads a rule written in single quotes as bash does, and refuses unbalanced quotes", () => {
    expect(extractSiteConstants(script(replaced("PROJECT_PREFIX_PATTERN=", "PROJECT_PREFIX_PATTERN='^[a-su-z](-?[a-z0-9]){0,30}-$'"))).projectPrefixPattern).toBe("^[a-su-z](-?[a-z0-9]){0,30}-$")
    expect(() => extractSiteConstants(script(replaced("PROJECT_PREFIX_PATTERN=", "PROJECT_PREFIX_PATTERN='^[a-z]-$")))).toThrow("PROJECT_PREFIX_PATTERN must be assigned exactly once")
  })

  it.each([
    ["a service the interface does not know", replaced("SERVICES=", "SERVICES=(SERVICE_ADMIN=a SERVICE_SIGNOZ=b SERVICE_LANGFUSE=c SERVICE_HAPPIER=d SERVICE_GRAFANA=e)")],
    ["a missing service", replaced("SERVICES=", "SERVICES=(SERVICE_ADMIN=a SERVICE_SIGNOZ=b SERVICE_LANGFUSE=c)")],
    ["services in another order", replaced("SERVICES=", "SERVICES=(SERVICE_SIGNOZ=b SERVICE_ADMIN=a SERVICE_LANGFUSE=c SERVICE_HAPPIER=d)")],
    ["a label rule that is not a regular expression", replaced("SERVICE_NAME=", "SERVICE_NAME=^[a-z$")],
    ["a missing file name", SITE.filter((line) => !line.startsWith("SERVICES_FILE="))],
    ["a second assignment", [...SITE, "ADMIN_SITE=/etc/other"]],
    ["a relay key that is not a service", replaced("RELAY_KEY=", "RELAY_KEY=SERVICE_GRAFANA")],
    ["a missing project prefix rule", SITE.filter((line) => !line.startsWith("PROJECT_PREFIX_PATTERN="))],
    ["a project prefix rule that is not a regular expression", replaced("PROJECT_PREFIX_PATTERN=", "PROJECT_PREFIX_PATTERN=^[a-z$")],
    ["a missing relay key", SITE.filter((line) => !line.startsWith("RELAY_KEY="))],
    ["no file for the Happier relay", replaced("URL_FILES=", "URL_FILES=(langfuse-urls.env=langfuse-langfuse-web-1:SERVICE_LANGFUSE:NEXTAUTH_URL)")],
  ])("refuses %s", (_case, lines) => {
    expect(() => extractSiteConstants(script(lines))).toThrow("scripts/worker-secret")
  })

  it("gives the interface the values of the shipped scripts/worker-secret", () => {
    expect(SERVICES_FILE).toMatch(/^\/[a-z0-9_/.-]+\.env$/)
    expect(Object.keys(SERVICE_KEYS)).toEqual(["admin", "signoz", "langfuse", "happier"])
  })
})

describe("Happier relay of admin", () => {
  it("reads the relay pattern of scripts/worker, refusing a missing or broken one", () => {
    expect(extractRelayPattern("RELAY_URL_PATTERN=^https://[a-z0-9-]+[.][a-z0-9.-]*[a-z0-9]$\n")).toBe("^https://[a-z0-9-]+[.][a-z0-9.-]*[a-z0-9]$")
    expect(() => extractRelayPattern("RELAY=^https://x$\n")).toThrow("scripts/worker")
    expect(() => extractRelayPattern("RELAY_URL_PATTERN=^https://[a-z$\n")).toThrow("scripts/worker")
  })

  it("reads the relay URL the relay itself is configured with, and refuses anything else", () => {
    expect(RELAY_FILE).toBe("/etc/worker/site/happier-urls.env")
    expect(parseRelay("HAPPIER_PUBLIC_SERVER_URL=https://s-2a3b4c5d.example.ts.net\nHAPPIER_WEBAPP_URL=https://s-2a3b4c5d.example.ts.net\n")).toBe("https://s-2a3b4c5d.example.ts.net")
    for (const [text, message] of [
      ["HAPPIER_WEBAPP_URL=https://s-2a3b4c5d.example.ts.net\n", "missing HAPPIER_PUBLIC_SERVER_URL"],
      ["HAPPIER_PUBLIC_SERVER_URL=http://s-2a3b4c5d.example.ts.net\n", "is not the https URL of a relay"],
      ["HAPPIER_PUBLIC_SERVER_URL=https://s-2a3b4c5d.example.ts.net/\n", "is not the https URL of a relay"],
      ["HAPPIER_PUBLIC_SERVER_URL=https://a\nHAPPIER_PUBLIC_SERVER_URL=https://b.c\n", "set twice"],
    ]) expect(() => parseRelay(text)).toThrow(message)
  })
})

describe("prefix of the project Tailscale names", () => {
  it("reads the single prefix key the host delivers, as long as it matches the rule of scripts/worker-secret", () => {
    expect(PROJECTS_FILE).toBe("/etc/worker/site/projects.env")
    expect(parseProjectPrefix("PROJECT_HOSTNAME_PREFIX=proj-\n")).toBe("proj-")
    for (const [text, message] of [
      ["", "missing PROJECT_HOSTNAME_PREFIX"],
      ["PROJECT_HOSTNAME_PREFIX=proj\n", "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=Proj-\n", "does not match"],
      [`PROJECT_HOSTNAME_PREFIX=${"a".repeat(32)}-\n`, "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=proj-\nOTHER=x\n", "unknown keys OTHER"],
      ["PROJECT_HOSTNAME_PREFIX=t-\n", "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=team-\n", "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=xn--\n", "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=ab--\n", "does not match"],
      ["PROJECT_HOSTNAME_PREFIX=a--b-\n", "does not match"],
    ]) expect(() => parseProjectPrefix(text)).toThrow(message)
    expect(parseProjectPrefix("PROJECT_HOSTNAME_PREFIX=my-team-\n")).toBe("my-team-")
  })
})

describe("backup message codes read from scripts/worker-backup-helper at build", () => {
  const helper = (messages: string[], numbers = 'NUMBERS = {"exit", "used_bytes"}') => ["#!/usr/bin/env python3", "MESSAGES = {", ...messages.map((line) => `    ${line},`), "}", "", numbers, "", "def message(code):", "    pass"].join("\n")
  const VALID_MESSAGES = ['"restic_backup_failed": "restic backup exited {exit}"', '"forget_failed": "restic forget --prune failed"', '"unit_failed": "worker-backup@{mode}.service failed, see journalctl -u worker-backup@{mode}"']

  it("reads each code with its distinct argument names, and the arguments that are numbers", () => {
    expect(extractBackupMessages(helper(VALID_MESSAGES))).toEqual({ messages: { restic_backup_failed: ["exit"], forget_failed: [], unit_failed: ["mode"] }, numbers: ["exit", "used_bytes"] })
  })

  it("refuses a table it cannot read entry by entry, a second table, or no list of numbers", () => {
    expect(() => extractBackupMessages(helper(['"restic_backup_failed": "restic backup exited {exit}", "forget_failed": "x"']))).toThrow("MESSAGES must be assigned exactly once")
    expect(() => extractBackupMessages(`${helper(VALID_MESSAGES)}\nMESSAGES = {\n    "forget_failed": "x",\n}`)).toThrow("found 2")
    expect(() => extractBackupMessages(helper(VALID_MESSAGES, "NUMBERS = set()"))).toThrow("NUMBERS must be assigned exactly once")
    expect(() => extractBackupMessages(helper(['"restic_backup_failed": "restic backup exited {exit:d}"']))).toThrow("restic_backup_failed must use plain {name} arguments only, found {exit:d}")
    expect(() => extractBackupMessages(helper(['"forget_failed": "restic forget {{prune}} failed"']))).toThrow("forget_failed must use plain {name} arguments only, found a doubled brace")
  })

  it("reads the helper of this repository, the build source of the page", () => {
    const { messages, numbers } = extractBackupMessages(readFileSync(join(import.meta.dirname, "../../worker-scripts/worker-backup-helper"), "utf8"))
    expect(messages).toEqual(BACKUP_MESSAGES)
    expect(messages.storagebox_low).toEqual(["used_bytes", "size_bytes", "free_percent", "min_percent"])
    expect(numbers).toContain("files")
  })
})
