import { useFormatter, useTimeZone } from "next-intl"

export const UNKNOWN_ZONE = "unknown"

export const WHEN = {
  short: { dateStyle: "short", timeStyle: "short" },
  medium: { dateStyle: "medium", timeStyle: "short" },
  long: { dateStyle: "long", timeStyle: "short" },
  day: { dateStyle: "medium" },
  time: { timeStyle: "medium" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>

export type WhenStyle = keyof typeof WHEN

type DateFormatter = Pick<ReturnType<typeof useFormatter>, "dateTime">

export function formatWhen(format: DateFormatter, timeZone: string, value: Date | string | number, style: WhenStyle): string {
  const date = new Date(value)
  if (timeZone !== UNKNOWN_ZONE) return format.dateTime(date, WHEN[style])
  const iso = date.toISOString()
  const text = style === "day" ? iso.slice(0, 10) : style === "time" ? iso.slice(11, 19) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
  return `${text} UTC`
}

export function useWhen(): (value: Date | string | number, style: WhenStyle) => string {
  const format = useFormatter()
  const timeZone = useTimeZone()
  if (!timeZone) throw new Error("no time zone configured for next-intl")
  return (value, style) => formatWhen(format, timeZone, value, style)
}
