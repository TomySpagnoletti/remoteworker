export class FailureLimiter {
  private failures: number[] = []

  constructor(
    private readonly maxFailures: number,
    private readonly windowMs: number
  ) {}

  private prune(nowMs: number) {
    this.failures = this.failures.filter((at) => nowMs - at < this.windowMs)
  }

  isBlocked(nowMs: number): boolean {
    this.prune(nowMs)
    return this.failures.length >= this.maxFailures
  }

  recordFailure(nowMs: number) {
    this.prune(nowMs)
    this.failures.push(nowMs)
  }

  reset() {
    this.failures = []
  }
}

const store = globalThis as typeof globalThis & { loginLimiter?: FailureLimiter }

export const LOGIN_BLOCK_MINUTES = 15

export const loginLimiter = (store.loginLimiter ??= new FailureLimiter(5, LOGIN_BLOCK_MINUTES * 60 * 1000))
