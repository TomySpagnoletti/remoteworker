# Security policy

## Supported versions

Only the latest release receives security fixes: the most recent `vX.Y.Z` tag and `main`. Fixes are never backported to an earlier tag; upgrade to the latest release.

## Reporting a vulnerability

Report privately through GitHub's private vulnerability reporting: the repository's Security tab, then “Report a vulnerability” ([new security advisory](../../security/advisories/new)). The report reaches the repository owner only. Never open a public issue, discussion or pull request for a vulnerability.

Include what is affected (runbook section, script, admin UI page or route), the version (`VERSION` or `worker --version`), the steps to reproduce and the impact you observed. The owner acknowledges the report in the advisory, works on the fix in it and publishes the advisory with the release that fixes it.

## Scope

In scope, everything this repository delivers:
- the runbooks of [docs/](docs) and the configuration they apply: firewall rules, Incus projects and profiles, isolation between project containers, Tailscale policy template, sshd hardening, secret handling;
- the scripts of [scripts/](scripts) that run on the host, in `admin` and in the containers, including the `worker` CLI, `worker-refresh`, `worker-backup` and `worker-secret`;
- the admin UI of [admin-ui/](admin-ui): authentication, session, proxy, server actions, file transfers, operations run in the containers.

Out of scope: vulnerabilities of the third-party components the runbooks install (Debian, Ubuntu, Incus, Tailscale, Docker, Claude Code, Codex, Happier, SigNoz, Langfuse, restic and the other vendors' tools and images). Report those to their maintainers. A way this repository installs, configures or exposes such a component that weakens it is in scope.
