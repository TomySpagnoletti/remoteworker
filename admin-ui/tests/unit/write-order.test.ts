import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { GENERATION_FILE, nextOrder, startGeneration } from "@/lib/worker/order"
import { readFollowsWrite } from "@/lib/write-order"

let directory: string

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "write-order-"))
  await startGeneration(directory)
})

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("order of instruction reads and writes", () => {
  it("raises and keeps the generation at each process start, in a file of the state directory only its owner can read", async () => {
    const before = Number(readFileSync(join(directory, GENERATION_FILE), "utf8"))
    expect(await startGeneration(directory)).toBe(before + 1)
    expect(readFileSync(join(directory, GENERATION_FILE), "utf8")).toBe(`${before + 1}\n`)
    expect(statSync(join(directory, GENERATION_FILE)).mode & 0o777).toBe(0o600)
  })

  it("refuses to start on a generation file it cannot read as a number or a directory it cannot write", async () => {
    const broken = mkdtempSync(join(tmpdir(), "write-order-broken-"))
    try {
      writeFileSync(join(broken, GENERATION_FILE), "seven\n")
      await expect(startGeneration(broken)).rejects.toThrow("does not hold a generation number")
      rmSync(join(broken, GENERATION_FILE))
      chmodSync(broken, 0o500)
      await expect(startGeneration(broken)).rejects.toThrow()
    } finally {
      chmodSync(broken, 0o700)
      rmSync(broken, { recursive: true, force: true })
      await startGeneration(directory)
    }
  })

  it("stays strict within one millisecond and across a clock stepping back", () => {
    vi.useFakeTimers({ now: new Date("2026-10-09T12:00:00Z") })
    const read = nextOrder()
    const write = nextOrder()
    vi.setSystemTime(new Date("2026-10-09T11:00:00Z"))
    const later = nextOrder()
    expect(readFollowsWrite(read, write)).toBe(false)
    expect(readFollowsWrite(later, write)).toBe(true)
  })

  it("ignores a read that started before the last write, whenever it arrives", () => {
    const read = nextOrder()
    const write = nextOrder()
    expect(readFollowsWrite(read, write)).toBe(false)
    expect(readFollowsWrite(write, write)).toBe(false)
  })

  it("takes a read that started after the last write, so a file restored after a save is seen", () => {
    const write = nextOrder()
    expect(readFollowsWrite(nextOrder(), write)).toBe(true)
  })

  it("ignores a read of the previous process that arrives after a save of the restarted one, and takes the reads that follow the save", async () => {
    const read = nextOrder()
    await startGeneration(directory)
    const write = nextOrder()
    expect(readFollowsWrite(read, write)).toBe(false)
    expect(readFollowsWrite(nextOrder(), write)).toBe(true)
  })

  it("takes a read of a restarted process after a save of the previous one", async () => {
    const write = nextOrder()
    await startGeneration(directory)
    expect(readFollowsWrite(nextOrder(), write)).toBe(true)
  })

  it("takes every read before any write", () => {
    expect(readFollowsWrite(nextOrder(), null)).toBe(true)
  })
})
