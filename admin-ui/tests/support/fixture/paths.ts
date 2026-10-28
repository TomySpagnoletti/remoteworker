import { lstatSync, realpathSync } from "node:fs"
import { dirname, join, posix, sep } from "node:path"
import { E2E_DIR } from "../e2e"
import { SERVICES_FILE } from "@/lib/site"

export const SCREENSHOT_PORT = 3111
export const FAKE_INCUS_PORT = 3112
export const FAKE_APIS_PORT = 3113
export const SCREENSHOT_IDENTITY_PORT = 3114
export const FIXTURE_TAILNET = "fixture.ts.net"
export const FIXTURE_PREFIX = "proj-"
export const FIXTURE_SERVER_NAME = "fixture-incus"
export const FIXTURE_DIR = join(E2E_DIR, "fixture")
export const FIXTURE_HOST = join(FIXTURE_DIR, "host")
export const FIXTURE_TAILSCALE_DOWN = join(FIXTURE_DIR, "tailscale-down")
export const FIXTURE_INSTANCES = join(FIXTURE_DIR, "instances")
export const FIXTURE_BIN = join(FIXTURE_DIR, "bin")
export const FIXTURE_CERTS = join(FIXTURE_DIR, "certs")
export const REDIRECTED_HOST_DIRS = ["/var/lib/worker-refresh", "/var/lib/worker-backup", "/var/lib/worker-automation", dirname(SERVICES_FILE)]

export const instanceDir = (name: string) => join(FIXTURE_INSTANCES, name)
export const rootfs = (name: string) => join(instanceDir(name), "rootfs")
export const isWithin = (root: string, path: string) => path === root || path.startsWith(`${root}${sep}`)

const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined

export function inRootfs(name: string, path: string, { follow = false }: { follow?: boolean } = {}): string {
  const root = realpathSync(rootfs(name))
  const inside = posix.normalize(`/${path}`)
  const host = inside === "/" ? root : join(root, inside)
  let anchor = follow || host === root ? host : dirname(host)
  while (!present(anchor)) anchor = dirname(anchor)
  if (!isWithin(root, realpathSync(anchor))) throw new Error(`fixture Incus: ${path} leaves the root of ${name}`)
  return host
}
export const hostFile = (path: string) => join(FIXTURE_HOST, path)
