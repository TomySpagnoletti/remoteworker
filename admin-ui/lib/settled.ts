export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim()
}

export function settled<T>(read: Promise<T>): Promise<{ value: T } | { error: string }> {
  return read.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: errorMessage(error) })
  )
}
