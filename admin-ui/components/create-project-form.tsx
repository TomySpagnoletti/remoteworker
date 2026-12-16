"use client"

import { useTranslations } from "next-intl"
import { useActionState, useState } from "react"
import { createProject, type ActionError, type ActionResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/spinner"
import { GithubTokenField } from "@/components/github-token-field"
import { checkProjectName, githubRepoOf, projectNameFromRepo, type NameContext } from "@/lib/project-name"

type Field = "repo" | "suffix" | "githubToken"

type Submission = { result: ActionResult; values: Record<Field, string> }

const FIELDS: Field[] = ["repo", "suffix", "githubToken"]

async function submit(_previous: Submission | null, form: FormData): Promise<Submission> {
  const values = Object.fromEntries(FIELDS.map((field) => [field, String(form.get(field) ?? "")])) as Record<Field, string>
  return { result: await createProject(null, form), values }
}

const FIELD_ERRORS: Partial<Record<ActionError, Field>> = { nameInvalid: "repo", nameReserved: "repo", nameLangfuse: "repo", nameLangfuseCollision: "repo", nameTaken: "repo", tailscaleNameTaken: "repo", repoInvalid: "repo", suffixRequired: "suffix", suffixInvalid: "suffix", suffixUnexpected: "repo", tokenInvalid: "githubToken" }

export function CreateProjectForm({ context }: { context: NameContext }) {
  const t = useTranslations()
  const [submission, action, pending] = useActionState(submit, null)
  const state = submission?.result ?? null
  const [repo, setRepo] = useState("")
  const [suffix, setSuffix] = useState("")
  const [token, setToken] = useState("")
  const current: Record<Field, string> = { repo, suffix, githubToken: token }
  const base = projectNameFromRepo(repo)
  const refused = state && !state.ok ? state : null
  const active = refused?.error === "suffixRequired" && refused.detail ? [...context.active, refused.detail] : refused?.error === "suffixUnexpected" ? context.active.filter((other) => other !== refused.detail) : context.active
  const hostnames = refused?.error === "tailscaleNameTaken" && refused.values?.other ? [...context.hostnames, refused.values.other] : context.hostnames
  const names = { ...context, active, hostnames }
  const check = checkProjectName(repo, checkProjectName(repo, "", names).needsSuffix ? suffix : "", names)
  const { name, needsSuffix, suffixReason } = check
  const shown = check.problem === "suffixRequired" ? null : check.problem
  const refusedField = state && !state.ok ? FIELD_ERRORS[state.error] : undefined
  const field = refusedField && submission?.values[refusedField] === current[refusedField] ? refusedField : undefined
  const refusal = field && state && !state.ok ? t(`errors.${state.error}`, { name: state.detail ?? "", max: context.max, ...state.values }) : null
  const fieldError = (target: Field) =>
    field === target ? (
      <p id={`${target}-error`} className="text-xs text-destructive">
        {refusal}
      </p>
    ) : null
  const problem = shown === null ? null : t(`errors.${shown}`, { name, max: context.max, other: check.problem === null ? "" : (check.other ?? "") })
  const nameLine = shown === null ? t.rich("create.computedName", { name, code: (chunks) => <code className="font-mono text-foreground">{chunks}</code> }) : problem === refusal ? null : problem
  return (
    <form action={action} className="flex max-w-md flex-col gap-4" noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="repo">{t("create.repo")}</Label>
        <Input
          id="repo"
          name="repo"
          value={repo}
          onChange={(event) => setRepo(event.target.value)}
          placeholder={t("create.repoPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          className="font-mono"
          aria-invalid={field === "repo" || undefined}
          aria-describedby={["repo-name", field === "repo" ? "repo-error" : ""].join(" ").trim()}
        />
        {!needsSuffix && (
          <p id="repo-name" className="text-xs text-muted-foreground" aria-live="polite" data-testid="computed-name" data-valid={base === "" ? undefined : shown === null}>
            {base === "" ? t("create.nameRule", { max: context.max }) : nameLine}
          </p>
        )}
        {fieldError("repo")}
      </div>
      {needsSuffix && (
        <div className="flex flex-col gap-1.5" data-testid="suffix-field">
          <Label htmlFor="suffix">{t("create.suffix")}</Label>
          <p id="suffix-help" className="text-xs text-muted-foreground">
            {t.rich(suffixReason === "tailscale" ? "create.suffixHelpTailscale" : "create.suffixHelp", { name: base, hostname: `${context.prefix}${base}`, code: (chunks) => <code className="font-mono text-foreground">{chunks}</code> })}
          </p>
          <div className="flex items-center gap-1 font-mono text-sm">
            <span className="text-muted-foreground">{base}-</span>
            <Input
              id="suffix"
              name="suffix"
              value={suffix}
              onChange={(event) => setSuffix(event.target.value)}
              placeholder={t("create.suffixPlaceholder")}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono"
              aria-invalid={field === "suffix" || (shown !== null && suffix !== "") || undefined}
              aria-describedby={["suffix-help", "repo-name", field === "suffix" ? "suffix-error" : ""].join(" ").trim()}
            />
          </div>
          <p id="repo-name" className="text-xs text-muted-foreground" aria-live="polite" data-testid="computed-name" data-valid={suffix === "" ? undefined : shown === null}>
            {suffix === "" ? null : nameLine}
          </p>
          {fieldError("suffix")}
        </div>
      )}
      <GithubTokenField repo={githubRepoOf(repo)} project={base !== "" && check.problem === null ? name : null} error={fieldError("githubToken")} onTokenChange={setToken} />
      {!refusedField && <ActionErrorAlert result={state} />}
      <Button type="submit" disabled={pending} className="self-start">
        {pending && <Spinner />}
        {pending ? t("create.pending") : t("create.submit")}
      </Button>
    </form>
  )
}
