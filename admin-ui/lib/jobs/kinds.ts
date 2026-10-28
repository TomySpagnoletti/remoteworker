import type { JobKind } from "@/lib/jobs/registry"

export const UNCANCELLABLE_JOBS: ReadonlySet<JobKind> = new Set(["delete"])

const OPENS_OPERATIONS = {
  provision: true,
  delete: true,
  happierPair: true,
  claudeLogin: true,
  codexLogin: true,
  vercelLogin: true,
  m365Login: true,
  gwsLogin: true,
  twgLogin: true,
  updateAgents: true,
  fullUpdate: true,
  githubLogin: false,
  supabaseLogin: false,
  remoteControlStart: false,
  remoteControlStop: false,
  browserOn: false,
  browserOff: false,
  browserReset: false,
} as const satisfies Record<JobKind, boolean>

export function opensOperations(kind: JobKind): boolean {
  return OPENS_OPERATIONS[kind]
}
