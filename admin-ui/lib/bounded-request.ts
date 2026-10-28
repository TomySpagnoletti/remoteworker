import type { Readable } from "node:stream"
import { request, type Dispatcher } from "undici"

type Ticket = { ready: Promise<void>; withdraw(): void; leave(): void }

export class Admission {
  private active = 0
  private readonly queue: (() => void)[] = []

  constructor(readonly limit: number) {}

  enter(): Ticket {
    let admit: () => void = () => undefined
    const ready = new Promise<void>((resolve) => (admit = resolve))
    const entry = () => {
      this.active++
      admit()
    }
    if (this.active < this.limit) entry()
    else this.queue.push(entry)
    let left = false
    return {
      ready,
      withdraw: () => {
        const index = this.queue.indexOf(entry)
        if (index >= 0) this.queue.splice(index, 1)
      },
      leave: () => {
        if (left) return
        left = true
        this.active--
        this.queue.shift()?.()
      },
    }
  }

  get pending(): number {
    return this.queue.length
  }
}

// at most `limit` requests are handed to an undici pool of `limit` connections, so undici never queues one: a request that expires while waiting for admission is never sent
export type HttpChannel = { dispatcher: Dispatcher; admission: Admission }

export type BoundedRequest<T> = {
  channel: HttpChannel
  url: string
  options: { method: Dispatcher.HttpMethod; headers: Record<string, string>; body?: string }
  read: (response: Dispatcher.ResponseData) => Promise<T>
  deadlineMs: number
  timedOut: () => Error
  signal?: AbortSignal
}

function discard(body: Dispatcher.ResponseData["body"]) {
  body.on("error", () => undefined)
  body.destroy()
}

export function boundedRequest<T>({ channel, url, options, read, deadlineMs, timedOut, signal }: BoundedRequest<T>): Promise<T> {
  signal?.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const ticket = channel.admission.enter()
    let response: Dispatcher.ResponseData | undefined
    let settled = false
    const settle = (outcome: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      outcome()
    }
    // never abort an undici request before its response headers (undici spins out of memory): a given-up request runs until its headers, bounded by headersTimeout, then its body is destroyed
    const giveUp = (reason: unknown) =>
      settle(() => {
        ticket.withdraw()
        if (response) discard(response.body)
        reject(reason)
      })
    const onAbort = () => giveUp(signal!.reason)
    const timer = setTimeout(() => giveUp(timedOut()), deadlineMs)
    signal?.addEventListener("abort", onAbort, { once: true })
    void ticket.ready.then(() => {
      if (settled) {
        ticket.leave()
        return
      }
      request(url, { ...options, dispatcher: channel.dispatcher }).then(
        (received) => {
          response = received
          if (settled) {
            discard(received.body)
            ticket.leave()
            return
          }
          read(received)
            .then(
              (value) => settle(() => resolve(value)),
              (error: unknown) => settle(() => reject(error))
            )
            .finally(() => ticket.leave())
        },
        (error: unknown) => {
          ticket.leave()
          settle(() => reject(error))
        }
      )
    })
  })
}

export type StreamingRequest = {
  channel: HttpChannel
  url: string
  options: { method: Dispatcher.HttpMethod; headers: Record<string, string>; body?: Readable }
  headersTimeoutMs?: number
}

export async function streamingRequest({ channel, url, options, headersTimeoutMs }: StreamingRequest): Promise<Dispatcher.ResponseData> {
  const ticket = channel.admission.enter()
  await ticket.ready
  try {
    const response = await request(url, { ...options, dispatcher: channel.dispatcher, headersTimeout: headersTimeoutMs })
    response.body.once("close", ticket.leave)
    // undici emits "error" on a destroyed or broken body: without a listener it would crash the process, readers still see the error
    response.body.on("error", () => undefined)
    return response
  } catch (error) {
    ticket.leave()
    throw error
  }
}
