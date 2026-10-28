"use client"

import { EllipsisIcon, ExternalLinkIcon, LogOutIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useLocale, useTranslations } from "next-intl"
import { useTheme } from "next-themes"
import { useTransition } from "react"
import { logout, setLocale } from "@/app/actions"
import { confirmLeave } from "@/components/leave-guard"
import { useSiteStatus } from "@/components/site-status"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { LOCALES } from "@/i18n/locales"
import { SECTIONS } from "@/lib/navigation"

const THEMES = ["light", "dark", "system"] as const

export function HeaderMenu() {
  const t = useTranslations()
  const services = useSiteStatus().links
  const locale = useLocale()
  const router = useRouter()
  const { theme, setTheme } = useTheme()
  const [pending, startTransition] = useTransition()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t("nav.menu")} aria-busy={pending || undefined}>
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuGroup className="sm:hidden">
          <DropdownMenuLabel>{t("nav.sections")}</DropdownMenuLabel>
          {SECTIONS.map(({ key, href }) => (
            <DropdownMenuItem key={key} asChild>
              <Link href={href}>{t(`nav.${key}`)}</Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
        </DropdownMenuGroup>
        <DropdownMenuGroup className="md:hidden">
          <DropdownMenuLabel>{t("nav.services")}</DropdownMenuLabel>
          {services.map((service) => (
            <DropdownMenuItem key={service.key} asChild>
              <a href={service.href} target="_blank" rel="noreferrer">
                {t(`services.${service.key}`)}
                <ExternalLinkIcon className="ml-auto" />
              </a>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
        </DropdownMenuGroup>
        <DropdownMenuLabel>{t("nav.language")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(value) =>
            startTransition(async () => {
              await setLocale(value)
              router.refresh()
            })
          }
        >
          {LOCALES.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {t(`locales.${option}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("nav.theme")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          {THEMES.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {t(`theme.${option}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => {
            if (confirmLeave()) startTransition(() => logout())
          }}>
          <LogOutIcon />
          {t("nav.logout")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
