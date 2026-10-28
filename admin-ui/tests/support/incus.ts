import { connectIncus } from "@/lib/incus"
import type { IncusClient } from "@/lib/incus/client"
import { localNonSecretEnv } from "./local-env"

export function testIncus(): IncusClient {
  return connectIncus(localNonSecretEnv())
}
