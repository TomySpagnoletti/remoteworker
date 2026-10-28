import { describe, expect, it } from "vitest"
import { FILE_READ_LIMIT_BYTES } from "@/lib/incus/client"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { checkProjectName, langfuseCollision, langfuseEnvironment, nameProblem, projectNameMax, projectNameFromRepo, githubRepoOf, repoFromInput } from "@/lib/project-name"
import { readReservedProjects } from "@/lib/worker/script-constants"
import { createProjectInput, instructionAgent, instructionsContent, githubRepo, githubRepoInput, isProjectName, loginCode, projectName } from "@/lib/validation"

describe("projectName", () => {
  it.each(["a", "ab", "my-app", "My-App", "a1", "t-proj", "template", "admin", "x".repeat(63)])("accepts %s", (name) => {
    expect(projectName.safeParse(name).success).toBe(true)
  })

  it.each(["x".repeat(64), "1app", "-app", "app-", "my_app", "my app", "app;rm", "", "../etc", "é"])("rejects %j", (name) => {
    expect(isProjectName(name)).toBe(false)
  })
})

const SCRIPTS = join(import.meta.dirname, "../../worker-scripts")
const RESERVED = readReservedProjects(SCRIPTS)
const MAX = projectNameMax("proj-")

describe("project name from the repository", () => {
  it.each([
    ["octocat/Hello-World", "hello-world"],
    ["org/My_App.web", "my-app-web"],
    ["org/--a__b..c--", "a-b-c"],
    ["org/API", "api"],
    ["org/2fa-server", "2fa-server"],
    ["org/___", ""],
    ["https://github.com/octocat/Hello-World.git", "hello-world"],
    ["https://github.com/octocat/Hello-World", "hello-world"],
    ["github.com/octocat/Hello-World", ""],
    ["octocat", ""],
  ])("turns %s into %j", (repo, name) => {
    expect(projectNameFromRepo(repo)).toBe(name)
  })

  it("keeps the prefix and the project name within the 63 characters of a Tailscale name", () => {
    expect(projectNameMax("proj-")).toBe(58)
    expect(projectNameMax("a-thirty-two-character-prefix-x-")).toBe(31)
    expect(nameProblem("x".repeat(58), RESERVED, projectNameMax("proj-"))).toBeNull()
    expect(nameProblem("x".repeat(59), RESERVED, projectNameMax("proj-"))).toBe("nameInvalid")
  })

  it.each(["2fa-server", "", "-a", "a-", "Hello"])("refuses %j, never renaming it", (name) => {
    expect(nameProblem(name, RESERVED, MAX)).toBe("nameInvalid")
  })

  it("takes its reserved names from signoz-purge, which refuses each of them before any query", () => {
    expect(RESERVED).toEqual(["admin", "template", "remoteworker", "default"])
    for (const name of [...RESERVED, ...RESERVED.map((reserved) => reserved.toUpperCase())]) {
      let refusal = ""
      try {
        execFileSync("bash", [join(SCRIPTS, "signoz-purge"), "project", name], { stdio: "pipe" })
      } catch (error) {
        refusal = String((error as { stderr: Buffer }).stderr)
        expect((error as { status: number }).status).toBe(2)
      }
      expect(refusal).toContain(`refusing the reserved name ${name}`)
    }
  })

  it.each(["admin", "template", "remoteworker", "default"])("refuses the reserved name %s", (name) => {
    expect(nameProblem(projectNameFromRepo(`org/${name.toUpperCase()}`), RESERVED, MAX)).toBe("nameReserved")
  })

  it.each(["Langfuse", "langfuse-tools", "langfuse_x", "LangfuseApp"])("refuses org/%s, which Langfuse would strip", (repo) => {
    expect(nameProblem(projectNameFromRepo(`org/${repo}`), RESERVED, MAX)).toBe("nameLangfuse")
  })

  it("accepts names that only contain admin, template or langfuse", () => {
    expect(nameProblem("admin-panel", RESERVED, MAX)).toBeNull()
    expect(nameProblem("my-langfuse", RESERVED, MAX)).toBeNull()
  })
})

describe("Langfuse environment collisions", () => {
  const long = "a".repeat(40)

  it("maps a valid project name to its first 40 characters, the Langfuse environment", () => {
    expect(langfuseEnvironment(`${long}-one`)).toBe(long)
    expect(langfuseEnvironment("shop")).toBe("shop")
  })

  it("finds another known project, active or deleted, sharing the first 40 characters", () => {
    expect(langfuseCollision(`${long}-two`, ["admin", `${long}-one`])).toBe(`${long}-one`)
    expect(langfuseCollision(`${long}-two`, [`${"a".repeat(39)}b-one`])).toBeNull()
  })

  it("lets a deleted project come back under exactly the same name", () => {
    expect(langfuseCollision(`${long}-one`, [`${long}-one`])).toBeNull()
  })
})

describe("githubRepo", () => {
  it.each(["octocat/Hello-World", "a/b", "my-org/repo.name_1"])("accepts %s", (repo) => {
    expect(githubRepo.safeParse(repo).success).toBe(true)
  })

  it.each(["octocat", "octocat/", "/repo", "a/b/c", "-org/repo", "org/..", "org/.", "org/.config", "org/.git", ".org/repo", "org/re po", "org/repo;ls", `${"o".repeat(40)}/repo`, "https://github.com/a/b"])("rejects %j", (repo) => {
    expect(githubRepo.safeParse(repo).success).toBe(false)
  })

  it("trims surrounding whitespace", () => {
    expect(githubRepo.parse("  a/b ")).toBe("a/b")
  })
})

