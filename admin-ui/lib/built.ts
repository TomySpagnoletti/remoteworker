export function built(value: string | undefined, name: string, script: string): string {
  if (!value) throw new Error(`${name} missing from the build: next.config.ts reads it from scripts/${script}`)
  return value
}
