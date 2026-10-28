import { getFormatter, getTimeZone } from "next-intl/server"
import { formatWhen, type WhenStyle } from "@/lib/when"

export async function getWhen(): Promise<(value: Date | string | number, style: WhenStyle) => string> {
  const [format, timeZone] = await Promise.all([getFormatter(), getTimeZone()])
  return (value, style) => formatWhen(format, timeZone, value, style)
}
