import { readFileSync } from "node:fs"
import { join } from "node:path"

export const WORKER_LOCK = /^LOCK=(\S+)$/m.exec(readFileSync(join(import.meta.dirname, "../../worker-scripts/worker"), "utf8"))![1]