describe("repository input", () => {
  it.each([
    ["octocat/Hello-World", "octocat/Hello-World"],
    [" https://github.com/octocat/Hello-World.git ", "octocat/Hello-World"],
    ["https://github.com/octocat/Hello-World", "octocat/Hello-World"],
    ["https://github.com/octocat/Hello-World/", "octocat/Hello-World"],
    ["https://github.com/my-org/repo.name_1.git", "my-org/repo.name_1"],
  ])("reads %j as %s", (input, repo) => {
    expect(repoFromInput(input)).toBe(repo)
    expect(githubRepoInput.parse(input)).toBe(repo)
    expect(githubRepoOf(input)).toBe(repo)
  })

  it.each(["http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com/a/b//", "https://github.com/a/b/tree/main", "https://github.com/a", "https://github.com/org/.git", "git@github.com:a/b.git", "https://github.com.evil.example/a/b"])("rejects %j", (input) => {
    expect(githubRepoInput.safeParse(input).success).toBe(false)
    expect(githubRepoOf(input)).toBeNull()
  })
})

describe("createProjectInput", () => {
  it("reports the failing field", () => {
    const result = createProjectInput.safeParse({ repo: "bad" })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0].path).toEqual(["repo"])
  })
})

describe("instructions", () => {
  it("are bounded in UTF-8 bytes by the file read limit", () => {
    expect(instructionsContent.safeParse("a".repeat(FILE_READ_LIMIT_BYTES)).success).toBe(true)
    expect(instructionsContent.safeParse("é".repeat(FILE_READ_LIMIT_BYTES / 2 + 1)).success).toBe(false)
  })

  it("belong to Claude or Codex only", () => {
    expect(instructionAgent.safeParse("claude").success).toBe(true)
    expect(instructionAgent.safeParse("codex").success).toBe(true)
    expect(instructionAgent.safeParse("happier").success).toBe(false)
  })
})

describe("loginCode", () => {
  it("accepts a pasted code and trims it", () => {
    expect(loginCode.parse("  abc#def-123  ")).toBe("abc#def-123")
  })

  it.each(["", "   ", "a\nb", "a\rb", "x".repeat(2049)])("rejects %j", (code) => {
    expect(loginCode.safeParse(code).success).toBe(false)
  })
})

describe("checkProjectName", () => {
  const context = (active: string[], known: string[] = active, hostnames: string[] = []) => ({ reserved: RESERVED, active, known, max: MAX, prefix: "proj-", hostnames })

  it("keeps the repository name while no active project has it, a deleted one included", () => {
    expect(checkProjectName("org/My.App", "", context([], ["my-app"]))).toEqual({ name: "my-app", needsSuffix: false, suffixReason: null, problem: null })
    expect(checkProjectName("org/my-app", "test", context([]))).toMatchObject({ name: "my-app", needsSuffix: false, problem: "suffixUnexpected" })
  })

  it("asks for a differentiating text once an active project has the name, and appends it", () => {
    expect(checkProjectName("org/my-app", "", context(["my-app"]))).toMatchObject({ name: "my-app", needsSuffix: true, problem: "suffixRequired" })
    expect(checkProjectName("org/my-app", "pour-s-amuser", context(["my-app"]))).toEqual({ name: "my-app-pour-s-amuser", needsSuffix: true, suffixReason: "active", problem: null })
  })

  it.each(["Test", "two words", "a--b", "-a", "a-", "é", "a_b"])("refuses the differentiating text %j", (suffix) => {
    expect(checkProjectName("org/my-app", suffix, context(["my-app"])).problem).toBe("suffixInvalid")
  })

  it("applies every name rule to the suffixed name", () => {
    expect(checkProjectName(`org/${"a".repeat(55)}`, "suffix", context(["a".repeat(55)])).problem).toBe("nameInvalid")
    expect(checkProjectName("org/my-app", "test", context(["my-app", "my-app-test"])).problem).toBe("nameTaken")
    const long = "a".repeat(41)
    expect(checkProjectName(`org/${long}`, "two", context([long]))).toMatchObject({ name: `${long}-two`, problem: "nameLangfuseCollision", other: long })
  })

  it("refuses the names a stale node holds in the tailnet without any container, so Tailscale never renames a new node", () => {
    const stale = ["proj-foo", "proj-foo-1"]
    expect(checkProjectName("org/foo", "", context([], [], stale))).toMatchObject({ name: "foo", suffixReason: "tailscale", problem: "suffixRequired" })
    expect(checkProjectName("org/foo", "1", context([], [], stale))).toMatchObject({ name: "foo-1", problem: "tailscaleNameTaken", other: "proj-foo-1" })
    expect(checkProjectName("org/foo", "2", context([], [], stale))).toMatchObject({ name: "foo-2", problem: null })
  })

  it("asks for a differentiating text when another container already has the Tailscale name of the project, and refuses a suffixed name taken the same way", () => {
    expect(checkProjectName("org/c", "", context([], [], ["proj-c"]))).toMatchObject({ name: "c", needsSuffix: true, suffixReason: "tailscale", problem: "suffixRequired" })
    expect(checkProjectName("org/c", "two", context([], [], ["proj-c"]))).toEqual({ name: "c-two", needsSuffix: true, suffixReason: "tailscale", problem: null })
    expect(checkProjectName("org/c", "two", context([], [], ["proj-c", "proj-c-two"]))).toMatchObject({ name: "c-two", problem: "tailscaleNameTaken", other: "proj-c-two" })
  })
})
