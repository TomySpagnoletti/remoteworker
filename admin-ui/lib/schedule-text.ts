import type { createFormatter, useTranslations } from "next-intl"
import { dailyCron, parseDays, type Schedule } from "@/lib/automation"

type ScheduleTranslator = ReturnType<typeof useTranslations<"automation.schedule">>
type Formatter = Pick<ReturnType<typeof createFormatter>, "dateTime" | "list" | "number">

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const

export function describeSchedule(schedule: Schedule | null, t: ScheduleTranslator, format: Formatter, displayZone: string): string {
  if (schedule === null) return t("none")
  const text = scheduleText(schedule, t, format)
  return schedule.kind !== "interval" && schedule.timezone !== displayZone ? t("inZone", { text, zone: schedule.timezone }) : text
}

function scheduleText(schedule: Schedule, t: ScheduleTranslator, format: Formatter): string {
  if (schedule.kind === "interval") {
    const { every_s: seconds } = schedule
    if (seconds === null) return t("intervalUnknown")
    if (seconds % 3600 === 0) return t("everyHours", { count: seconds / 3600 })
    if (seconds % 60 === 0) return t("everyMinutes", { count: seconds / 60 })
    return t("everySeconds", { count: seconds })
  }
  const times = format.list(schedule.times)
  if (schedule.kind === "cron") return dailyCron(schedule.expression) ? t("at", { when: t("everyDay"), times }) : t("cron", { expression: schedule.expression })
  const days = parseDays(schedule.days)
  const dayText = days && format.list(days.map(({ from, to }) => (from === to ? t("day", { day: from }) : t("dayRange", { from, to }))))
  const weekdays = schedule.weekdays.length > 0 ? format.list(schedule.weekdays.map((day) => format.dateTime(new Date(Date.UTC(2024, 0, 1 + WEEKDAYS.indexOf(day))), { weekday: "long", timeZone: "UTC" }))) : null
  const when = dayText && weekdays ? t("weekdaysInMonth", { weekdays, days: dayText }) : dayText ? t("monthDays", { days: dayText }) : weekdays ? t("weekdays", { weekdays }) : null
  const steps = { count: schedule.step_min ?? 0, minute: schedule.minute ?? "", start: schedule.minute === "00" ? "top" : "other" }
  const text = schedule.every === "minutes" ? (when ? t("stepsOn", { ...steps, when }) : t("steps", steps)) : schedule.every === "hour" ? (when ? t("hourlyOn", { when, minute: steps.minute }) : t("hourly", { minute: steps.minute })) : t("at", { when: when ?? t("everyDay"), times })
  if (schedule.randomized_delay_s === 0) return text
  const totalMinutes = Math.round(schedule.randomized_delay_s / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const delay =
    totalMinutes === 0
      ? format.number(schedule.randomized_delay_s, { style: "unit", unit: "second", unitDisplay: "short" })
      : [hours > 0 && format.number(hours, { style: "unit", unit: "hour", unitDisplay: "short" }), minutes > 0 && format.number(minutes, { style: "unit", unit: "minute", unitDisplay: "short" })].filter(Boolean).join(" ")
  return t("randomized", { text, delay })
}
