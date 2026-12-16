import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { StatusIndicator } from "@/components/status-indicator"

const render = (locale: "en" | "fr", status: string) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "fr" ? fr : en} timeZone="Europe/Paris">
      <StatusIndicator status={status} />
    </NextIntlClientProvider>
  )

describe("state of a project", () => {
  it("names a known Incus state in the language of the page", () => {
    expect(render("fr", "Running")).toContain(">Démarré</span>")
    expect(render("en", "Stopped")).toContain(">Stopped</span>")
    expect(render("fr", "Running")).not.toContain("text-destructive")
  })

  it.each([
    ["en", "Starting", "Starting"],
    ["fr", "Stopping", "Arrêt en cours"],
  ] as const)("shows in %s the transitional Incus state %s as a muted state in progress", (locale, status, text) => {
    const markup = render(locale, status)
    expect(markup).toContain(`>${text}</span>`)
    expect(markup).toContain("animate-pulse")
    expect(markup).not.toContain("destructive")
  })

  it.each([
    ["en", "Unknown state: Bogus"],
    ["fr", "État inconnu : Bogus"],
  ] as const)("marks in %s a state Incus never reports as an error, never as a running container", (locale, text) => {
    const markup = render(locale, "Bogus")
    expect(markup).toContain(`>${text}</span>`)
    expect(markup).toContain("text-destructive")
    expect(markup).toContain("bg-destructive")
    expect(markup).not.toContain("bg-muted-foreground")
  })
})
