import { join } from "node:path"
import { workerBuildEnv } from "../../lib/worker/script-constants"

Object.assign(process.env, workerBuildEnv(join(import.meta.dirname, "../../worker-scripts")))
