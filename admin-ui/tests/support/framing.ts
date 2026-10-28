import { headerValues, type HeaderList } from "./http"

export function framingProblems(headers: HeaderList): string[] {
  const problems: string[] = []
  const frameOptions = headerValues(headers, "x-frame-options")
  if (frameOptions.length !== 1 || frameOptions[0].trim() !== "DENY") problems.push(`X-Frame-Options must be DENY exactly once, got ${JSON.stringify(frameOptions)}`)
  const policies = headerValues(headers, "content-security-policy")
  if (policies.length !== 1) return [...problems, `exactly one Content-Security-Policy header expected, got ${policies.length}`]
  if (policies[0].includes(",")) return [...problems, `the Content-Security-Policy header holds several policies: ${policies[0]}`]
  const ancestors = policies[0]
    .split(";")
    .map((directive) => directive.trim().replace(/\s+/g, " ").toLowerCase())
    .filter((directive) => directive.split(" ")[0] === "frame-ancestors")
  if (ancestors.length !== 1 || ancestors[0] !== "frame-ancestors 'none'") problems.push(`frame-ancestors must be exactly ["frame-ancestors 'none'"], got ${JSON.stringify(ancestors)}`)
  return problems
}
