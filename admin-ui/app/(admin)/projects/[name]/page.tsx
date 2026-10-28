import { randomUUID } from "node:crypto"
import { AlertTriangleIcon, ChevronLeftIcon } from "lucide-react"
import Link from "next/link"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { getWhen } from "@/lib/when-server"
import { startAgentLogin, startHappierPair } from "@/app/actions"
import { ActionButton } from "@/components/action-button"
import { AgentBrowserSection } from "@/components/agent-browser"
import { GitHubIcon, TailscaleIcon } from "@/components/brand-icons"
import { InstructionsEditor } from "@/components/instructions-editor"
import { JobList } from "@/components/job-list"
import { ProjectActions } from "@/components/project-actions"
import { ProjectTabs, ProjectTabsProvider } from "@/components/project-tabs"
import { ToolVersionsButton } from "@/components/tool-versions"
import { StatusIndicator } from "@/components/status-indicator"
import { TailscaleNameView } from "@/components/tailscale-name"
import { requireAdmin } from "@/lib/auth/guard"
import { BACKUP_SUMMARY_FILE, happierRelay, tailnetDomain } from "@/lib/site"
import { projectBackup, readBackupSummary } from "@/lib/backups"
import { ProjectBackupLine } from "@/components/backups"
import { CLI_LOGIN_KINDS, PREEMPTED_BY_DELETE } from "@/lib/jobs/registry"
import { deletionOf } from "@/lib/jobs/history"
import { jobPage } from "@/lib/jobs/paging"
import { jobs, projectJobs } from "@/lib/jobs/server"
import { incus } from "@/lib/server"
import { projectTab, type ProjectTab } from "@/lib/project-tabs"
import { isProjectName } from "@/lib/validation"
import { CLIS, INSTRUCTION_FILES, REPO_PATH_FILE, repoDirectory } from "@/lib/worker/commands"
import { cliConfig } from "@/lib/cli-config"
import { CliConnections, type CliRow } from "@/components/cli-connections"
import { agentStatus, browserStatus, getProject, happierReady, happierState, readRepoPath, readInstructionsVersion, remoteControlStatus, vncHost } from "@/lib/worker/projects"
import { RemoteControlSection } from "@/components/remote-control"
import { ProjectFiles } from "@/components/project-files"
import { Retained } from "@/components/retained"
import { settled } from "@/lib/settled"
import { ProjectScreen } from "@/components/project-screen"
import { SiteStatusReport } from "@/components/site-status-report"

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">
        {title}
        {note && <span className="font-normal text-muted-foreground/80"> · {note}</span>}
      </h2>
      {children}
    </section>
  )
}

type Unread = "stopped" | "notLoaded"

