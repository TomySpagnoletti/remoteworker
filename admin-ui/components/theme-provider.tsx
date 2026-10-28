"use client"

import { setNonce } from "get-nonce"
import { ThemeProvider as NextThemesProvider } from "next-themes"
import { useState } from "react"

// the document's CSP authorizes only the nonce of its first response: every later server render brings a new one
export function ThemeProvider({ nonce, children }: { nonce: string; children: React.ReactNode }) {
  const [documentNonce] = useState(nonce)
  setNonce(documentNonce)
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={documentNonce}>
      {children}
    </NextThemesProvider>
  )
}
