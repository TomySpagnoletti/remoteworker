export const PROJECT_TABS = ["overview", "guidance", "connections", "screen", "files", "operations"] as const

export type ProjectTab = (typeof PROJECT_TABS)[number]

export const KEPT_MOUNTED: ReadonlySet<ProjectTab> = new Set(["guidance", "files", "operations"])

export function projectTab(value: string | string[] | undefined): ProjectTab {
  return PROJECT_TABS.find((tab) => tab === value) ?? PROJECT_TABS[0]
}
