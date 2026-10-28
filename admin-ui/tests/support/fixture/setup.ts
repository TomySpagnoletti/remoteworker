import { rm } from "node:fs/promises"
import { E2E_DIR } from "../e2e"
import { startFakeApis } from "./fake-apis"
import { startFakeIncus } from "./fake-incus"
import { FAKE_INCUS_PORT } from "./paths"

export default async function setup() {
  const servers = [await startFakeIncus(FAKE_INCUS_PORT), await startFakeApis()]
  return async () => {
    for (const server of servers) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
    await rm(E2E_DIR, { recursive: true, force: true })
  }
}
