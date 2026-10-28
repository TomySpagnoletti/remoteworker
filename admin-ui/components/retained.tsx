"use client"

import { useTranslations } from "next-intl"
import { createContext, useContext, useState } from "react"

const StaleContext = createContext(false)

export function useStale(): boolean {
  return useContext(StaleContext)
}

export function Retained({ children, notice, loading = false }: { children: React.ReactNode; notice: React.ReactNode; loading?: boolean }) {
  const t = useTranslations("retained")
  const [kept, setKept] = useState(children)
  if (children != null && children !== kept) setKept(children)
  const stale = children == null && kept != null
  return (
    <>
      {children == null ? notice : null}
      {stale && !loading ? (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-400" data-testid="retained-stale">
          {t("stale")}
        </p>
      ) : null}
      <StaleContext value={stale}>{children ?? kept}</StaleContext>
    </>
  )
}
