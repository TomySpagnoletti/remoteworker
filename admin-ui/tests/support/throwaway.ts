import { randomBytes, randomUUID } from "node:crypto"
import type { IncusClient, IncusInstance } from "@/lib/incus/client"
import { purgeTelemetry } from "@/lib/telemetry"
import { REPO_CONFIG_KEY, TAILSCALE_HOSTNAME_KEY } from "@/lib/worker/commands"

const TEST_RUN = randomUUID()

export const THROWAWAY_CONFIG = { "user.worker-refresh": "skip", "user.admin-ui-test-run": TEST_RUN, "limits.memory": "2GiB" }

export function throwawayProject(name: string, repo: string): Record<string, string> {
  return { ...THROWAWAY_CONFIG, [REPO_CONFIG_KEY]: repo, [TAILSCALE_HOSTNAME_KEY]: name }
}

export function throwawayName(): string {
  return `uitest-${randomBytes(4).toString("hex")}`
}

function isOurs(instance: IncusInstance): boolean {
  return instance.config["user.worker-refresh"] === "skip" && instance.config["user.admin-ui-test-run"] === TEST_RUN
}

export async function assertThrowaway(client: IncusClient, name: string): Promise<string> {
  const instance = await client.getInstance(name)
  if (!instance || !isOurs(instance)) throw new Error(`refusing to touch ${name}: it does not carry this test run's markers`)
  return name
}

async function remove(client: IncusClient, instance: IncusInstance): Promise<void> {
  if (instance.status !== "Stopped") await client.changeState(instance.name, "stop", true)
  await client.deleteInstance(instance.name)
  await purgeTelemetry(instance.name)
}

export async function removeThrowaways(client: IncusClient): Promise<void> {
  for (const instance of (await client.listInstances()).filter(isOurs)) await remove(client, instance)
}

export async function removeCreatedProjects(client: IncusClient, created: Record<string, string>): Promise<void> {
  for (const [name, repo] of Object.entries(created)) {
    const instance = await client.getInstance(name)
    if (instance?.config[REPO_CONFIG_KEY] === repo) await remove(client, instance)
  }
}
