import { readFileSync } from "node:fs"
import { Agent } from "undici"
import { Admission } from "@/lib/bounded-request"
import { IncusClient } from "@/lib/incus/client"
import { INCUS_PROJECT } from "@/lib/site"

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

export function connectIncus(connection: IncusConnection): IncusClient {
  const agent = new Agent({
    connect: {
      ca: readFileSync(connection.INCUS_CA),
      cert: readFileSync(connection.INCUS_CERT),
      key: readFileSync(connection.INCUS_KEY),
      servername: connection.INCUS_SERVER_NAME,
      timeout: CONNECT_TIMEOUT_MS,
    },
    headersTimeout: REQUEST_DEADLINE_MS,
    bodyTimeout: REQUEST_DEADLINE_MS,
    connections: CONNECTIONS,
  })
  return new IncusClient(connection.INCUS_URL.replace(/\/$/, ""), INCUS_PROJECT, { dispatcher: agent, admission: new Admission(CONNECTIONS) }, REQUEST_DEADLINE_MS)
}
