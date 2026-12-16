#!/usr/bin/env python3
import datetime
import hashlib
import importlib.machinery
import importlib.util
import json
import os
import re
import sys
import tempfile
import types
import zoneinfo

sys.dont_write_bytecode = True
SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../worker-scripts")


def load(name, file):
    spec = importlib.util.spec_from_loader(name, importlib.machinery.SourceFileLoader(name, os.path.join(SCRIPTS, file)))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


metrics, backup = load("metrics", "worker-metrics"), load("backup", "worker-backup-helper")

HOST_ZONE, CONTAINER_ZONE = "Europe/Paris", "UTC"
ADMIN = ("default", "admin")
# exact normalized busctl TimersCalendar and RandomizedDelayUSec values read on the host and in admin; the timers shipped in scripts/ are checked against them below
HOST_CALENDARS = {
    "worker-refresh.timer": ("*-*-01,15 04:00:00", 0),
    "worker-refresh-retry.timer": ("*-*-* *:00:00", 0),
    "worker-refresh-integrity.timer": ("*-*-* 12:00:00", 0),
    "worker-backup-nightly.timer": ("*-*-* 02:30:00", 0),
    "worker-backup-weekly.timer": ("Sun *-*-* 01:00:00", 0),
    "worker-scrub.timer": ("Sat *-*-02..08 03:30:00", 0),
    "apt-daily.timer": ("*-*-* 06,18:00:00", 43200),
    "apt-daily-upgrade.timer": ("*-*-* 06:00:00", 3600),
    "fstrim.timer": ("Mon *-*-* 00:00:00", 6000),
}
DISTRIBUTION_TIMERS = {"apt-daily.timer", "apt-daily-upgrade.timer", "fstrim.timer"}
HOST_INTERVALS = {"worker-metrics.timer": 60, "worker-notify-flush.timer": 120, "net-watchdog.timer": 60}
ADMIN_CALENDARS = {"apt-daily.timer": ("*-*-* 06,18:00:00", 43200), "apt-daily-upgrade.timer": ("*-*-* 06:00:00", 3600), "signoz-purge-late.timer": ("*-*-* *:00/5:00", 0)}
CONTAINER_CALENDARS = {"apt-daily.timer": ("*-*-* 06,18:00:00", 43200), "apt-daily-upgrade.timer": ("*-*-* 06:00:00", 3600)}
SNAPSHOT_SCHEDULE, SNAPSHOT_PATTERN = "0 3 * * *", "nightly-{{ creation_date|date:'2006-01-02' }}"
NORMALIZED = {"hourly": "*-*-* *:00:00"}
JOB_RESULTS = {"success": "done", "exit-code": "failed"}
UNREADABLE_CONTAINER = "busctl --json=short get-property exited 1: Failed to connect to bus: No such file or directory"
UNREADABLE_ZONE = "timedatectl show -p Timezone --value exited 1: Failed to connect to bus"
RESTORE_FAILURE = backup.message("restore_mismatch", {"probe": "/etc/worker-pool.uuid", "manifest": "4f2a9c1e"})
UNITS = {"1min": 60, "2min": 120}


def check_shipped_timers():
    for unit, (expression, _) in list(HOST_CALENDARS.items()) + list(ADMIN_CALENDARS.items()):
        if unit in DISTRIBUTION_TIMERS:
            continue
        path = os.path.join(SCRIPTS, unit)
        if not os.path.exists(path):
            sys.exit("%s is not shipped in scripts/ and is not a distribution timer: update the fixture" % unit)
        shipped = re.search(r"^OnCalendar=(.+)$", open(path).read(), re.M).group(1)
        if NORMALIZED.get(shipped, shipped) != expression:
            sys.exit("%s ships OnCalendar=%s, the fixture copies %s: update the fixture" % (unit, shipped, expression))
    for unit, every in HOST_INTERVALS.items():
        shipped = re.search(r"^OnUnitActiveSec=(.+)$", open(os.path.join(SCRIPTS, unit)).read(), re.M).group(1)
        if UNITS[shipped] != every:
            sys.exit("%s ships OnUnitActiveSec=%s, the fixture copies %ds: update the fixture" % (unit, shipped, every))


def in_days(spec, day):
    if spec == "*":
        return True
    for part in spec.split(","):
        low, _, high = part.partition("..")
        if int(low) <= day <= int(high or low):
            return True
    return False


