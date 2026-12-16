import { built } from "@/lib/built"
import type { SecretKey } from "@/lib/worker/script-constants"

const sources = JSON.parse(built(process.env.WORKER_SECRET_PATTERNS, "WORKER_SECRET_PATTERNS", "worker-secret")) as Record<SecretKey, string>

export const SECRET_PATTERNS = Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, new RegExp(source)])) as Record<SecretKey, RegExp>