export default async function ProjectPage({ params, searchParams }: PageProps<"/projects/[name]">) {
  await requireAdmin()
  const [{ name }, { tab }] = await Promise.all([params, searchParams])
  if (!isProjectName(name)) notFound()
  const visible = projectTab(tab)
  const [t, when] = await Promise.all([getTranslations(), getWhen()])
  const [projectRead, historyRead] = await Promise.all([tailnetDomain().then((tailnet) => settled(getProject(incus(), name, tailnet))), settled(projectJobs(name))])
  const projectFailure = "error" in projectRead ? projectRead.error : null
  const project = "value" in projectRead ? projectRead.value : null
  const deletionRead = project === null && projectFailure === null && "value" in historyRead ? await settled(Promise.resolve(historyRead.value).then((history) => deletionOf(name, history))) : { value: null }
  const historyFailure = "error" in historyRead ? historyRead.error : "error" in deletionRead ? deletionRead.error : null
  const history = "value" in historyRead ? historyRead.value : []
  const deletion = "value" in deletionRead ? deletionRead.value : null
  if (projectFailure === null && historyFailure === null && !project && history.length === 0) notFound()
  const live = jobs.forProject(name)
  const busy = live.some((job) => job.state === "running")
  const deletable = live.every((job) => job.state !== "running" || PREEMPTED_BY_DELETE.has(job.kind))
  const deleting = live.some((job) => job.state === "running" && job.kind === "delete")
  const creating = live.some((job) => job.state === "running" && job.kind === "provision")
  const running = project?.status === "Running"
  const probe = <T,>(tabs: ProjectTab[], read: () => Promise<T>): Promise<T | Unread> => (!running ? Promise.resolve("stopped") : tabs.includes(visible) ? read() : Promise.resolve("notLoaded"))
  const [agents, claudeFile, codexFile, happier, remote, browser, repoPath, sessionRepo, relayFile, backups] = await Promise.all([
    probe(["connections"], () => agentStatus(incus(), name)),
    probe(["guidance"], () => settled(readInstructionsVersion(incus(), name, "claude"))),
    probe(["guidance"], () => settled(readInstructionsVersion(incus(), name, "codex"))),
    probe(["connections"], () => happierState(incus(), name)),
    probe(["connections"], () => remoteControlStatus(incus(), name)),
    probe(["overview", "screen"], () => browserStatus(incus(), name)),
    probe(["files"], () => settled(readRepoPath(incus(), name))),
    probe(["connections"], () => settled(readRepoPath(incus(), name))),
    visible === "connections" ? happierRelay() : null,
    visible === "overview" ? readBackupSummary(BACKUP_SUMMARY_FILE) : null,
  ])
  const cliRows =
    running && visible === "connections"
      ? CLIS.map((cli): CliRow => {
          const config = cli === "m365" || cli === "gws" ? cliConfig(cli) : null
          return { cli, missing: config && !config.ok ? { keys: config.missing.join(", "), command: config.command } : null }
        })
      : null
  const lastCliLogin = history.find((job) => CLI_LOGIN_KINDS.has(job.kind))
  const instructions = { claude: claudeFile, codex: codexFile }
  const lastPairing = history.find((job) => job.kind === "happierPair")
  const relay = relayFile && "relay" in relayFile ? relayFile.relay : null
  const repoDir = typeof repoPath !== "string" && "value" in repoPath ? repoPath.value : null
  const sessionDir = typeof happier !== "string" && typeof sessionRepo !== "string" && "value" in sessionRepo && relay && happierReady(happier, relay) ? sessionRepo.value : null
  const vnc = vncHost(project?.tailscale)
  const host = "host" in vnc ? vnc.host : null

  const readFailed = projectFailure !== null && (
    <p className="text-sm text-destructive wrap-anywhere" data-testid="project-read-error">
      {t("project.readFailed", { message: projectFailure })}
    </p>
  )
  const stopped = readFailed || <p className="text-sm text-muted-foreground">{t("project.stopped")}</p>
  const notLoaded = (
    <p className="text-sm text-muted-foreground" data-testid="panel-not-loaded">
      {t("project.notLoaded")}
    </p>
  )
  const unread = (state: Unread) => (state === "notLoaded" ? notLoaded : stopped)
  const historyFailed = historyFailure !== null && (
    <p role="status" className="text-sm text-destructive wrap-anywhere" data-testid="history-read-error">
      {t("project.historyFailed", { message: historyFailure })}
    </p>
  )
  const operations = (
    <Section title={t("jobs.title")} note={t("jobs.order")}>
      <Retained notice={historyFailed}>{historyFailure !== null ? null : history.length === 0 ? <p className="text-sm text-muted-foreground">{t("jobs.none")}</p> : <JobList project={name} first={jobPage(history, null)} />}</Retained>
    </Section>
  )

  return (
    <ProjectTabsProvider initial={projectTab(tab)}>
      <SiteStatusReport />
      <div className="flex flex-col gap-1">
        <Link href="/" className="inline-flex w-fit items-center gap-0.5 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          <ChevronLeftIcon aria-hidden className="size-3.5" />
          {t("project.back")}
        </Link>
        <div className="flex items-start gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1" data-testid="project-title">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="font-mono text-lg font-semibold tracking-tight wrap-anywhere">{name}</h1>
              {projectFailure === null && <StatusIndicator status={deleting ? "Deleting" : (project?.status ?? (creating ? "Creating" : deletion ? "Deleted" : "Missing"))} />}
              {running && <ToolVersionsButton project={name} />}
            </div>
            {project ? (
              <p className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 font-mono text-xs text-muted-foreground">
                <span className="inline-flex min-w-0 items-start gap-1.5 wrap-anywhere" data-testid="project-header-repo">
                  <GitHubIcon className="mt-px size-3.5 shrink-0" />
                  <span className="sr-only">{t("project.repo")} </span>
                  {project.repo}
                </span>
                <span className="inline-flex min-w-0 items-start gap-1.5 wrap-anywhere" data-testid="project-header-tailscale">
                  <TailscaleIcon className="mt-px size-3.5 shrink-0" />
                  <span className="sr-only">{t("project.tailscale")} </span>
                  <TailscaleNameView tailscale={project.tailscale} />
                </span>
              </p>
            ) : projectFailure !== null ? (
              <p className="text-xs text-destructive wrap-anywhere" role="alert" data-testid="project-header-error">
                {t("project.readFailed", { message: projectFailure })}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">{deleting ? t("project.deleting") : creating ? t("project.creating") : deletion ? t("project.deleted", { date: when(deletion.deletedAt, "long") }) : t("project.missing")}</p>
            )}
          </div>
          {project && <ProjectActions project={name} running={running} busy={busy} deletable={deletable} />}
        </div>
      </div>

      {project || projectFailure !== null ? (
        <>
          <ProjectTabs
            busy={busy}
            panels={{
              overview: (
                <>
                  <Section title={t("backups.project.title")}>
                    {backups === null ? (
                      notLoaded
                    ) : "error" in backups ? (
                      <p className="text-sm text-destructive" data-testid="project-backup-error">
                        {backups.error === "missing" ? t("backups.missing", { path: BACKUP_SUMMARY_FILE }) : t("backups.unreadable", { path: BACKUP_SUMMARY_FILE, detail: backups.detail ?? "" })}
                      </p>
                    ) : (
                      <ProjectBackupLine backup={projectBackup(backups.summary, name)} />
                    )}
                  </Section>
                  <Section title={t("browser.title")}>{typeof browser === "string" ? unread(browser) : <AgentBrowserSection project={name} status={browser} host={host} busy={busy} />}</Section>
                </>
              ),
              guidance: (["claude", "codex"] as const).map((agent) => {
                const file = instructions[agent]
                return (
                  <Section key={agent} title={t(`instructions.${agent}Title`)}>
                    <Retained
                      loading={file === "notLoaded"}
                      notice={
                        typeof file === "string" ? (
                          unread(file)
                        ) : "error" in file ? (
                          <p role="status" className="text-sm text-destructive wrap-anywhere" data-testid={`instructions-${agent}-unreadable`}>
                            {t("instructions.unreadable", { message: file.error })}
                          </p>
                        ) : null
                      }
                    >
                      {typeof file !== "string" && "value" in file ? <InstructionsEditor project={name} agent={agent} version={file.value} read={randomUUID()} path={INSTRUCTION_FILES[agent]} /> : null}
                    </Retained>
                  </Section>
                )
              }),
              connections: (
                <>
                  <Section title={t("agents.title")}>
                    {typeof agents === "string" ? (
                      unread(agents)
                    ) : (
                      <ul className="divide-y rounded-xl border">
                        {(["claude", "codex"] as const).map((agent) => {
                          const state = agents[agent]
                          return (
                            <li key={agent} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid={`agent-${agent}`}>
                              <span className="text-sm font-medium">{t(`agents.${agent}`)}</span>
                              {typeof state === "boolean" ? (
                                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-state={state ? "in" : "out"}>
                                  {!state && <AlertTriangleIcon aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />}
                                  {state ? t("agents.loggedIn") : t("agents.loggedOut")}
                                </span>
                              ) : (
                                <span className="text-xs text-destructive" data-state="error">
                                  {t("agents.error", { message: state.error })}
                                </span>
                              )}
                              <span className="ml-auto flex items-center gap-2">
                                <ActionButton action={startAgentLogin.bind(null, name, agent)} disabled={busy} variant={state === false ? "default" : "outline"}>
                                  {state === true ? t("agents.reconnect") : t("agents.login")}
                                </ActionButton>
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </Section>

                  <Section title={t("happier.title")}>
                    {typeof happier === "string" ? (
                      unread(happier)
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2" data-testid="happier">
                        {relayFile === null ? null : "error" in relayFile ? (
                          <span className="text-xs text-destructive" data-state="error">
                            {t("errors.relayUnreadable")} <span className="font-mono">{relayFile.error}</span>
                          </span>
                        ) : "error" in happier ? (
                          <span className="text-xs text-destructive" data-state="error">
                            {t("happier.error", { message: happier.error })}
                          </span>
                        ) : (
                          relay && (
                            <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground" data-state={happierReady(happier, relay) ? "ready" : "not-ready"}>
                              {!happierReady(happier, relay) && <AlertTriangleIcon aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />}
                              {happier.authenticated ? t("happier.paired") : t("happier.notPaired")} · {happier.active ? t("happier.daemonActive") : happier.installed ? t("happier.daemonInactive") : t("happier.daemonMissing")}
                              {happier.relay !== relay && <span className="text-amber-700 dark:text-amber-400"> · {t("happier.relayMismatch", { actual: happier.relay, expected: relay })}</span>}
                              {happier.active && happier.daemonRelay !== relay && <span className="text-amber-700 dark:text-amber-400"> · {t("happier.daemonRelayMismatch", { expected: relay })}</span>}
                            </span>
                          )
                        )}
                        {typeof sessionRepo !== "string" && "error" in sessionRepo && (
                          <p role="status" className="basis-full text-xs text-destructive wrap-anywhere" data-testid="happier-repo-unreadable">
                            {t("happier.repoUnreadable", { path: REPO_PATH_FILE, message: sessionRepo.error })}
                          </p>
                        )}
                        {sessionDir && (
                          <p className="basis-full text-xs" data-testid="happier-session-dir">
                            {t.rich("happier.sessionDir", { path: sessionDir, code: (chunks) => <code className="font-mono">{chunks}</code> })}
                          </p>
                        )}
                        <span className="ml-auto">
                          <ActionButton action={startHappierPair.bind(null, name)} disabled={busy}>
                            {lastPairing && lastPairing.state !== "done" && lastPairing.state !== "running" ? t("happier.newLink") : t("happier.pair")}
                          </ActionButton>
                        </span>
                      </div>
                    )}
                  </Section>

                  <Section title={t("remoteControl.title")}>{typeof remote === "string" || !project ? unread(typeof remote === "string" ? remote : "stopped") : <RemoteControlSection project={name} status={remote} directory={repoDirectory(project.repo)} busy={busy} />}</Section>

                  <Section title={t("clis.title")}>{!running || !project ? stopped : cliRows === null ? notLoaded : <CliConnections project={name} repo={project.repo} rows={cliRows} busy={busy} refreshKey={lastCliLogin ? `${lastCliLogin.id}:${lastCliLogin.state}` : ""} />}</Section>
                </>
              ),
              screen: typeof browser === "string" ? unread(browser) : <ProjectScreen project={name} status={browser} vnc={vnc} busy={busy} />,
              files: (
                <Retained
                  loading={repoPath === "notLoaded"}
                  notice={
                    typeof repoPath === "string" ? (
                      unread(repoPath)
                    ) : "error" in repoPath ? (
                      <p role="status" className="text-sm text-destructive wrap-anywhere" data-testid="files-unavailable">
                        {t("files.repoUnreadable", { path: REPO_PATH_FILE, message: repoPath.error })}
                      </p>
                    ) : (
                      <p role="status" className="text-sm text-destructive wrap-anywhere" data-testid="files-unavailable">
                        {t("files.repoMissing", { path: REPO_PATH_FILE })}
                      </p>
                    )
                  }
                >
                  {repoDir === null ? null : <ProjectFiles project={name} start={repoDir} />}
                </Retained>
              ),
              operations
            }}
          />
        </>
      ) : (
        operations
      )}
    </ProjectTabsProvider>
  )
}
