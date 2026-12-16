import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { StepError } from "@/components/job-view"
import type { JobError } from "@/lib/jobs/registry"
import { HAPPIER_PAIRING_SECONDS, LOGIN_TIMEOUT_SECONDS, WORKER_LOCK_WAIT_SECONDS } from "@/lib/worker/commands"

const CHAIN: JobError = {
  code: "commandFailed",
  values: { code: 1, detail: "backend error: invalid key" },
  cleanup: { code: "tailscaleKeyNotDeleted", values: { key: "kKeyCNTRL", message: "Tailscale refused to delete auth key kKeyCNTRL (500)" }, cleanup: { code: "sliceNotStopped", values: { code: 1 } } },
}

const ENTITIES: Record<string, string> = { "&#x27;": "'", "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">" }

function lines(locale: "en" | "fr", error: JobError = CHAIN): string[] {
  const markup = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "fr" ? fr : en} timeZone="Europe/Paris">
      <StepError error={error} />
    </NextIntlClientProvider>
  )
  return [...markup.matchAll(/<(?:span|code)[^>]*data-testid="(step-error[a-z-]*)"[^>]*>(.*?)<\/(?:span|code)>/g)].map(([, id, text]) => `${id}: ${text.replace(/&#x27;|&quot;|&amp;|&lt;|&gt;/g, (entity) => ENTITIES[entity])}`)
}

describe("error of a step", () => {
  it.each([
    ["en", en],
    ["fr", fr],
  ] as const)("shows in %s the failure of the step, its detail, then each cleanup failure of the chain in order", (locale, messages) => {
    expect(lines(locale)).toEqual([
      `step-error: ${messages.jobs.error.commandFailed.replace("{code}", "1")}`,
      "step-error-detail: backend error: invalid key",
      `step-error-cleanup: ${messages.jobs.error.tailscaleKeyNotDeleted.replace("{key}", "kKeyCNTRL").replace("{message}", "Tailscale refused to delete auth key kKeyCNTRL (500)")}`,
      `step-error-cleanup: ${messages.jobs.error.sliceNotStopped.replace("{code}", "1")}`,
    ])
  })

  it.each([
    ["updateLocked", WORKER_LOCK_WAIT_SECONDS, "Another update kept the container locked for", "Une autre mise à jour a verrouillé le conteneur pendant"],
    ["pairingExpired", HAPPIER_PAIRING_SECONDS, "Link expired after", "Lien expiré au bout de"],
    ["inputTimeout", LOGIN_TIMEOUT_SECONDS, "No code within", "Aucun code en"],
    ["redirectTimeout", LOGIN_TIMEOUT_SECONDS, "No address pasted within", "Aucune adresse collée en"],
  ] as const)("states the %s limit from the constant that enforces it", (code, seconds, english, french) => {
    expect(lines("en", { code })).toEqual([`step-error: ${english} ${seconds / 60} minutes`])
    expect(lines("fr", { code })).toEqual([`step-error: ${french} ${seconds / 60} minutes`])
  })

  it.each([
    [{ code: "probeFailed", values: { code: 2 } }, "Repository trust check failed with exit code 2", "Vérification de la confiance du dépôt en échec, code 2"],
    [{ code: "claudeConfigInvalid" }, "~/.claude.json of dev does not hold exactly one JSON object: at a creation, repair the template it comes from, then recreate the project; on an existing project, repair the file in the container, then “Run setup again”", "~/.claude.json de dev ne contient pas exactement un objet JSON : à la création, réparer le modèle d'où il vient, puis recréer le projet ; sur un projet existant, réparer le fichier dans le conteneur, puis « Relancer l'installation »"],
    [{ code: "tailscaleDeviceNotDeleted", values: { node: "nAlphaCNTRL", message: "Tailscale answered 500" } }, "Tailscale device nAlphaCNTRL not removed: Tailscale answered 500. Remove it in the Tailscale admin console (Machines)", "Appareil Tailscale nAlphaCNTRL non retiré : Tailscale answered 500. Le retirer dans la console d'administration Tailscale (Machines)"],
  ] as const)("names what failed and the next step for $0.code", (error, english, french) => {
    expect(lines("en", error)).toEqual([`step-error: ${english}`])
    expect(lines("fr", error)).toEqual([`step-error: ${french}`])
  })
})
