import { env } from "@/lib/env"
import { incusCredentials } from "@/lib/incus"
import { adminServices, tailnetDomain } from "@/lib/site"
import { startGeneration } from "@/lib/worker/order"

try {
  incusCredentials(env())
  await startGeneration(env().HISTORY_DIR)
  const tailnet = await tailnetDomain()
  if ("error" in tailnet) throw new Error(tailnet.error)
  const names = await adminServices()
  if ("error" in names) throw new Error(names.error)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
