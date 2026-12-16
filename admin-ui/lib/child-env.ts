// a child process gets PATH, NODE_ENV and the values it needs, never the secrets of the UI environment
export function childEnv(values: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, ...values }
}
