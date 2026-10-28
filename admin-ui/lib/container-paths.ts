import { UPLOAD_LIMIT_GIB } from "./upload-limits.mjs"

export { SERVER_REQUEST_TIMEOUT_MS, UPLOAD_LIMIT_GIB, UPLOAD_TIME_LIMIT_MS } from "./upload-limits.mjs"
export const UPLOAD_LIMIT_BYTES = UPLOAD_LIMIT_GIB * 1024 ** 3
export const UPLOAD_AREA = ".upload-staging"
export const FILES_ERROR_HEADER = "x-files-error"
const PATH_MAX_BYTES = 4096
const NAME_MAX_BYTES = 255

const byteLength = (value: string) => new TextEncoder().encode(value).length

export function isEntryName(value: string): boolean {
  return value !== "" && value !== "." && value !== ".." && !/[/\0]/.test(value) && byteLength(value) <= NAME_MAX_BYTES
}

export function isContainerPath(value: string): boolean {
  if (value === "/") return true
  return value.startsWith("/") && byteLength(value) <= PATH_MAX_BYTES && value.slice(1).split("/").every(isEntryName)
}

export function childPath(directory: string, name: string): string {
  return directory === "/" ? `/${name}` : `${directory}/${name}`
}

export function parentPath(path: string): string | null {
  if (path === "/") return null
  const cut = path.lastIndexOf("/")
  return cut === 0 ? "/" : path.slice(0, cut)
}

export function breadcrumbs(path: string): { name: string; path: string }[] {
  if (path === "/") return [{ name: "/", path: "/" }]
  return [{ name: "/", path: "/" }, ...path.slice(1).split("/").map((name, index, names) => ({ name, path: `/${names.slice(0, index + 1).join("/")}` }))]
}

export function downloadUrl(project: string, path: string): string {
  return `/api/files/${encodeURIComponent(project)}?path=${encodeURIComponent(path)}`
}

export function uploadUrl(project: string, directory: string, name: string): string {
  return `/api/files/${encodeURIComponent(project)}?directory=${encodeURIComponent(directory)}&name=${encodeURIComponent(name)}`
}