def minutes(spec):
    start, _, step = spec.partition("/")
    return list(range(int(start), 60, int(step))) if step else [int(start)]


def occurrences(expression, since, until, zone):
    schedule = metrics.calendar_schedule(expression, 0)
    marks = minutes(expression.split()[-1].split(":")[1])
    hours = range(24) if schedule["every"] is not None else [int(t.split(":")[0]) for t in schedule["times"]]
    tz = zoneinfo.ZoneInfo(zone)
    day = datetime.datetime.fromtimestamp(since, tz).date() - datetime.timedelta(days=1)
    last = datetime.datetime.fromtimestamp(until, tz).date()
    found = []
    while day <= last:
        if (not schedule["weekdays"] or day.strftime("%a") in schedule["weekdays"]) and in_days(schedule["days"], day.day):
            for hour in hours:
                for minute in marks:
                    at = datetime.datetime(day.year, day.month, day.day, hour, minute, tzinfo=tz).timestamp()
                    if since <= at <= until:
                        found.append(at)
        day += datetime.timedelta(days=1)
    return found


class Scenario:
    def __init__(self, now, projects, variant):
        self.now, self.projects, self.variant = now, projects, variant
        self.runs, self.services, self.skipped = {}, {}, {}
        self.running = [name for name, status in projects if status == "Running"]
        self.unreadable = self.running[1:2] if variant == "unreadableContainer" else []

    def zone(self, where):
        return HOST_ZONE if where is None else CONTAINER_ZONE

    def calendar(self, unit, where):
        table = HOST_CALENDARS if where is None else ADMIN_CALENDARS if where == ADMIN else CONTAINER_CALENDARS
        return table.get(unit)

    def last(self, unit, where=None, before=None):
        expression, _ = self.calendar(unit, where)
        return occurrences(expression, self.now - 40 * 86400, before or self.now, self.zone(where))

    def history(self, service, timer, where=None, result="success", offset=60, duration=300):
        runs = [{"start": at + offset, "end": at + offset + duration, "result": JOB_RESULTS[result]} for at in self.last(timer, where)[-3:] if at + offset + duration <= self.now]
        self.runs[(where, service)] = runs
        latest = runs[-1]
        self.services[(where, service)] = {"active": "inactive", "sub": "dead", "result": result, "start": latest["start"], "end": latest["end"], "condition": "yes", "condition_at": None}
        return runs

    def build(self, refresh_dir, backup_dir, scrub_path):
        refresh = self.history("worker-refresh.service", "worker-refresh.timer", result="exit-code", duration=4800)[-1]
        write_status(os.path.join(refresh_dir, "status"), [(refresh["start"], "run", "started"), (refresh["start"] + 40, "integrity", "ok"), (refresh["start"] + 1500, "template", "ok, image template 55368a49f0a2"), (refresh["start"] + 2900, "admin", "ok"), (refresh["start"] + 2905, "host", "ok: kernel 6.12.111+deb13-amd64, otelcol-contrib 0.162.0")] + [(refresh["start"] + 3000 + 300 * index, name, "ok (guest-reported)" if status == "Running" else "skipped: %s" % status.upper()) for index, (name, status) in enumerate(self.projects)] + [(refresh["start"] + 4790, "checks", "FAILED: Tailscale: grants of the tailnet policy differ from tailnet-policy.json"), (refresh["end"], "run", "FAILED, see /var/lib/worker-refresh/last.log")])
        retry = self.history("worker-refresh-retry.service", "worker-refresh-retry.timer", offset=20, duration=30)[-1]
        write_status(os.path.join(refresh_dir, "retry-status"), [(retry["start"], "run", "started"), (retry["end"], "run", "COMPLETE: no deferred project")])
        integrity_due = self.last("worker-refresh-integrity.timer", before=self.now - 3600)[-1]
        integrity = integrity_due - 86400 + 30
        self.runs[(None, "worker-refresh-integrity.service")] = [{"start": integrity, "end": integrity + 50, "result": "done"}]
        self.services[(None, "worker-refresh-integrity.service")] = {"active": "inactive", "sub": "dead", "result": "success", "start": integrity, "end": integrity + 50, "condition": "yes", "condition_at": None}
        write_status(os.path.join(refresh_dir, "integrity-status"), [(integrity, "integrity", "ok: host fingerprints, image alias, project configuration"), (integrity + 50, "run", "COMPLETE")])

        nightly = self.history("worker-backup@nightly.service", "worker-backup-nightly.timer", duration=1500)
        nightly[-1]["result"] = "failed"
        self.services[(None, "worker-backup@nightly.service")]["result"] = "exit-code"
        weekly = self.history("worker-backup@weekly.service", "worker-backup-weekly.timer", result="exit-code", duration=5400)[-1]
        failed_nightly = record("nightly", nightly[-1], [], [dict(backup.message("incus_dump_failed", {"log": "/var/lib/worker-backup/last-nightly.log"}, "incus admin sql dump timed out after 600 s"), step="nightly:incus-db")], committed=False)
        good_nightly = record("nightly", nightly[-2], [("incus-db", 12_400_000, 1_100_000), ("files", 3_800_000, 90_000)], [], committed=True)
        weekly_record = record("weekly", weekly, [("default/admin.tar", 9_800_000_000, 640_000_000)] + [("projects/%s.tar" % name, 2_400_000_000, 180_000_000) for name, _ in self.projects], [dict(RESTORE_FAILURE, step="weekly:restore")], committed=True, notes={"projects/alpha.tar": [backup.message("volume_also_attached", {"volume": "projects/alpha-data", "others": ["projects/beta"]})]})
        write_json(os.path.join(backup_dir, "run-nightly.json"), failed_nightly)
        write_json(os.path.join(backup_dir, "committed-nightly.json"), good_nightly)
        write_json(os.path.join(backup_dir, "run-weekly.json"), weekly_record)
        write_json(os.path.join(backup_dir, "committed-weekly.json"), weekly_record)
        checked = weekly["end"] - 600
        write_json(os.path.join(backup_dir, "integrity.json"), {"structure": dict(backup.message("structure_checked"), at=iso(checked), ok=True), "remote_hash": dict(backup.message("hashes_identical", {"files": 1824}), at=iso(checked + 200), ok=True), "restore": dict(RESTORE_FAILURE, at=iso(checked + 400), ok=False)})

        scrub = self.history("worker-scrub.service", "worker-scrub.timer", duration=7200)[-1]
        write_json(scrub_path, {"started": scrub["start"], "finished": scrub["end"], "ok": True, "exit": 0, "errors": 0, "uncorrectable": 0, "corrected": 0, "detail": "scrub exited 0"})

        self.interval("worker-notify-flush.service", self.now - 50)
        self.interval("net-watchdog.service", self.now - 9 * 86400)
        self.interval("worker-metrics.service", self.now - 62)
        self.services[(None, "worker-metrics.service")].update(active="active", sub="running", start=self.now - 2, end=None)
        self.history("apt-daily.service", "apt-daily.timer", offset=2400, duration=40)
        upgrade = self.last("apt-daily-upgrade.timer")[-1]
        self.history("apt-daily-upgrade.service", "apt-daily-upgrade.timer", offset=600, duration=120)
        self.services[(None, "apt-daily-upgrade.service")].update(active="activating", sub="start", start=max(upgrade, self.now - 90), end=None)
        trim = self.history("fstrim.service", "fstrim.timer", offset=900, duration=20)
        trim[-1].update(result="skipped", end=trim[-1]["start"])
        self.services[(None, "fstrim.service")].update(start=trim[-2]["start"], end=trim[-2]["end"], condition="no", condition_at=trim[-1]["start"])
        lists_failed = self.variant == "packageListsFailed"
        self.history("apt-daily.service", "apt-daily.timer", ADMIN, result="exit-code" if lists_failed else "success", offset=1800, duration=60)
        self.history("apt-daily-upgrade.service", "apt-daily-upgrade.timer", ADMIN, offset=1500, duration=90)
        self.history("signoz-purge-late.service", "signoz-purge-late.timer", ADMIN, offset=2, duration=40)
        for index, name in enumerate(self.running):
            first = index == 0
            self.history("apt-daily.service", "apt-daily.timer", ("projects", name), result="exit-code" if lists_failed and first else "success", offset=1500, duration=60)
            self.history("apt-daily-upgrade.service", "apt-daily-upgrade.timer", ("projects", name), result="exit-code" if first and not lists_failed else "success", offset=1200, duration=60)

    def interval(self, service, start):
        self.runs[(None, service)] = [{"start": start, "end": start + 1, "result": "done"}]
        self.services[(None, service)] = {"active": "inactive", "sub": "dead", "result": "success", "start": start, "end": start + 1, "condition": "yes", "condition_at": None}

    def timer_info(self, unit, where=None):
        if where is not None and where[0] == "projects" and where[1] in self.unreadable:
            raise RuntimeError(UNREADABLE_CONTAINER)
        if where is None and unit in HOST_INTERVALS:
            return {"active": unit != "net-watchdog.timer", "calendar": [], "intervals": {"OnUnitActiveUSec": HOST_INTERVALS[unit]}, "randomized_s": 0, "next": self.now + HOST_INTERVALS[unit]}
        expression, randomized = self.calendar(unit, where)
        upcoming = occurrences(expression, self.now, self.now + 40 * 86400, self.zone(where))
        return {"active": True, "calendar": [expression], "intervals": {}, "randomized_s": randomized, "next": upcoming[0]}

    def service_info(self, unit, where=None):
        return self.services[(where, unit)]

    def job_runs(self, unit, since, until, where=None):
        return [dict(run) for run in self.runs.get((where, unit), []) if since <= run["start"] <= until]

    def last_job(self, unit, now, where=None):
        runs = self.job_runs(unit, 0, now, where)
        return runs[-1] if runs else None

    def timer_since(self, unit, where=None):
        start = self.now - 60 * 86400
        return start, start

    def admin_created(self):
        return iso(self.now - 200 * 86400)

    def incus_volumes(self):
        taken = occurrences("*-*-* 03:00:00", self.now - 2 * 86400, self.now, HOST_ZONE)[-1]
        return [{"project": "default", "name": "admin-docker", "created_at": iso(self.now - 200 * 86400), "config": {"snapshots.schedule": SNAPSHOT_SCHEDULE, "snapshots.pattern": SNAPSHOT_PATTERN}, "snapshots": [{"name": "admin-docker/nightly-%s" % datetime.datetime.fromtimestamp(taken).strftime("%Y-%m-%d"), "created_at": iso(taken + 20)}]}]

    def elapses(self, expression, since, until, where=None):
        return occurrences(expression, since, until, self.zone(where))

    def project_containers(self):
        return [(("projects", name), self.now - 30 * 86400) for name in self.running]

    def instance_states(self):
        return [("default", "admin", "Running"), ("default", "template", "Stopped")] + [("projects", name, status) for name, status in self.projects]

    def incus_instances(self):
        snapshot_at = occurrences("*-*-* 03:00:00", self.now - 3 * 86400, self.now, HOST_ZONE)
        late = self.running[1:2]
        instances = []
        for project, name, status in self.instance_states():
            times = snapshot_at[-3:-2] if status != "Running" or name in late else snapshot_at[-1:]
            instances.append({"project": project, "name": name, "status": status, "created_at": iso(self.now - 30 * 86400), "last_used_at": iso(self.now - 10 * 86400), "expanded_config": {"snapshots.schedule": SNAPSHOT_SCHEDULE, "snapshots.pattern": SNAPSHOT_PATTERN, "snapshots.expiry": "1d"}, "snapshots": [{"name": "nightly-%s" % datetime.datetime.fromtimestamp(t).strftime("%Y-%m-%d"), "created_at": iso(t + 40)} for t in times]})
        return instances

    def instance_spans(self):
        state = {"Running": "running", "Stopped": "stopped"}
        return {"%s/%s" % (project, name): [[state[status], self.now - 40 * 86400, self.now - 60]] for project, name, status in self.instance_states()}

    def output(self, cmd, timeout=30):
        if "admin" in cmd and "python3" in cmd:
            source = open(os.path.join(SCRIPTS, "signoz-alerts.sh")).read()
            names = re.findall(r'^    \("([^"]+)", [A-Z_]+, ', source, re.M)
            frequency, = re.findall(r'"frequency": "(\d+m\d+s)"', source)
            return json.dumps({"expected": {name: frequency for name in names}, "rules": [{"alert": name, "state": "firing" if index == 0 else "inactive", "disabled": False} for index, name in enumerate(names)]})
        raise RuntimeError("fixture: %s is not emulated" % " ".join(cmd))


