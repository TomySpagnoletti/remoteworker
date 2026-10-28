"use client"

import { useSyncExternalStore } from "react"
import en from "@/messages/en.json"
import fr from "@/messages/fr.json"
import { DEFAULT_LOCALE, LOCALE_COOKIE, resolveLocale } from "@/i18n/locales"
import "./globals.css"

const CATALOGS = { en, fr }
const noSubscription = () => () => undefined

function browserLocale() {
  const chosen = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith(`${LOCALE_COOKIE}=`))
    ?.split("=")[1]
  return resolveLocale(chosen, navigator.languages)
}

function prefersDark() {
  let theme: string | null = null
  try {
    theme = localStorage.getItem("theme")
  } catch {}
  return theme === "dark" || ((theme === null || theme === "system") && matchMedia("(prefers-color-scheme: dark)").matches)
}

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useSyncExternalStore(noSubscription, browserLocale, () => DEFAULT_LOCALE)
  const dark = useSyncExternalStore(noSubscription, prefersDark, () => false)
  const t = CATALOGS[locale].errorPage
  return (
    <html lang={locale} className={dark ? "dark" : undefined}>
      <body className="bg-background font-sans text-foreground antialiased">
        <main className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
          <h1 className="text-lg font-semibold tracking-tight">{t.title}</h1>
          <p className="text-sm text-muted-foreground">{t.description}</p>
          <button type="button" onClick={reset} className="h-8 rounded-4xl border border-border bg-background px-3 text-sm font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            {t.retry}
          </button>
        </main>
      </body>
    </html>
  )
}
