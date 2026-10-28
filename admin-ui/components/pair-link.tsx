"use client"

import { ExternalLinkIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import QRCode from "qrcode"
import { useEffect, useState } from "react"
import { CopyButton } from "@/components/copy-button"
import { HAPPIER_PAIRING_SECONDS } from "@/lib/worker/commands"
import { Button } from "@/components/ui/button"

export function PairLink({ link }: { link: string }) {
  const t = useTranslations("jobs")
  const [image, setImage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    QRCode.toDataURL(link, { margin: 1, width: 240, errorCorrectionLevel: "M" }).then(setImage, (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
  }, [link])
  return (
    <div className="flex flex-col gap-2" data-testid="pair-link">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">{t("pairLink")}</p>
          {image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt={t("pairLinkItem")} width={240} height={240} className="rounded-lg bg-white p-1" data-testid="pair-qr" />
          )}
        </div>
        <div className="flex max-w-sm flex-col gap-1 text-xs text-muted-foreground" data-testid="pair-desktop">
          <p className="font-medium text-foreground">{t("pairDesktop.title")}</p>
          <ol className="list-decimal space-y-1 pl-4">
            {(["features", "palette", "paste"] as const).map((step) => (
              <li key={step}>{t.rich(`pairDesktop.${step}`, { minutes: HAPPIER_PAIRING_SECONDS / 60, code: (chunks) => <code className="font-mono text-foreground">{chunks}</code> })}</li>
            ))}
          </ol>
        </div>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <Button asChild size="sm" variant="outline" className="self-start">
        <a href={link} data-testid="pair-open">
          {t("openInHappier")}
          <ExternalLinkIcon data-icon="inline-end" />
        </a>
      </Button>
      <p className="text-xs text-muted-foreground" data-testid="pair-open-hint">
        {t("openInHappierHint")}
      </p>
      <div className="flex items-start gap-1">
        <code className="font-mono text-xs wrap-anywhere text-muted-foreground" data-testid="pair-link-text">
          {link}
        </code>
        <CopyButton value={link} item={t("pairLinkItem")} />
      </div>
    </div>
  )
}
