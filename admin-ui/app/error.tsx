"use client"

import { ErrorView } from "@/components/error-view"

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="main" className="flex min-h-svh p-6">
      <ErrorView reset={reset} className="flex-1" />
    </main>
  )
}