def iso(epoch):
    return metrics.iso(epoch)


def write_json(path, doc):
    with open(path, "w") as f:
        json.dump(doc, f, indent=1)
        f.write("\n")


def write_status(path, rows):
    with open(path, "w") as f:
        for at, step, message in rows:
            f.write("%s %-20s %s\n" % (iso(at), step, message))


def run_id(start):
    return datetime.datetime.fromtimestamp(start, datetime.timezone.utc).strftime("run-%Y%m%dT%H%M%SZ")


def digest(*parts):
    return hashlib.sha256("/".join(parts).encode()).hexdigest()[:8]


def record(mode, run, fresh, failures, committed, notes=None):
    rid = run_id(run["start"])
    if fresh:
        elements = [dict({"element": name, "state": "committed" if committed else "exported", "snapshot": digest(rid, name), "snapshot_run": rid, "read_bytes": read, "added_bytes": added, "reasons": (notes or {}).get(name, [])}, **backup.describe(name, [], [], "incus")) for name, read, added in fresh]
    else:
        elements = [dict({"element": name, "state": "failed", "snapshot": None, "snapshot_run": None, "read_bytes": None, "added_bytes": None, "reasons": [{k: v for k, v in f.items() if k != "step"} for f in failures if f["step"] == "%s:%s" % (mode, name)]}, **backup.describe(name, [], [], "incus")) for name in backup.NIGHTLY]
    names = {e["element"] for e in elements}
    return {"mode": mode, "run": rid, "started": backup.run_time(rid), "finished": iso(run["end"]), "outcome": "complete" if committed and not failures else "partial" if committed else "failed", "committed": committed, "manifest": digest(rid) if committed else None, "elements": elements, "failures": [f for f in failures if f["step"].split(":", 1)[1] not in names]}


