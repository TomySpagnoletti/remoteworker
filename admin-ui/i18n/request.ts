import { cookies, headers } from "next/headers"
import { getRequestConfig } from "next-intl/server"
import { LOCALE_COOKIE, parseAcceptLanguage, resolveLocale } from "@/i18n/locales"
import { installationZone } from "@/lib/installation-zone"
import { UNKNOWN_ZONE } from "@/lib/when"

export default getRequestConfig(async () => {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, parseAcceptLanguage((await headers()).get("accept-language")))
  const zone = await installationZone()
  return { locale, timeZone: "zone" in zone ? zone.zone : UNKNOWN_ZONE, messages: (await import(`../messages/${locale}.json`)).default }
})
