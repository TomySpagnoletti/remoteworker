"use client"

import { ChevronRightIcon, CircleAlertIcon, CornerLeftUpIcon, DownloadIcon, FileIcon, FileSymlinkIcon, FolderIcon, FolderSymlinkIcon, RefreshCwIcon, UploadIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useWhen } from "@/lib/when"
import { useEffect, useEffectEvent, useRef, useState, useTransition } from "react"
import { listProjectFiles, type ActionFailure } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useLeaveGuard } from "@/components/leave-guard"
import { useStale } from "@/components/retained"
import { breadcrumbs, downloadUrl, FILES_ERROR_HEADER, parentPath, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_GIB, UPLOAD_TIME_LIMIT_MS, uploadUrl } from "@/lib/container-paths"
import type { DirectoryListing, FileEntry } from "@/lib/container-files"
import { formatBytes } from "@/lib/format"
import { errorMessage } from "@/lib/settled"

type Upload = { name: string; loaded: number; total: number }

type TransferFailure = { name: string; result: ActionFailure } | { name: string; status: number } | { name: string; timedOut: true }

const UPLOAD_MINUTES = UPLOAD_TIME_LIMIT_MS / 60_000

function send(url: string, file: File, progress: (loaded: number) => void): Promise<{ status: number; body: unknown } | "timedOut"> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest()
    request.open("POST", url)
    request.responseType = "json"
    request.upload.onprogress = (event) => progress(event.loaded)
    request.onload = () => resolve({ status: request.status, body: request.response })
    request.onerror = () => resolve({ status: 0, body: null })
    request.timeout = UPLOAD_TIME_LIMIT_MS
    request.ontimeout = () => resolve("timedOut")
    request.send(file)
  })
}

const isFailure = (body: unknown): body is ActionFailure => typeof body === "object" && body !== null && (body as ActionFailure).ok === false && typeof (body as ActionFailure).error === "string"