def main():
    host, now, variant, projects = sys.argv[1], float(sys.argv[2]), sys.argv[3], [tuple(p.split(":")) for p in sys.argv[4].split(",")]
    check_shipped_timers()
    scenario = Scenario(now, projects, variant)
    refresh_dir, backup_dir, automation_dir = (os.path.join(host, "var/lib", d) for d in ("worker-refresh", "worker-backup", "worker-automation"))
    for d in (refresh_dir, backup_dir, automation_dir):
        os.makedirs(d, exist_ok=True)
    with tempfile.TemporaryDirectory() as work:
        state = os.path.join(work, "backup")
        os.makedirs(state)
        scenario.build(refresh_dir, state, os.path.join(work, "scrub.json"))
        metrics.time = types.SimpleNamespace(time=lambda: now)
        metrics.STATE_DIR, metrics.REFRESH_DIR, metrics.BACKUP_DIR, metrics.SCRUB_RESULT = os.path.join(work, "metrics"), refresh_dir, state, os.path.join(work, "scrub.json")
        os.makedirs(metrics.STATE_DIR)
        write_json(os.path.join(metrics.STATE_DIR, "instances.json"), scenario.instance_spans())
        metrics.push_automation = lambda path: None
        for name in ("timer_info", "service_info", "job_runs", "last_job", "timer_since", "admin_created", "elapses", "project_containers", "incus_instances", "incus_volumes", "output"):
            setattr(metrics, name, getattr(scenario, name))

        def timezone(where=None):
            if variant == "noTimezone" and where is None:
                raise RuntimeError(UNREADABLE_ZONE)
            return scenario.zone(where)
        metrics.host_timezone = timezone
        if variant == "unlabelled":
            metrics.MECHANISMS = metrics.MECHANISMS + ({"id": "fixture-unlabelled-timer", "group": "system", "timer": "apt-daily.timer", "service": "apt-daily.service", "grace_s": 3600},)
        problems = metrics.automation(now - 2, [])
        deliberate = {"noTimezone": UNREADABLE_ZONE, "unreadableContainer": UNREADABLE_CONTAINER}.get(variant)
        if any(deliberate is None or not p.endswith(deliberate) for p in problems) or (deliberate is not None and not problems):
            sys.exit("worker-metrics reported unexpected problems: %s" % problems)
        os.replace(os.path.join(metrics.STATE_DIR, "automation.json"), os.path.join(automation_dir, "automation.json"))
        backup.now_iso = lambda: iso(now - 600)
        write_json(os.path.join(backup_dir, "summary.json"), backup.report(state))


if __name__ == "__main__":
    main()
