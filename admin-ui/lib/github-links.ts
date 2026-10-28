export const GITHUB_WEB = "https://github.com"

const TOKEN_NAME_MAX = 40
export const TOKEN_EXPIRY_DAYS = 90

export const CLASSIC_REQUIRED_SCOPES = ["repo", "read:org"] as const
export const CLASSIC_SCOPES = [...CLASSIC_REQUIRED_SCOPES, "workflow"] as const

export function fineGrainedTokenUrl(project: string, repo: string): string {
  const [owner] = repo.split("/")
  const query = new URLSearchParams({ name: `worker-${project}`.slice(0, TOKEN_NAME_MAX), description: `Worker project ${project} (${repo})`, target_name: owner, expires_in: String(TOKEN_EXPIRY_DAYS), contents: "write", pull_requests: "write", workflows: "write" })
  return `${GITHUB_WEB}/settings/personal-access-tokens/new?${query}`
}

export function classicTokenUrl(project: string): string {
  return `${GITHUB_WEB}/settings/tokens/new?${new URLSearchParams({ scopes: CLASSIC_SCOPES.join(","), description: `worker-${project}` })}`
}
