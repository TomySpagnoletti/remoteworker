import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import fr from "../../messages/fr.json" with { type: "json" }
import { TailscaleNameView } from "@/components/tailscale-name"
import type { TailscaleName } from "@/lib/worker/projects"

const text = (tailscale: TailscaleName, compact = false) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="fr" messages={fr} timeZone="Europe/Paris">
      <TailscaleNameView tailscale={tailscale} compact={compact} />
    </NextIntlClientProvider>
  )

const plain = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

describe("Tailscale name", () => {
  const diverging = { name: "proj-alpha-1.example.ts.net", expected: "proj-alpha.example.ts.net" }
  const failing = { error: "tailscale status exited with 1: tailscaled not running" }

  it("keeps a row of the projects list to the name alone, never an error or a warning", () => {
    expect(plain(text(diverging, true))).toBe("proj-alpha-1.example.ts.net")
    expect(text(diverging, true)).not.toContain("tailscale-divergence")
    expect(plain(text(failing, true))).toBe("—")
    expect(text(failing, true)).not.toContain("text-destructive")
    expect(plain(text({ name: null, expected: "proj-alpha.example.ts.net" }, true))).toBe("proj-alpha.example.ts.net")
  })

  it("shows the divergence, the failed check and the disconnection on the project page", () => {
    expect(text(diverging)).toContain('data-testid="tailscale-divergence"')
    expect(plain(text(diverging))).toContain("attendu proj-alpha.example.ts.net")
    expect(plain(text(failing))).toBe("Vérification en échec : tailscale status exited with 1: tailscaled not running")
    expect(plain(text({ name: null, expected: "proj-alpha.example.ts.net" }))).toBe("proj-alpha.example.ts.net · Non connecté")
  })
})
