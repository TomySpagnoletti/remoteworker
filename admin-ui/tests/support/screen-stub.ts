import { randomBytes } from "node:crypto"
import type { Page, WebSocketRoute } from "@playwright/test"
// @ts-expect-error noVNC publishes no types for its DES module
import { DESECBCipher } from "../../node_modules/@novnc/novnc/core/crypto/des.js"
import type { IncusClient } from "@/lib/incus/client"
import { tailnetDomain } from "@/lib/site"
import { BROWSER_UNITS, tailscaleHostnameOf, VNC_PASSWORD_PATH, vncSocketUrl } from "@/lib/worker/commands"

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

export function vncPassword(): string {
  return [...randomBytes(8)].map((byte) => ALPHANUMERIC[byte % ALPHANUMERIC.length]).join("")
}

async function run(client: IncusClient, name: string, script: string, ...args: string[]) {
  const result = await client.run(name, { argv: ["sh", "-c", script, "sh", ...args] })
  if (result.exitCode !== 0) throw new Error(`stub setup failed in ${name}: ${result.stderr}`)
}

export async function stubTailscaleName(client: IncusClient, name: string): Promise<string> {
  const tailnet = await tailnetDomain()
  if ("error" in tailnet) throw new Error(tailnet.error)
  const host = `${tailscaleHostnameOf((await client.getInstance(name))!)}.${tailnet.domain}`
  const status = JSON.stringify({ BackendState: "Running", Self: { ID: "nStub", DNSName: `${host}.` } })
  await client.writeFile(name, "/usr/local/bin/tailscale", `#!/bin/sh\nprintf '%s\\n' '${status}'\n`, { uid: 0, gid: 0, mode: "0755" })
  return host
}

export async function stubMissingBrowserUnits(client: IncusClient, name: string): Promise<void> {
  await run(
    client,
    name,
    `set -e
for unit in "$@"; do
  [ -e "/home/dev/.config/systemd/user/$unit" ] || printf '[Service]\\nExecStart=/bin/sleep infinity\\n[Install]\\nWantedBy=default.target\\n' > "/home/dev/.config/systemd/user/$unit"
done
chown -R dev:dev /home/dev/.config/systemd
systemctl --machine=dev@ --user daemon-reload`,
    ...BROWSER_UNITS
  )
}

export async function stubBrowserOn(client: IncusClient, name: string, password: string): Promise<void> {
  await stubMissingBrowserUnits(client, name)
  await run(
    client,
    name,
    `set -e
dir=$(dirname "$2")
install -d -o dev -g dev -m 700 "$dir"
printf '%s' "$1" > "$2" && chown dev:dev "$2" && chmod 600 "$2"
shift 2
for unit in "$@"; do
  install -d -o dev -g dev "/home/dev/.config/systemd/user/$unit.d"
  printf '[Service]\\nExecStartPre=\\nExecStart=\\nExecStart=/bin/sleep infinity\\n' > "/home/dev/.config/systemd/user/$unit.d/zz-stub.conf"
done
chown -R dev:dev /home/dev/.config/systemd
systemctl --machine=dev@ --user daemon-reload
systemctl --machine=dev@ --user enable --now "$@"`,
    password,
    VNC_PASSWORD_PATH,
    ...BROWSER_UNITS
  )
}

export type RfbStub = { connections: number; authenticated: number; rejected: number; pointer: { x: number; y: number; mask: number }[]; keys: number[]; urls: string[]; unexpected: number[]; open(): number; closeAll(): void }

const u16 = (value: number) => Buffer.from([value >> 8, value & 255])
const u32 = (value: number) => Buffer.from([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255])

function picture(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      const inside = x > width / 4 && x < (3 * width) / 4 && y > height / 4 && y < (3 * height) / 4
      pixels.set(inside ? [240, 240, 240, 0] : [30, Math.round((90 * x) / width), 160, 0], offset)
    }
  return pixels
}

