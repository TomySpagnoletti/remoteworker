<p align="center"><em>The commit history before the first public release was squashed into a single commit for confidentiality reasons; <a href="CHANGELOG.md">CHANGELOG.md</a> keeps the full record.</em></p>

<p align="center">
  <img src="admin-ui/app/icon.svg" width="128" height="128" alt="RemoteWorker icon">
</p>

<h1 align="center">RemoteWorker</h1>

<p align="center">
  <strong>A self-hosted workstation for coding agents: one isolated container per project for Claude Code and Codex, on your own dedicated server, reachable only through your tailnet.</strong><br>
  Runbooks, host scripts and an admin UI · MIT · <a href="SECURITY.md">Security</a> · <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/project-page-dark.png">
    <img src="docs/assets/project-page.png" width="900" alt="Project page of the admin UI: header with state, repository and Tailscale name, the Overview tab with the project backup and the agent browser">
  </picture>
</p>

## What it is

RemoteWorker turns a dedicated server into the place where your Claude Code and Codex sessions run, one Incus system container per project. The client machine (a Mac: iOS simulator, Homebrew) is only an SSH client over Tailscale; the agents keep working when it sleeps, and the mobile device follows them through Happier.

Why: an agent that runs for hours needs a machine that stays on, a full development environment, and a boundary. Here each project gets its own Ubuntu container with Docker, its own Tailscale node and its own credentials, so an agent working on one repository reaches neither the other projects nor the host. Everything is rebuilt from runbooks executed command by command and kept current by scheduled updates.

The deliverable is documentation: one runbook per topic in [docs/](docs), executed command by command, plus the scripts for the mechanisms that live on the server ([scripts/](scripts)) and the admin UI ([admin-ui/](admin-ui)). There is no script that builds the whole system.

## Features

- One container per project, created from a neutralized `template` image: Ubuntu 24.04, user `dev`, native Docker Engine, Node 24, Claude Code, Codex, Happier, Bun, Go, Rust, Deno, uv, PHP, Java, PostgreSQL, Redis and MySQL clients, Playwright system dependencies, an agent browser (Google Chrome) with a VNC screen.
- Admin UI (Next.js, French and English, light and dark): project list, creation from a GitHub repository with a per-project token, project page with the tabs Overview, Guidance (global `CLAUDE.md` and `AGENTS.md`), Connections (Claude Code, Codex, Happier pairing, Remote Control, gh, Vercel, Supabase, Microsoft 365, Google Workspace, TWG), Screen (interactive noVNC), Files (browse, download, upload) and Operations; Backups and Automations pages.
- Automatic updates on the 1st and the 15th of each month: the `worker-refresh` run checks the integrity of the host's security settings, resolves releases once on the host, verifies signatures, updates `template`, `admin` and every idle project, republishes the template image and reports by mail.
- Observability in the `admin` container: SigNoz (metrics, logs, traces of the host, the containers and the agents, dashboards and mail alerts), Langfuse (agent traces labeled by project), with secrets redacted at the OTLP ingress.
- Happier relay in `admin`, so the mobile device and the desktop app drive the agents' sessions over the tailnet.
- Encrypted off-server backups with restic to a Storage Box: nightly configuration, weekly full export of each instance, restore and full rebuild after loss of the server.
- Project lifecycle: export encrypted with age and revert to a snapshot from the host ([project.md](docs/project.md)); deletion from the UI, which also removes the project's Tailscale node and its SigNoz data.
- Mobile projects: Expo, Metro in the container, the client machine's iOS simulator, EAS builds in the cloud.
- The `worker` CLI (`rw` for short) in each container: the only way for the host scripts and the UI to update, check or query a container's agents, tools and browser.

## Architecture

