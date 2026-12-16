import "server-only"
import { env } from "@/lib/env"
import type { IncusClient, IncusInstance } from "@/lib/incus/client"
import { connectIncus } from "@/lib/incus"
import type { HttpChannel } from "@/lib/bounded-request"
import { checkGithubToken, GITHUB_API, githubChannel, type TokenReport } from "@/lib/github"
import { GITHUB_WEB } from "@/lib/github-links"
import { createWorkerAuthKey, deleteAuthKey, deleteWorkerDevice, TAILSCALE_API, tailnetHostnames, tailscaleChannel, type TailscaleApi } from "@/lib/tailscale"
import type { AuthKeys } from "@/lib/worker/pipelines"
import { otlpChannel, sendDeletionEvent, type DeletionEvent } from "@/lib/telemetry"
import { built } from "@/lib/built"
import { TAILSCALE_HOSTNAME_KEY } from "@/lib/worker/commands"

const store = globalThis as typeof globalThis & { incusClient?: IncusClient; otlp?: HttpChannel; tailscale?: HttpChannel; github?: HttpChannel }

export function incus(): IncusClient {
  store.incusClient ??= connectIncus(env())
  return store.incusClient
}

export function recordDeletion(event: DeletionEvent): Promise<void> {
  store.otlp ??= otlpChannel()
  return sendDeletionEvent(env().OTLP_LOGS_URL, store.otlp, event)
}

function tailscaleApi(): TailscaleApi {
  store.tailscale ??= tailscaleChannel()
  return { baseUrl: TAILSCALE_API, clientId: env().TS_OAUTH_CLIENT_ID, clientSecret: env().TS_OAUTH_CLIENT_SECRET, channel: store.tailscale }
}

export function deleteTailscaleNode(nodeId: string): Promise<void> {
  return deleteWorkerDevice(tailscaleApi(), nodeId)
}

export const workerAuthKeys: AuthKeys = { create: () => createWorkerAuthKey(tailscaleApi()), remove: (id) => deleteAuthKey(tailscaleApi(), id) }

export async function takenHostnames(instances: IncusInstance[], domain: string): Promise<{ hostnames: string[] } | { error: string }> {
  try {
    const tailnet = await tailnetHostnames(tailscaleApi(), domain)
    return { hostnames: [...new Set([...instances.flatMap((instance) => instance.config[TAILSCALE_HOSTNAME_KEY] ?? []), ...tailnet])] }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function checkToken(repo: string, token: string): Promise<TokenReport> {
  store.github ??= githubChannel()
  return checkGithubToken({ api: GITHUB_API, web: GITHUB_WEB, channel: store.github }, repo, token)
}

export function appVersion(): string {
  const version = process.env.APP_VERSION
  if (!version) throw new Error("APP_VERSION missing from the build")
  return version
}

export function reservedProjects(): string[] {
  return built(process.env.WORKER_RESERVED_PROJECTS, "WORKER_RESERVED_PROJECTS", "signoz-purge").split(" ")
}
