"use client"

import { useTranslations } from "next-intl"
import { useActionState } from "react"
import { login } from "@/app/actions"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function LoginForm() {
  const t = useTranslations()
  const [state, action, pending] = useActionState(login, null)
  const failure = state && !state.ok ? state : null
  const error = failure?.error ?? null
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="password">{t("login.password")}</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required autoFocus aria-invalid={error ? true : undefined} aria-describedby={error ? "login-error" : undefined} />
        {error && (
          <p id="login-error" role="alert" className="text-xs text-destructive" data-testid="login-error">
            {t(`errors.${error}`, failure?.values)}
          </p>
        )}
      </div>
      <Button type="submit" disabled={pending}>
        {pending && <Spinner />}
        {pending ? t("login.pending") : t("login.submit")}
      </Button>
    </form>
  )
}