export function ProjectFiles({ project, start }: { project: string; start: string }) {
  const t = useTranslations("files")
  const format = useFormatter()
  const at = useWhen()
  const [path, setPath] = useState(start)
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [failure, setFailure] = useState<ActionFailure | null>(null)
  const [pending, startTransition] = useTransition()
  const [upload, setUpload] = useState<Upload | null>(null)
  const [transferFailure, setTransferFailure] = useState<TransferFailure | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const stale = useStale()
  const busy = pending || upload !== null || stale
  useLeaveGuard(upload !== null)

  const load = (target: string) =>
    startTransition(async () => {
      const result = await listProjectFiles(project, target)
      setListing(result.ok ? result.listing : null)
      setFailure(result.ok ? null : result)
    })

  const browse = (target: string) => {
    setPath(target)
    setTransferFailure(null)
    load(target)
  }

  const loadStart = useEffectEvent(() => load(start))
  useEffect(() => loadStart(), [])

  const download = async (entry: FileEntry, target: string) => {
    setTransferFailure(null)
    const url = downloadUrl(project, target)
    let check: Response
    try {
      check = await fetch(url, { method: "HEAD", cache: "no-store" })
    } catch (error) {
      setTransferFailure({ name: entry.name, result: { ok: false, error: "requestFailed", detail: errorMessage(error) } })
      return
    }
    if (!check.ok) {
      const code = check.headers.get(FILES_ERROR_HEADER)
      setTransferFailure(code ? { name: entry.name, result: { ok: false, error: code as ActionFailure["error"], detail: entry.path } } : { name: entry.name, status: check.status })
      return
    }
    const link = document.createElement("a")
    link.href = url
    link.download = ""
    link.click()
  }

  const uploadFiles = async (files: File[]) => {
    if (!listing || listing.path !== path || pending) return
    const directory = listing.path
    const taken = new Set(listing.entries.map((entry) => entry.name))
    setTransferFailure(null)
    for (const file of files) {
      if (file.size > UPLOAD_LIMIT_BYTES) return setTransferFailure({ name: file.name, result: { ok: false, error: "uploadTooLarge", detail: file.name } })
      if (taken.has(file.name)) return setTransferFailure({ name: file.name, result: { ok: false, error: "fileExists", detail: file.name } })
      setUpload({ name: file.name, loaded: 0, total: file.size })
      const sent = await send(uploadUrl(project, directory, file.name), file, (loaded) => setUpload({ name: file.name, loaded, total: file.size }))
      setUpload(null)
      if (sent === "timedOut") {
        setTransferFailure({ name: file.name, timedOut: true })
        load(directory)
        return
      }
      const { status, body } = sent
      if (status !== 200 || !(typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true)) {
        setTransferFailure(isFailure(body) ? { name: file.name, result: { ...body, detail: body.detail ?? file.name } } : { name: file.name, status })
        load(directory)
        return
      }
      taken.add(file.name)
    }
    load(directory)
  }

  const parent = parentPath(path)
  const when = (iso: string) => at(iso, "short")

  return (
    <div className="flex flex-col gap-3" data-testid="files">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <nav aria-label={t("path")} className="w-full min-w-0 sm:w-auto sm:flex-1" data-testid="files-path" data-path={path}>
          <ol className="flex flex-wrap items-center font-mono text-xs text-muted-foreground">
            {breadcrumbs(path).map((crumb, index) => (
              <li key={crumb.path} className="flex min-w-0 items-center">
                {index > 0 && <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/50" />}
                <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => browse(crumb.path)} aria-current={crumb.path === path ? "location" : undefined} className="max-w-full min-w-0 shrink px-1 font-normal text-muted-foreground hover:text-foreground aria-[current=location]:text-foreground">
                  <span className="truncate">{crumb.name}</span>
                </Button>
              </li>
            ))}
          </ol>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" size="icon-sm" disabled={busy} onClick={() => browse(path)} aria-label={t("reload")} title={t("reload")}>
            {pending ? <Spinner /> : <RefreshCwIcon />}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy || listing === null} onClick={() => picker.current?.click()}>
            <UploadIcon data-icon="inline-start" />
            {t("upload")}
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            data-testid="files-upload-input"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ""
              void uploadFiles(files)
            }}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t("uploadNote", { size: UPLOAD_LIMIT_GIB, minutes: UPLOAD_MINUTES })}</p>

      {upload && (
        <div className="flex flex-col gap-1" data-testid="files-uploading">
          <p className="text-xs text-muted-foreground">{t("uploading", { name: upload.name, loaded: formatBytes(format, upload.loaded), total: formatBytes(format, upload.total) })}</p>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={upload.total} aria-valuenow={upload.loaded} aria-label={upload.name}>
            <div className="h-full bg-primary transition-[width]" style={{ width: `${upload.total === 0 ? 100 : (upload.loaded / upload.total) * 100}%` }} />
          </div>
        </div>
      )}
      {transferFailure &&
        ("result" in transferFailure ? (
          <ActionErrorAlert result={transferFailure.result} />
        ) : (
          <Alert variant="destructive" role="alert">
            <CircleAlertIcon />
            <AlertDescription>{"timedOut" in transferFailure ? t("timeout", { name: transferFailure.name, minutes: UPLOAD_MINUTES }) : transferFailure.status === 0 ? t("interrupted", { name: transferFailure.name }) : t("httpError", { name: transferFailure.name, status: transferFailure.status })}</AlertDescription>
          </Alert>
        ))}
      <ActionErrorAlert result={failure} />

      <div className="max-h-[70dvh] overflow-auto rounded-xl border" aria-busy={pending}>
        <table className="w-full table-fixed text-sm" data-testid="files-list">
          <thead className="sticky top-0 bg-background text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 text-left font-medium">{t("name")}</th>
              <th className="w-24 px-3 py-2 text-right font-medium">{t("size")}</th>
              <th className="hidden w-36 px-3 py-2 text-right font-medium sm:table-cell">{t("modified")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {parent !== null && (
              <tr>
                <td className="p-0">
                  <button type="button" disabled={busy} onClick={() => browse(parent)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50" data-testid="files-parent">
                    <CornerLeftUpIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    {t("parent")}
                  </button>
                </td>
                <td />
                <td className="hidden sm:table-cell" />
              </tr>
            )}
            {((listing === null && pending) || listing?.entries.length === 0) && (
              <tr>
                <td className="px-3 py-4 text-xs text-muted-foreground">{listing === null ? t("loading") : t("empty")}</td>
                <td />
                <td className="hidden sm:table-cell" />
              </tr>
            )}
            {listing?.entries.map((entry) => (
              <EntryRow key={entry.path} entry={entry} busy={busy} onOpen={browse} onDownload={download} size={entry.size === null ? "" : formatBytes(format, entry.size)} modified={when(entry.modified)} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function EntryRow({ entry, busy, size, modified, onOpen, onDownload }: { entry: FileEntry; busy: boolean; size: string; modified: string; onOpen: (path: string) => void; onDownload: (entry: FileEntry, path: string) => void }) {
  const t = useTranslations("files")
  const kind = entry.type === "symlink" ? entry.target?.type : entry.type
  const target = entry.target?.path ?? entry.path
  const Icon = entry.type === "symlink" ? (kind === "directory" ? FolderSymlinkIcon : FileSymlinkIcon) : kind === "directory" ? FolderIcon : FileIcon
  const label = (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="max-w-[70%] min-w-0 shrink-0 truncate">{entry.name}</span>
      {(entry.target?.type === "missing" || entry.target?.type === "cycle") && <span className="shrink-0 text-xs text-destructive">{t(entry.target.type === "missing" ? "missingTarget" : "linkCycle")}</span>}
      {entry.target && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">→ {entry.target.path}</span>}
    </>
  )
  const cell = "flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none"
  return (
    <tr data-testid={`file-${entry.name}`} data-type={entry.type} data-target={entry.target?.type}>
      <td className="p-0" title={entry.name}>
        {kind === "directory" ? (
          <button type="button" disabled={busy} onClick={() => onOpen(target)} className={`${cell} hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50`}>
            {label}
          </button>
        ) : kind === "file" ? (
          <button type="button" disabled={busy} onClick={() => onDownload(entry, target)} aria-label={t("download", { name: entry.name })} className={`group ${cell} hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50`}>
            {label}
            <DownloadIcon aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
          </button>
        ) : (
          <span className={cell}>{label}</span>
        )}
      </td>
      <td className="px-3 py-1.5 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{size}</td>
      <td className="hidden px-3 py-1.5 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:table-cell">{modified}</td>
    </tr>
  )
}
