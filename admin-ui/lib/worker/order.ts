import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Order } from "@/lib/write-order"

export const GENERATION_FILE = "generation"

// one Node process serves the renders and the server actions: the generation, raised once per process start, and the counter order every instruction read start and write end across restarts
const store = globalThis as typeof globalThis & { instructionsOrder?: { generation: number; seq: number } }

export function parseGeneration(text: string, path: string): number {
  if (!/^(0|[1-9][0-9]{0,14})\n$/.test(text)) throw new Error(`${path} does not hold a generation number: ${JSON.stringify(text.slice(0, 40))}`)
  return Number(text)
}

export async function startGeneration(directory: string): Promise<number> {
  const path = join(directory, GENERATION_FILE)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  let previous: number
  try {
    previous = parseGeneration(await readFile(path, "utf8"), path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    previous = 0
  }
  const generation = previous + 1
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, `${generation}\n`, { mode: 0o600 })
  await rename(temporary, path)
  store.instructionsOrder = { generation, seq: 0 }
  return generation
}

export function nextOrder(): Order {
  const order = store.instructionsOrder
  if (!order) throw new Error("instruction order used before startGeneration")
  order.seq += 1
  return { generation: order.generation, seq: order.seq }
}