// noVNC requires send, close and the on* handlers on the direct prototype of its socket; the Playwright WebSocket mock inherits them from a parent class
export async function routeRfb(page: Page, host: string, password: string, size = { width: 64, height: 48 }): Promise<RfbStub> {
  const sockets = new Set<WebSocketRoute>()
  const stub: RfbStub = { connections: 0, authenticated: 0, rejected: 0, pointer: [], keys: [], urls: [], unexpected: [], open: () => sockets.size, closeAll: () => sockets.forEach((socket) => socket.close()) }
  const expected = (challenge: Buffer) => Buffer.from(DESECBCipher.importKey([...password].map((char) => char.charCodeAt(0))).encrypt(null, challenge))
  await page.addInitScript(() => {
    const flatten = () => {
      const own = WebSocket.prototype
      for (let parent = Object.getPrototypeOf(own); parent && parent !== EventTarget.prototype; parent = Object.getPrototypeOf(parent))
        for (const key of Object.getOwnPropertyNames(parent)) if (key !== "constructor" && !Object.hasOwn(own, key)) Object.defineProperty(own, key, Object.getOwnPropertyDescriptor(parent, key)!)
    }
    document.addEventListener("DOMContentLoaded", flatten)
  })
  await page.routeWebSocket(vncSocketUrl(host), (socket) => {
    stub.connections++
    stub.urls.push(socket.url())
    sockets.add(socket)
    socket.onClose(() => sockets.delete(socket))
    let stage: "version" | "security" | "auth" | "init" | "messages" = "version"
    let input = Buffer.alloc(0)
    let painted = false
    const challenge = randomBytes(16)
    const take = (length: number) => {
      const chunk = input.subarray(0, length)
      input = input.subarray(length)
      return chunk
    }
    socket.send(Buffer.from("RFB 003.008\n"))
    socket.onMessage((message) => {
      input = Buffer.concat([input, typeof message === "string" ? Buffer.from(message, "latin1") : message])
      for (;;) {
        if (stage === "version") {
          if (input.length < 12) return
          take(12)
          socket.send(Buffer.from([1, 2]))
          stage = "security"
        } else if (stage === "security") {
          if (input.length < 1) return
          take(1)
          socket.send(challenge)
          stage = "auth"
        } else if (stage === "auth") {
          if (input.length < 16) return
          if (!take(16).equals(expected(challenge))) {
            stub.rejected++
            const reason = Buffer.from("password check failed")
            socket.send(Buffer.concat([u32(1), u32(reason.length), reason]))
            return
          }
          stub.authenticated++
          socket.send(u32(0))
          stage = "init"
        } else if (stage === "init") {
          if (input.length < 1) return
          take(1)
          const name = Buffer.from("agent browser stub")
          socket.send(Buffer.concat([u16(size.width), u16(size.height), Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]), u32(name.length), name]))
          stage = "messages"
        } else {
          if (input.length < 1) return
          const type = input[0]
          const length = type === 0 ? 20 : type === 2 ? (input.length < 4 ? Infinity : 4 + 4 * input.readUInt16BE(2)) : type === 3 ? 10 : type === 4 ? 8 : type === 5 ? 6 : type === 6 ? (input.length < 8 ? Infinity : 8 + input.readUInt32BE(4)) : type === 150 ? 10 : NaN
          if (Number.isNaN(length)) {
            stub.unexpected.push(type)
            input = Buffer.alloc(0)
            return
          }
          if (input.length < length) return
          const message = take(length)
          if (type === 3 && !painted) {
            painted = true
            socket.send(Buffer.concat([Buffer.from([0, 0]), u16(1), u16(0), u16(0), u16(size.width), u16(size.height), u32(0), picture(size.width, size.height)]))
          }
          if (type === 4 && message[1] === 1) stub.keys.push(message.readUInt32BE(4))
          if (type === 5) stub.pointer.push({ mask: message[1], x: message.readUInt16BE(2), y: message.readUInt16BE(4) })
        }
      }
    })
  })
  return stub
}
