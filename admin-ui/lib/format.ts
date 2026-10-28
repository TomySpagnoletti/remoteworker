const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const

type NumberFormatter = { number(value: number, options: { style: "unit"; unit: string; unitDisplay: "short" | "narrow"; maximumFractionDigits: number }): string }

export function formatBytes(format: NumberFormatter, bytes: number): string {
  let value = bytes
  let index = 0
  while (value >= 1000 && index < UNITS.length - 1) {
    value /= 1000
    index += 1
  }
  return format.number(value, { style: "unit", unit: UNITS[index], unitDisplay: "short", maximumFractionDigits: 1 })
}

export function formatDuration(format: NumberFormatter, seconds: number): string {
  const parts = [
    ["hour", Math.floor(seconds / 3600)],
    ["minute", Math.floor(seconds / 60) % 60],
    ["second", seconds % 60],
  ] as const
  const shown = parts.filter(([, value]) => value > 0)
  return (shown.length > 0 ? shown : [parts[2]]).map(([unit, value]) => format.number(value, { style: "unit", unit, unitDisplay: "narrow", maximumFractionDigits: 0 })).join(" ")
}
