import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { childEnv } from "@/lib/child-env"

export const ADMIN_WORKER = "/usr/local/sbin/worker"
const RELEASES_TIMEOUT_MS = 60_000

export type ReleasesResolver = () => Promise<string>

export function workerReleases(worker: string, githubToken: string): ReleasesResolver {
  return async () => {
    const { stdout } = await promisify(execFile)(worker, ["releases"], { timeout: RELEASES_TIMEOUT_MS, env: childEnv({ GITHUB_TOKEN: githubToken }) })
    const manifest = stdout.trim()
    if (manifest.includes("\n") || typeof JSON.parse(manifest) !== "object") throw new Error(`worker releases printed no single-line manifest: ${manifest.slice(0, 300)}`)
    return `${manifest}\n`
  }
}
