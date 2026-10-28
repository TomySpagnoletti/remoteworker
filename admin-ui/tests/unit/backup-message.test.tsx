import { createFormatter, createTranslator, NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { BackupMessageText, backupMessageText } from "@/components/backup-message"
import { StepLabel } from "@/components/backups"
import type { BackupMessage } from "@/lib/backups"

const message = (code: string, args: BackupMessage["args"] = {}, diagnostic: string | null = null): BackupMessage => ({ code, args, diagnostic })

const markup = (value: BackupMessage, locale: "fr" | "en" = "fr") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "fr" ? fr : en} timeZone="Europe/Paris">
      <BackupMessageText message={value} />
    </NextIntlClientProvider>
  )
const ENTITIES: Record<string, string> = { "&#x27;": "'", "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">" }
const text = (value: BackupMessage, locale: "fr" | "en" = "fr") => markup(value, locale).replace(/<[^>]+>/g, "").replace(/&#x27;|&quot;|&amp;|&lt;|&gt;/g, (entity) => ENTITIES[entity])

describe("backup messages", () => {
  it("translate a code with its arguments, sizes in units and counts by plural", () => {
    expect(text(message("storagebox_low", { used_bytes: 950_000_000_000, size_bytes: 1_000_000_000_000, free_percent: 5, min_percent: 10 }), "en")).toBe("950 GB used of 1 TB, 5% free, below 10%")
    expect(text(message("hashes_identical", { files: 1 }))).toBe("1 fichier haché sur la Storage Box, chaque SHA-256 égal au nom du fichier, aucun absent de la liste de restic")
    expect(text(message("hashes_mismatch", { files: 1824, differing: 2, differing_names: ["ab12", "cd34"], unhashed: 0, unhashed_names: [] }), "en")).toBe("1,824 files hashed on the Storage Box, 2 whose SHA-256 differs from their name (ab12, cd34), 0 listed by restic but not hashed ()")
  })

  it("give durations in hours, minutes and seconds", () => {
    expect(text(message("backup_still_running", { url: "/1.0/instances/alpha", seconds: 5400 }), "en")).toBe("backup operation on /1.0/instances/alpha still running after 1h 30m")
    expect(text(message("restic_backup_rejected", { exit: 3, read_bytes: 0, added_bytes: 0, seconds: 0, snapshot: "4f2a9c1e" })).replace(/\u202f/g, " ")).toBe("restic backup a terminé avec le code 3 après 0 o lus, 0 o stockés en 0s, instantané 4f2a9c1e")
    expect(text(message("hashes_mismatch", { files: 2, differing: 0, differing_names: [], unhashed: 1, unhashed_names: ["data/ab"] }))).toContain("1 listé par restic mais non haché (data/ab)")
  })

  it("nest the causes of a left-out element and name an unknown earlier run", () => {
    const left = message("left_out_kept", { run: "run-20261011T010000Z", causes: [message("export_failed", {}, "incus export timed out"), message("volume_not_exported", { volume: "projects/alpha-data" })], earlier: ["run-20261004T010000Z", null] })
    expect(text(left)).toBe("écarté de run-20261011T010000Z (échec de l'export : incus export timed out, volume projects/alpha-data non exporté), export de run-20261004T010000Z, un passage inconnu gardé")
    expect(text(left, "en")).toBe("left out of run-20261011T010000Z (export failed: incus export timed out, volume projects/alpha-data not exported), export of run-20261004T010000Z, an unknown run kept")
  })

  it("show the raw diagnostic in monospace after the translated text", () => {
    const failed = message("restic_backup_failed", { exit: 3 }, "Fatal: unable to open repository")
    expect(markup(failed)).toContain('<code class="font-mono wrap-anywhere">Fatal: unable to open repository</code>')
    expect(text(failed)).toBe("restic backup a échoué (code 3) : Fatal: unable to open repository")
  })

  it("show an unknown code, or a known one with other arguments, with its raw arguments in red, never blank", () => {
    const unknown = message("tape_ejected", { drive: "st0" })
    expect(text(unknown)).toBe('message inconnu tape_ejected {"drive":"st0"}')
    expect(markup(unknown)).toContain("text-destructive")
    expect(text(message("restic_backup_failed", { code: 3 }), "en")).toBe('unknown message restic_backup_failed {"code":3}')
    expect(text(message("constructor"), "en")).toBe("unknown message constructor {}")
    expect(markup(message("forget_failed"))).not.toContain("text-destructive")
    const nested = message("not_exported", { causes: [message("tape_ejected")] })
    expect(text(nested, "en")).toBe("unknown message tape_ejected {}, not exported")
    expect(markup(nested)).toContain("text-destructive")
  })

  it("name the step of a run failure in words, an element by its path, and the run itself by nothing", () => {
    const step = (value: string) =>
      renderToStaticMarkup(
        <NextIntlClientProvider locale="fr" messages={fr} timeZone="Europe/Paris">
          <StepLabel mode="weekly" step={value} />
        </NextIntlClientProvider>
      ).replace(/<[^>]+>/g, "")
    expect(step("weekly:restore")).toBe("Contrôle de restauration — ")
    expect(step("weekly:remote-hash")).toBe("Empreintes sur la Storage Box — ")
    expect(step("weekly:projects/alpha.tar")).toBe("projects/alpha.tar — ")
    expect(step("weekly")).toBe("")
  })

  it("render as plain text where the page compares it", () => {
    const t = createTranslator({ locale: "fr", messages: fr, namespace: "backups" })
    const failed = message("restic_backup_failed", { exit: 3 }, "Fatal: unable to open repository")
    expect(backupMessageText(failed, t, createFormatter({ locale: "fr" }))).toBe(text(failed))
  })
})
