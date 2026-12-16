import { readFileSync } from "node:fs"
import { Agent } from "undici"
import { Admission } from "@/lib/bounded-request"
import { IncusClient } from "@/lib/incus/client"
import { INCUS_PROJECT } from "@/lib/site"
import { errorMessage } from "@/lib/settled"

const CONNECT_TIMEOUT_MS = 10_000
const REQUEST_DEADLINE_MS = 30_000
const CONNECTIONS = 32

export type IncusConnection = {
  INCUS_URL: string
  INCUS_SERVER_NAME: string
  INCUS_CA: string
  INCUS_CERT: string
  INCUS_KEY: string
}

function credential(connection: IncusConnection, key: "INCUS_CA" | "INCUS_CERT" | "INCUS_KEY"): Buffer {
  try {
    return readFileSync(connection[key])
  } catch (error) {
    throw new Error(`${key} unreadable: ${errorMessage(error)}`)
  }
}

export function incusCredentials(connection: IncusConnection): { ca: Buffer; cert: Buffer; key: Buffer } {
  return { ca: credential(connection, "INCUS_CA"), cert: credential(connection, "INCUS_CERT"), key: credential(connection, "INCUS_KEY") }
}

export function connectIncus(connection: IncusConnection): IncusClient {
  const connect = { ...incusCredentials(connection), servername: connection.INCUS_SERVER_NAME, timeout: CONNECT_TIMEOUT_MS }
  const agent = new Agent({ connect, headersTimeout: REQUEST_DEADLINE_MS, bodyTimeout: REQUEST_DEADLINE_MS, connections: CONNECTIONS })
  // exec WebSocket upgrades have their own Agent: the request pool stays exactly the CONNECTIONS the admission bounds (lib/bounded-request.ts)
  const streams = new Agent({ connect, headersTimeout: REQUEST_DEADLINE_MS })
  return new IncusClient(connection.INCUS_URL, INCUS_PROJECT, { dispatcher: agent, admission: new Admission(CONNECTIONS) }, streams, REQUEST_DEADLINE_MS)
}
