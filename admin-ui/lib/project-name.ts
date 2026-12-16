import { built } from "@/lib/built"

export const TAILSCALE_LABEL_MAX = 63

export function projectNameMax(prefix: string): number {
  return TAILSCALE_LABEL_MAX - prefix.length
}

const NEW_PROJECT_NAME = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/

const GITHUB_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/

export const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/

export function repoFromInput(input: string): string {
  const trimmed = input.trim()
  return GITHUB_URL.exec(trimmed)?.[1] ?? trimmed
}

export function githubRepoOf(input: string): string | null {
  const repo = repoFromInput(input)
  return GITHUB_REPO.test(repo) ? repo : null
}

export function projectNameFromRepo(repo: string): string {
  return (githubRepoOf(repo)?.split("/")[1] ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
}

export const LANGFUSE_ENVIRONMENT_MAX = Number(built(process.env.WORKER_LANGFUSE_ENVIRONMENT_MAX, "WORKER_LANGFUSE_ENVIRONMENT_MAX", "worker-throwaway"))

export type NameProblem = "nameInvalid" | "nameReserved" | "nameLangfuse"

export function nameProblem(name: string, reserved: readonly string[], max: number): NameProblem | null {
  if (name.length > max || !NEW_PROJECT_NAME.test(name)) return "nameInvalid"
  if (reserved.includes(name)) return "nameReserved"
  if (name.startsWith("langfuse")) return "nameLangfuse"
  return null
}

export function langfuseEnvironment(name: string): string {
  return name.slice(0, LANGFUSE_ENVIRONMENT_MAX)
}

export function langfuseCollision(name: string, known: Iterable<string>): string | null {
  for (const other of known) if (other !== name && langfuseEnvironment(other) === langfuseEnvironment(name)) return other
  return null
}

const SUFFIX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type SuffixReason = "active" | "tailscale"

export type NameCheck =
  | { name: string; needsSuffix: boolean; suffixReason: SuffixReason | null; problem: null }
  | { name: string; needsSuffix: boolean; suffixReason: SuffixReason | null; problem: NameProblem | "suffixRequired" | "suffixInvalid" | "suffixUnexpected" | "nameTaken" | "nameLangfuseCollision" | "tailscaleNameTaken"; other?: string }

export type NameContext = { reserved: readonly string[]; active: readonly string[]; known: readonly string[]; max: number; prefix: string; hostnames: readonly string[] }

export function checkProjectName(repo: string, suffix: string, { reserved, active, known, max, prefix, hostnames }: NameContext): NameCheck {
  const base = projectNameFromRepo(repo)
  const suffixReason: SuffixReason | null = active.includes(base) ? "active" : hostnames.includes(`${prefix}${base}`) ? "tailscale" : null
  const needsSuffix = suffixReason !== null
  if (!needsSuffix) {
    if (suffix !== "") return { name: base, needsSuffix, suffixReason, problem: "suffixUnexpected" }
    return finish(base)
  }
  if (suffix === "") return { name: base, needsSuffix, suffixReason, problem: "suffixRequired" }
  if (!SUFFIX.test(suffix)) return { name: `${base}-${suffix}`, needsSuffix, suffixReason, problem: "suffixInvalid" }
  return finish(`${base}-${suffix}`)

  function finish(name: string): NameCheck {
    const problem = nameProblem(name, reserved, max)
    if (problem) return { name, needsSuffix, suffixReason, problem }
    if (active.includes(name)) return { name, needsSuffix, suffixReason, problem: "nameTaken" }
    if (hostnames.includes(`${prefix}${name}`)) return { name, needsSuffix, suffixReason, problem: "tailscaleNameTaken", other: `${prefix}${name}` }
    const other = langfuseCollision(name, known)
    if (other) return { name, needsSuffix, suffixReason, problem: "nameLangfuseCollision", other }
    return { name, needsSuffix, suffixReason, problem: null }
  }
}
