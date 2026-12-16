# Roadmap

Planned work beyond the current release.

## Capacity
- Smaller projects, so that one server holds more of them: lower default sizes for the `project` profile and the limits of the `projects` project, sized from the measured use. Already possible by hand: [host.md](docs/host.md) section 5, “Capacity”.

## Security
- Tailnet hardening: Tailnet Lock.
- VNC screen: check the `Origin` header at the websockify bridge, so that a page opened on one of the administrator's devices cannot trigger TigerVNC's authentication blacklist and block the screen for a while.
- Happier relay: an explicit switch for its Sentry reporting once upstream offers one (the image runs with an empty DSN, [tracking.md](docs/tracking.md)).
- One Happier account per project, so that a compromised project cannot reach the others through the relay.

## Observability
- SigNoz retention: adjust the retention to the measured consumption.

## Clients
- T3 Code as a client of the projects, once it is stable.
- Pairing from the Happier desktop app by opening the `happier://` link (happier-dev/happier#490), in place of the paste-by-hand steps of [project.md](docs/project.md).

## Code health
- `signoz-purge-test` on `test-lib.sh` instead of its own `check`; the host name in `RESERVED_PROJECTS` of `signoz-purge` derived from the system instead of written in the script.
