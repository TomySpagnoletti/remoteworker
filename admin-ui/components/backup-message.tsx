import { useFormatter, useTranslations } from "next-intl"
import { BACKUP_MESSAGES, type BackupArg, type BackupMessage } from "@/lib/backups"
import { formatBytes, formatDuration } from "@/lib/format"
import { cn } from "@/lib/utils"

type Translate = ReturnType<typeof useTranslations<"backups">>
type Format = ReturnType<typeof useFormatter>

function ownKnown(message: BackupMessage): boolean {
  if (!Object.hasOwn(BACKUP_MESSAGES, message.code)) return false
  const names = BACKUP_MESSAGES[message.code]
  const given = Object.keys(message.args)
  return given.length === names.length && given.every((name) => names.includes(name))
}

export function knownMessage(message: BackupMessage): boolean {
  return ownKnown(message) && (!Object.hasOwn(message.args, "causes") || (message.args.causes as BackupMessage[]).every(knownMessage))
}

function argValue(name: string, arg: BackupArg, t: Translate, format: Format): string | number {
  if (typeof arg === "number") return name.endsWith("_bytes") ? formatBytes(format, arg) : name === "seconds" ? formatDuration(format, arg) : arg
  if (typeof arg === "string") return arg
  if (name === "causes") return (arg as BackupMessage[]).map((cause) => backupMessageText(cause, t, format)).join(", ")
  return (arg as (string | null)[]).map((item) => item ?? t("unknownRun")).join(", ")
}

function baseText(message: BackupMessage, t: Translate, format: Format): string {
  if (!ownKnown(message)) return t("unknownMessage", { code: message.code, args: JSON.stringify(message.args) })
  const values = Object.fromEntries(Object.entries(message.args).map(([name, arg]) => [name, argValue(name, arg, t, format)]))
  return t(`message.${message.code}` as "message.export_failed", values)
}

export function backupMessageText(message: BackupMessage, t: Translate, format: Format): string {
  const text = baseText(message, t, format)
  return message.diagnostic === null ? text : t.markup("withDiagnostic", { text, diagnostic: message.diagnostic, code: (chunks) => chunks })
}

export function BackupMessageText({ message }: { message: BackupMessage }) {
  const t = useTranslations("backups")
  const format = useFormatter()
  const text = baseText(message, t, format)
  return (
    <span className={cn(!knownMessage(message) && "text-destructive")} data-code={message.code}>
      {message.diagnostic === null ? text : t.rich("withDiagnostic", { text, diagnostic: message.diagnostic, code: (chunks) => <code className="font-mono wrap-anywhere">{chunks}</code> })}
    </span>
  )
}