- Host: Debian 13, Incus on a LUKS-encrypted btrfs pool (manual unlock after each reboot, passphrase in the team's 1Password vault), Tailscale, nftables. No work session on the host, control plane: only Incus and its operation.
- Planes: the host (Incus) is the control plane, the `admin` container the management plane (admin UI, observability, Happier relay).
- Project container: Ubuntu 24.04, user `dev` with passwordless sudo and the `docker` group (root in its own container, whose boundary protects the rest; `admin` has no `dev`), native Docker Engine, its own Tailscale node (`<project-prefix><project>`, kept in the instance's `user.tailscale-hostname`, tag `tag:worker`), sshd with SFTP. Claude Code desktop connects to `dev@<Tailscale name>` and installs its engine itself under `~/.claude/remote/`.
- `template` = template container in the Incus project `default`, never used for work. New project = `template` image (`incus --project projects launch template <project> -p default -p project`), never from the `template` container directly. `template` and the image are refreshed automatically twice a month, like idle project containers ([host.md](docs/host.md) section 10).
- Source of truth for the code: GitHub; for the `.env` files: the client machine, which pushes them by scp. A project container, created from the `template` image, is the source of neither.
- Mobile: Expo projects. Metro runs in the container (8081 over the tailnet), the client machine's iOS simulator connects to it, EAS Build compiles in the cloud. No remote Mac.
- Only Node 24 in each container, no per-repo version choice ([template.md](docs/template.md) section 3); packages per the project's lockfile. `PATH` of `dev` for every kind of shell and unit: [template.md](docs/template.md) section 3.

## Security model

- Public surface of the host: UDP 41641 (Tailscale WireGuard), ICMP echo requests and ICMPv6 neighbor discovery only ([host.md](docs/host.md) section 6). Neither UFW (conflict with the Incus table) nor fail2ban. Hetzner Robot firewall (stateless) as a second barrier in front of nftables.
- Access only through the tailnet, ACL as deny-by-default `grants`, source = group `group:admins` (the administrator's Tailscale login, devices approved in the console), grants in [tailnet.md](docs/tailnet.md). Only one connection initiated by a worker is granted: to the Tailscale service of the Happier relay (`<service-happier>`); the containers keep their Internet egress. Funnel absent from the policy.
- Unprivileged containers with distinct UID ranges, `security.port_isolation` + IPv4 anti-spoofing + `drop` of bridge-to-bridge forwarding: a project reaches neither the other projects (directly or through the gateway) nor the host, except the bridge's DNS and DHCP. The kernel stays shared: accepted residual risk, contained by the sysctls and the updates. A project sees the host's hardware and kernel identity (DMI, kernel, CPU, root UUID in `/proc/cmdline`); nothing is masked, `raw.lxc` being forbidden in `projects`.
- Project telemetry is trusted as sent: the `admin` ingress (3000, 4317, 4318) has no per-project authentication, holds the only Langfuse key (none in `template` or in any project container) and sets it on every trace it forwards, whatever `Authorization` the client sends, and the project label comes from the container's hostname, which `dev` can change; a compromised project can inject, forge another project's or flood telemetry, never read or delete it.
- Accepted break of project isolation: one Happier account pairs every project, so a compromised project can drive the other paired projects through the relay (account-routed `bash` and `spawn-happy-session` RPCs) and read their sessions and connected-service tokens ([project.md](docs/project.md), Happier).
- Accepted risk: the reusable, pre-approved Tailscale auth key (`tag:worker`) is streamed into each new project container at its creation, on the standard input of `tailscale up`; a container compromised then can capture it and join further `tag:worker` nodes until it expires ([tailnet.md](docs/tailnet.md)).
- Accepted risk: the host's read-only GitHub token reaches the root `worker update` of every project (standard input), so a compromised project can capture it; it reads public data only, quota abuse is the worst case ([template.md](docs/template.md) section 3c).
- sshd with keys only everywhere, root forbidden in the containers. Incus API on the bridge IP (10.10.0.1:8443), reachable by `admin` only, certificate restricted to the `projects` project.
- 2FA mandatory on the Tailscale and Hetzner accounts (rescue, KVM, reinstallation). LUKS pool against reading the disks via rescue.
- Vendor data collection turned off wherever a setting allows it without breaking a feature, each choice and its reason in [tracking.md](docs/tracking.md).

## Requirements

- A dedicated server with two NVMe disks at Hetzner: the runbooks use its rescue system and `installimage`, the Robot firewall and a Storage Box for the backups.
- Sizing the runbooks assume: 128 GB of memory (host 8 GB, `admin` 16 GiB, four projects at 26 GiB) and two NVMe disks of about 1.9 TB each in RAID 0 (3 TiB for the projects); on a smaller server, lower the memory of the `project` profile and the `limits.memory`, `limits.instances` and `limits.disk` of the `projects` project together ([host.md](docs/host.md) section 5). An x86-64 CPU with AVX2 (Bun's release build).
- A Tailscale account (the tailnet), with 2FA.
- A GitHub account; one token per project.
- A domain verified at Resend for the mail alerts.
- A 1Password vault for the team's secrets.
- A client machine running macOS with Homebrew; Xcode and its iOS simulator for Expo projects.
- Optionally a mobile device with the Tailscale and Happier apps.

## Client machine and mobile device

Client machine (macOS with Homebrew), before the host ([host.md](docs/host.md) section 1 uploads the public key to Robot):
```bash
ssh-keygen -t ed25519 -f ~/.ssh/<ssh-key>
brew install rsync age eas-cli
git clone <repository>
```
Every delivery is extracted from a `v<version>` tag of this clone (`git fetch --tags` first). rsync 3 or later for the UI deployment ([admin.md](docs/admin.md) section 11: the macOS openrsync ignores the filters), age for the project exports ([project.md](docs/project.md), Export), EAS CLI for `eas build:run` of Expo projects, with Xcode and its iOS simulator ([project.md](docs/project.md), Expo project). Claude Code desktop: one SSH environment per project ([project.md](docs/project.md), Create).
`~/.ssh/config` of the client machine, `HostName` reachable once the host is in the tailnet ([host.md](docs/host.md) section 3), then one `Host <Tailscale name>` block per project ([project.md](docs/project.md), Create):
```
Host remoteworker
  HostName <host-tailnet-node>
  User root
  IdentityFile ~/.ssh/<ssh-key>
  IdentitiesOnly yes
```
Tailscale app on the client machine and on the mobile device, signed in with `<admin-email>`, each device approved in the console ([tailnet.md](docs/tailnet.md), Operations); the client machine before its first SSH session to the host over the tailnet ([host.md](docs/host.md) section 3). Happier app on the mobile device, server `https://<service-happier>.<tailnet>.ts.net` and first account at [admin.md](docs/admin.md) section 8; the desktop app of the client machine joins that account from the mobile device.

## Getting started

Rebuild order: client machine and mobile device (section above), tailnet, host, `template` (sections 1 to 3, the collector included in section 2, then the first neutralization, section 4, which creates `current` and the image), `admin` cloned from `template/current`, then the first full `worker-refresh` run started by hand ([template.md](docs/template.md) sections 3b and 5: `worker-refresh` neutralizes, rotates and republishes; never by recreating `current` or the alias by hand).
Acceptance test of a rebuild: the last line of that first full run's status (`ssh remoteworker cat /var/lib/worker-refresh/status`) is its `run` line ending `COMPLETE`, with no `REBOOT NEEDED` or `ACTION NEEDED` line; its final checks include the `template` alias. Only then the `worker-refresh` timers ([host.md](docs/host.md) section 10), the backups ([backup.md](docs/backup.md) sections 1 to 3) and the first project ([project.md](docs/project.md)).
After loss of the server, the order of [backup.md](docs/backup.md) section 5 replaces this one: the containers come back from the backups.

0. [AGENTS.md](AGENTS.md): working rules for the agents.
1. [tailnet.md](docs/tailnet.md): Tailscale setup (DNS, policy, auth key, OAuth client).
2. [host.md](docs/host.md): host installation.
3. [template.md](docs/template.md): building the template container.
4. [project.md](docs/project.md): lifecycle of a project.
5. [admin.md](docs/admin.md): `admin` container, management plane (administration, observability).
6. [backup.md](docs/backup.md): restic backups to the Storage Box, restore and full rebuild after loss of the server.
7. [cleanup.md](docs/cleanup.md): regular cleanup and cleanup after each test series, with its checks.
8. [tracking.md](docs/tracking.md): vendor data collection turned off or kept, with the reason for each choice.
9. [scripts/](scripts): mechanisms that live on the host, including automatic updates ([host.md](docs/host.md) section 10) and backups ([backup.md](docs/backup.md) section 3).

Product version: [VERSION](VERSION) (SemVer, rule in [AGENTS.md](AGENTS.md)), shown by the UI and by `worker --version` in each container. In `template`, each project and `admin`, the container CLI is called `worker` or, shorter, `rw` (same command, link set by the CLI itself, [template.md](docs/template.md) section 3c). Changes per version: [CHANGELOG.md](CHANGELOG.md).

## Installation-specific values

The runbooks cite these placeholders between angle brackets instead of the values of a given installation. Any other site-specific value lives in `/etc/worker/site.env` ([host.md](docs/host.md) section 9b). Command parameters (`<version>`, `<project>`, `<path>`, `<snapshot>`…) are not installation values: each is defined where its command is.

| Placeholder | Meaning | Where to find it | Where the system keeps it |
|---|---|---|---|
| `<admin-email>` | the administrator's Tailscale login (email address), recipient of the alerts | Tailscale console (Users) | `ALERT_TO` of `site.env`; `ADMIN_TAILSCALE_LOGIN` of the UI's `.env.local` ([admin.md](docs/admin.md) section 11); `group:admins` of the Tailscale policy; `SIGNOZ_ADMIN_EMAIL` of `/opt/worker/signoz/.env` of `admin`, SigNoz login ([admin.md](docs/admin.md) section 2); `LANGFUSE_ADMIN_EMAIL` of `/opt/worker/langfuse/.env` of `admin` ([admin.md](docs/admin.md) section 3) |
| `<alert-domain>` | sending domain of the alerts, verified at Resend | Resend console (Domains) | `ALERT_FROM` of `site.env` (`alerts@<alert-domain>`) |
| `<tailnet>` | name of the tailnet (`<tailnet>.ts.net`) | Tailscale console (DNS) | none: read by `tailscale status --json` (`MagicDNSSuffix`), never written by hand, its copies rewritten by `worker-secret sync-site` and `worker-refresh` |
| `<project-prefix>` | start of each project's Tailscale name, before the project name (leading letter other than `t`, which is reserved for test nodes, single dashes, trailing dash, at most 31 letters or digits; pattern `PROJECT_PREFIX_PATTERN` of `worker-secret`) | administrator's choice | `PROJECT_HOSTNAME_PREFIX` of `site.env`, copied into `admin` (`projects.env`) by `worker-secret sync-site` ([host.md](docs/host.md) section 13) |
| `<Tailscale name>` | Tailscale name of a project container, `<project-prefix><project>`; MagicDNS name `<Tailscale name>.<tailnet>.ts.net` | admin UI (project page) or Tailscale console (Machines) | `user.tailscale-hostname` of the instance, set at creation, the only source ([project.md](docs/project.md)) |
| `<service-admin>`, `<service-signoz>`, `<service-langfuse>`, `<service-happier>` | names of the four Tailscale services of `admin` (UI, SigNoz, Langfuse, Happier relay) | administrator's choice, defined in the Tailscale console (Services) | `SERVICE_ADMIN`, `SERVICE_SIGNOZ`, `SERVICE_LANGFUSE`, `SERVICE_HAPPIER` of `site.env`, copied into `admin` by `worker-secret sync-site` ([host.md](docs/host.md) section 13) |
| `<host-tailnet-node>` | name of the host's Tailscale node | Tailscale console (Machines) | none: `HostName` of the `Host remoteworker` block of the client machine's `~/.ssh/config` |
| `<admin-node>` | name of the Tailscale node of the `admin` container (its own node, next to the four services) | chosen at its `tailscale up --hostname` ([admin.md](docs/admin.md) section 5) | none: `Self.DNSName` of `tailscale status --json` in `admin` |
| `<storage-box-id>` | identifier of the Storage Box (`uNNNNNN`) | Hetzner Console (Storage Box, Overview) | `STORAGE_BOX` of `site.env` |
| `<storage-box-hostkey-sha256>` | `SHA256:…` fingerprint of the Storage Box's ED25519 host key | Hetzner Console (Storage Box, Overview) | none: key pinned in the host's `/root/.ssh/known_hosts` ([backup.md](docs/backup.md) section 1) |
| `<repository>` | clone URL of this repository | GitHub (repository page, Code) | none: `origin` remote of the client machine's clone |
| `<ssh-key>` | name of the client machine's SSH key to the host and the containers | client machine (`~/.ssh/`); public key added to Hetzner Robot | none: `IdentityFile` of the client machine's `~/.ssh/config` |
| `<public-ip>` | public IPv4 address of the host | Hetzner Robot (Servers) | none: the host's `/etc/hosts` |
| `<net-iface>` | public network interface of the host, named after the server's hardware | `ip -o route get 1.1.1.1` on the host | `NET_IFACE` of `site.env` ([host.md](docs/host.md) section 9b) |
| `<net-driver>` | kernel driver of `<net-iface>` | `basename $(readlink /sys/class/net/<net-iface>/device/driver)` on the host | `NET_DRIVER` of `site.env` |
| `<incus-tls-name>` | TLS name of Incus's server certificate, which the UI targets | no choice: set by Incus when the certificate is created | none: read from `/var/lib/incus/server.crt` ([host.md](docs/host.md) section 1); `INCUS_SERVER_NAME` of the UI's `.env.local` |
| `<m365-app>` | Microsoft Entra application for the Microsoft 365 connections: application (client) ID and directory (tenant) ID | Entra admin center (App registrations), created in [admin.md](docs/admin.md) section 11 | `M365_CLIENT_ID` and `M365_TENANT_ID` of the UI's `.env.local`, set by `worker-secret set microsoft-365-app` |
| `<google-oauth-client>` | “Desktop app” OAuth client of the Google Workspace connections: client ID, Google Cloud project ID and secret (secret in the team's 1Password vault) | Google Cloud console (Google Auth Platform, Clients), created in [admin.md](docs/admin.md) section 11 | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_PROJECT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` of the same file, set by `worker-secret set google-oauth` |
| `<timezone>` | time zone of the host, the one in which the timers' times are expressed (IANA name) | administrator's choice | the host's `timedatectl`, the only source ([host.md](docs/host.md) section 3); copied by `worker-metrics` into `timezone` of `admin`'s `automation.json` ([host.md](docs/host.md) section 14), from which the UI takes the time zone of all its dates ([admin.md](docs/admin.md) section 11); `admin` and the containers stay in UTC |

Secrets, in the team's 1Password vault, never in this repo: recovery key of the Hetzner 2FA ([host.md](docs/host.md) section 1), LUKS passphrase and LUKS header ([host.md](docs/host.md) section 4), Resend API key ([host.md](docs/host.md) section 13), Tailscale auth key and OAuth client secret ([tailnet.md](docs/tailnet.md), Setup), restic password ([backup.md](docs/backup.md) section 2), SigNoz admin password ([admin.md](docs/admin.md) section 2), Langfuse admin password (`LANGFUSE_ADMIN_PASSWORD`, [admin.md](docs/admin.md) section 3), secret key of the Happier account ([admin.md](docs/admin.md) section 8), admin UI password and Google OAuth client secret ([admin.md](docs/admin.md) section 11), passphrase of each project export ([project.md](docs/project.md), Export).

## Roadmap

What comes later: [ROADMAP.md](ROADMAP.md).

## Contributing

How the project is developed and tested, all locally: [CONTRIBUTING.md](CONTRIBUTING.md). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security policy

Report vulnerabilities privately, never in a public issue: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
