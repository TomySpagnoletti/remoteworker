"use client"

import { ErrorView } from "@/components/error-view"

export default function AdminErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView reset={reset} className="flex-1" />
}
