"use client"

import { CircleCheckIcon, CircleXIcon, ExternalLinkIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useWhen } from "@/lib/when"
import { useState, useTransition } from "react"
import { testGithubToken, type TokenTestResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { TokenCheck } from "@/lib/github"
import { CLASSIC_REQUIRED_SCOPES, CLASSIC_SCOPES, classicTokenUrl, fineGrainedTokenUrl, TOKEN_EXPIRY_DAYS } from "@/lib/github-links"

const LINK = "inline-flex items-center gap-1 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"

export function GithubTokenField({ repo, project, error, onTokenChange }: { repo: string | null; project: string | null; error: React.ReactNode; onTokenChange?: (token: string) => void }) {
  const t = useTranslations("token")
  const when = useWhen()
  const format = useFormatter()
  const [token, setToken] = useState("")
  const [tested, setTested] = useState<{ repo: string; token: string; result: TokenTestResult } | null>(null)
  const [pending, startTransition] = useTransition()
  const result = tested && tested.repo === repo && tested.token === token ? tested.result : null
  const test = (target: string) => {
    const sent = token
    startTransition(async () => {
      const outcome = await testGithubToken(target, sent)
      setTested({ repo: target, token: sent, result: outcome })
    })
  }
  const invalid = error !== null
  return (
    <div className="flex flex-col gap-1.5" data-testid="github-token-field">
      <Label htmlFor="githubToken">{t("label")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id="githubToken"
          name="githubToken"
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 font-mono"
          value={token}
          onChange={(event) => {
            setToken(event.target.value)
            onTokenChange?.(event.target.value)
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={["githubToken-help", invalid ? "githubToken-error" : ""].join(" ").trim()}
        />
        <Button type="button" variant="outline" size="sm" disabled={pending || repo === null} onClick={() => repo !== null && test(repo)}>
          {pending && <Spinner />}
          {pending ? t("testing") : t("test")}
        </Button>
      </div>
      {error}
      <div id="githubToken-help" className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>{t("help", { days: TOKEN_EXPIRY_DAYS, scopes: format.list(CLASSIC_SCOPES), required: format.list(CLASSIC_REQUIRED_SCOPES) })}</p>
        {repo !== null && project !== null ? (
          <>
            <p className="flex flex-wrap gap-x-4 gap-y-1">
              <a href={fineGrainedTokenUrl(project, repo)} target="_blank" rel="noreferrer" className={`${LINK} text-foreground`} data-testid="token-fine-grained-link">
                {t("createFineGrained")}
                <ExternalLinkIcon aria-hidden className="size-3" />
              </a>
              <a href={classicTokenUrl(project)} target="_blank" rel="noreferrer" className={LINK} data-testid="token-classic-link">
                {t("createClassic")}
                <ExternalLinkIcon aria-hidden className="size-3" />
              </a>
            </p>
            <p>{t.rich("selectRepository", { repo, code: (chunks) => <code className="font-mono text-foreground">{chunks}</code> })}</p>
          </>
        ) : (
          <p>{t(repo === null ? "needsRepo" : "needsName")}</p>
        )}
      </div>
      {result && !result.ok && <ActionErrorAlert result={result} />}
      {result?.ok && (
        <ul className="flex flex-col gap-1 rounded-xl border px-3 py-2 text-xs" aria-label={t("results")} data-testid="token-results">
          {result.report.checks
            .filter((check): check is TokenCheck & { state: "ok" | "failed" } => check.state !== "skipped")
            .map((check) => (
              <li key={check.id} className="flex items-start gap-1.5" data-check={check.id} data-state={check.state}>
                {check.state === "ok" ? <CircleCheckIcon aria-hidden className="mt-px size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <CircleXIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />}
                <span className="break-words">{t(`check.${check.id}.${check.state}`, { kind: result.report.kind ?? "", scopes: format.list(CLASSIC_REQUIRED_SCOPES), ...check.values })}</span>
              </li>
            ))}
          {result.report.expiresAt && <li className="pl-5 text-muted-foreground">{t("expires", { date: when(result.report.expiresAt, "long") })}</li>}
          {result.report.kind === "fineGrained" && <li className="pl-5 text-muted-foreground">{t("pullRequestsUnchecked")}</li>}
        </ul>
      )}
    </div>
  )
}
