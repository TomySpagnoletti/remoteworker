import { readFileSync } from "node:fs"

const VERSION = /^(\d+)\.(\d+)\.(\d+)\n?$/

export function readProductVersion(path: string): string {
  const content = readFileSync(path, "utf8")
  if (!VERSION.test(content)) throw new Error(`${path} does not hold a version x.y.z: ${JSON.stringify(content.slice(0, 40))}`)
  return content.trimEnd()
}
