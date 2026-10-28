import { z } from "zod"
import { FILE_READ_LIMIT_BYTES } from "@/lib/incus/client"
import { GITHUB_REPO, repoFromInput } from "@/lib/project-name"
import { MISSING_FILE_BASE } from "@/lib/worker/commands"

export const projectName = z.string().regex(/^[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/)

export const githubRepo = z.string().trim().regex(GITHUB_REPO)

export const githubToken = z.string().regex(/^\S{1,255}$/)

export const cliToken = z.string().regex(/^\S{1,255}$/)

export const deviceLoginCli = z.enum(["vercel", "m365", "gws", "twg"])

export type DeviceLoginCli = z.infer<typeof deviceLoginCli>

export const githubRepoInput = z.string().transform(repoFromInput).pipe(githubRepo)

export const createProjectInput = z.object({ repo: githubRepoInput, githubToken, suffix: z.string().trim() })

export const loginCode = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .regex(/^[^\r\n]+$/)

export const instructionAgent = z.enum(["claude", "codex"])

export const fileBase = z.string().regex(new RegExp(`^(?:[0-9a-f]{64}|${MISSING_FILE_BASE})$`))

export const instructionsContent = z.string().refine((content) => Buffer.byteLength(content, "utf8") <= FILE_READ_LIMIT_BYTES)

export const password = z.string().min(1).max(512)

export const jobId = z.uuid()

export const jobCursor = z.strictObject({ createdAt: z.number().int().nonnegative(), id: jobId })

export function isProjectName(name: string): boolean {
  return projectName.safeParse(name).success
}
