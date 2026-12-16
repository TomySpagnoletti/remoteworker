import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import fr from "../../messages/fr.json" with { type: "json" }
import { ProjectScreen } from "@/components/project-screen"
import { ScreenBlocked } from "@/components/vnc-screen"
import type { VncHost } from "@/lib/worker/projects"

vi.mock("@/app/actions", () => ({ setBrowser: vi.fn(), revealVncPassword: vi.fn() }))

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="fr" messages={fr} timeZone="Europe/Paris">
      {node}
    </NextIntlClientProvider>
  )

const plain = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim()

const screen = (vnc: VncHost) => render(<ProjectScreen project="alpha" status={{ state: "on" }} vnc={vnc} busy={false} />)

describe("project screen", () => {
  it("leaves the unreadable tailnet domain and its detail to the site banner", () => {
    const markup = screen({ unavailable: "tailnetDomainUnreadable" })
    expect(markup).toContain('data-state="tailnet-domain-unreadable"')
    expect(markup).not.toContain("text-destructive")
    expect(plain(markup)).toBe(fr.screen.tailnetDomainUnreadable)
  })

  it("keeps the failed check of the container's own Tailscale name, with its detail, in the tab", () => {
    const markup = screen({ unavailable: "nameUnreadable", message: "tailscale status exited with 1" })
    expect(markup).toContain("text-destructive")
    expect(plain(markup)).toContain("tailscale status exited with 1")
  })

  it("shows a page whose security policy refuses the screen as a destructive alert with a reload button", () => {
    const markup = render(<ScreenBlocked />)
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('data-state="blocked"')
    expect(markup).toContain("text-destructive")
    expect(plain(markup)).toBe(`${fr.screen.blocked} ${fr.screen.reload}`)
    expect(markup).toMatch(/<button[^>]*type="button"/)
  })
})
