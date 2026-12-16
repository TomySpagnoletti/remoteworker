import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const [command, ...args] = process.argv.slice(2)
if (!command) throw new Error("usage: isolated-tmp <command> [args...]")
const dir = mkdtempSync(join(tmpdir(), "admin-ui-test-"))
const remove = () => rmSync(dir, { recursive: true, force: true })
const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, TMPDIR: dir, NODE_DISABLE_COMPILE_CACHE: "1" } })
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal))
child.on("error", (error) => {
  remove()
  process.stderr.write(`isolated-tmp: cannot run ${command}: ${error.message}\n`)
  process.exit(1)
})
child.on("exit", (code, signal) => {
  remove()
  process.exit(code ?? (signal ? 1 : 0))
})
