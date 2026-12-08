import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { State } from "../../../lib";
import { bar } from "../../../lib";
import type {
  DumpManager,
  DumpTarget,
  DumpTargetReport,
  HistoryRow,
  HostReport,
  SizesReport,
  StatusProblem,
  StatusSnapshot,
  TimerEntry,
} from "./types";
import {
  BACKUP_JOB_RE,
  HOST_RE,
  HOSTS,
  KEEP_RE,
  LIVE_STALE_SEC,
  REPOSITORY_RE,
  STALE_SEC,
  TARGET_NAME_RE,
  USER_RE,
} from "./types";

export function ago(t: number | null | undefined, now: number): string {
  if (!t) return "never";
  let d = Math.trunc(now - t);
  const future = d < 0;
  d = Math.abs(d);
  let text = `${d} s`;
  for (const [unit, label] of [
    [86400, "d"],
    [3600, "h"],
    [60, "min"],
  ] as const) {
    if (d >= unit) {
      text = `${Math.floor(d / unit)} ${label}`;
      break;
    }
  }
  return future ? `in ${text}` : `${text} ago`;
}

export function parseNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

export function newestSnapshot(names: readonly string[], share: string): [number | null, number] {
  const escaped = share.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}\\.(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(_\\d+)?$`);
  const times: number[] = [];
  for (const name of names) {
    const m = name.match(re);
    if (m) {
      const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) / 1000;
      times.push(ts);
    }
  }
  return [times.length ? Math.max(...times) : null, times.length];
}

export function btrbkShares(nest: HostReport | null, now: number): { share: string; snap: number | null; count: number; retired: boolean }[] {
  const backups = nest?.backups;
  if (!backups) return [];
  const snaps = backups.snapshots ?? [];
  const taken = backups.taken ?? [];
  const names = [...new Set(snaps.map((n) => n.split(".")[0]).filter(Boolean))].sort();
  return names.map((share) => {
    const [snap, count] = newestSnapshot(snaps, share);
    const retired = taken.length > 0 ? !taken.includes(share) : Boolean(snap && now - snap > 2 * 86400);
    return { share, snap, count, retired };
  });
}

export function gcRuns(hive: HostReport | null): { at: number; deleted: number; passes: number; result: string }[] {
  const runs: { at: number; deleted: number; passes: number; result: string }[] = [];
  for (const line of hive?.cache_stats?.gc ?? []) {
    const text = line.text ?? "";
    if (text.startsWith("Starting")) {
      runs.push({ at: line.at, deleted: 0, passes: 0, result: "running" });
    } else if (runs.length && text.includes("deleting:")) {
      runs[runs.length - 1].deleted += 1;
    } else if (runs.length && text.includes("deleted chunks left")) {
      runs[runs.length - 1].passes += 1;
    } else if (runs.length && text.startsWith("Finished")) {
      runs[runs.length - 1].result = "success";
    } else if (runs.length && text.includes("ailed")) {
      runs[runs.length - 1].result = "failed";
    }
  }
  return runs;
}

export function timerTopic(name: string): string {
  if (name.startsWith("nix-gc")) return "nix";
  if (BACKUP_JOB_RE.test(name)) return "backups";
  return "timers";
}

export function allTimers(hosts: Record<string, HostReport | null>, filter: readonly string[] = HOSTS): [string, string, TimerEntry][] {
  const out: [string, string, TimerEntry][] = [];
  for (const h of filter) {
    for (const t of hosts[h]?.timers ?? []) out.push([h, h, t]);
  }
  if (filter.includes("hive")) {
    for (const t of hosts.hive?.inner_timers ?? []) out.push(["hive", t.machine || "?", t]);
  }
  return out;
}

/* Evaluates every status health check from status.py and attaches the problem list. */
export function evaluateSnapshot(
  raw: Omit<StatusSnapshot, "problems">,
): StatusSnapshot {
  const { now, hosts, dumped, targets, manager } = raw;
  const problems: StatusProblem[] = [];
  const seen = new Set<string>();

  const flag = (state: State, topic: string, host: string, text: string): State => {
    if ((state === "warn" || state === "fail") && !seen.has(text)) {
      seen.add(text);
      problems.push({ state, topic, host, text });
    }
    return state;
  };

  for (const host of HOSTS) {
    const data = hosts[host];
    if (!data) {
      flag("fail", "host", host, `${host} has sent no report`);
    } else if (data.live && now - (data.at ?? 0) > LIVE_STALE_SEC) {
      flag("fail", "host", host, `${host}'s live state is ${ago(data.at, now)}`);
    } else if (now - (data.slow_at ?? data.at ?? 0) > STALE_SEC) {
      flag("fail", "host", host, `${host}'s report is ${ago(data.slow_at ?? data.at, now)}`);
    }
    for (const u of data?.failed ?? []) {
      flag("fail", "host", host, `${host}: ${u.unit} has failed`);
    }
    const v = data?.vitals ?? {};
    const mem = v.mem ?? {};
    if (v.temp && v.temp > 85) flag("warn", "host", host, `${host}: CPU at ${v.temp.toFixed(0)} °C`);
    if (mem.total && (mem.available ?? 0) / mem.total < 0.1) flag("warn", "host", host, `${host}: under 10% of memory free`);
    if (v.load && v.load.length > 1 && v.cpus && v.load[1] > v.cpus * 2) {
      flag("warn", "host", host, `${host}: load ${v.load[1]} on ${v.cpus} CPUs`);
    }
  }

  for (const u of hosts.nest?.units ?? []) {
    if (u.ActiveState !== "active") flag("fail", "host", "nest", `nest: ${u.Id} is ${u.ActiveState}`);
  }

  for (const [host, where, t] of allTimers(hosts)) {
    const name = (t.activates ?? "").replace(/\.service$/, "").replaceAll("\\x2d", "-");
    const service = t.service ?? {};
    const result = service.Result ?? "";
    if ((t.last ?? 0) && (service.ActiveState === "failed" || (result !== "" && result !== "success"))) {
      flag("fail", timerTopic(name), host, `${where}: ${name} ended with ${result || "failure"}`);
    }
  }

  const statsByUnit = new Map((hosts.hive?.container_stats ?? []).filter((s) => s.unit).map((s) => [s.unit!, s]));
  for (const c of hosts.hive?.containers ?? []) {
    const unit = c.unit ?? "";
    const name = unit.replace(/^container@/, "").replace(/\.service$/, "");
    if (c.active !== "active") {
      flag("fail", "containers", "hive", `hive: container ${name} is ${c.active}`);
    } else if ((parseNumber(statsByUnit.get(unit)?.NRestarts) ?? 0) > 3) {
      flag("warn", "containers", "hive", `hive: container ${name} restarted often`);
    }
  }

  for (const c of hosts.hive?.certs ?? []) {
    const { from: start, until, code } = c;
    if (code !== null && code !== undefined && (!code || code >= 500)) {
      flag("fail", "sites", "hive", `${c.name} answers ${code || "nothing"}`);
    }
    if (!until) flag("fail", "sites", "hive", `${c.name}: no certificate could be read`);
    else if (until < now) flag("fail", "sites", "hive", `${c.name}: certificate expired ${ago(until, now)}`);
    else if (start && until - now < (until - start) / 4) flag("warn", "sites", "hive", `${c.name}: certificate expires ${ago(until, now)}`);
  }

  const shares = btrbkShares(hosts.nest, now);
  if (!hosts.nest?.backups) {
    flag("fail", "backups", "nest", "nest sent no backup listing");
  } else {
    for (const s of shares) {
      if (!s.retired && !(s.snap && now - s.snap < 2 * 3600)) {
        flag("fail", "backups", "nest", `${s.share}: no snapshot in the last 2 h`);
      }
    }
  }

  const takenShares = shares.filter((s) => !s.retired).map((s) => s.share);
  for (const [name, t] of Object.entries(targets)) {
    if (t.state === "removed") continue;
    const st = manager.targets?.[name];
    const where = t.host || t.repository || "?";
    if (!st) {
      flag("warn", name, "dump", `${name}: nest has not set it up yet`);
      continue;
    }
    if (st.state === "error") {
      flag("fail", name, "dump", `${name}: ${st.detail || "failed"}`);
      continue;
    }
    if (st.state === "pick-disk") {
      flag("warn", name, "dump", `${name}: ${st.detail || "pick its disk"}`);
      continue;
    }
    const report = dumped[name];
    if (!report) {
      flag("warn", name, "dump", `${name}: no report yet`);
      continue;
    }
    if (now - (report.at ?? 0) > STALE_SEC) {
      flag("fail", name, "dump", `${name}: report is ${ago(report.at, now)}`);
    }
    if (t.kind === "restic") {
      const last = report.restic;
      if (!last) flag("warn", name, "dump", `${name}: no backup to ${where} yet`);
      else if (!last.ok) flag("fail", name, "dump", `${name}: the last backup to ${where} failed`);
      else if (now - (last.at ?? 0) > 36 * 3600) flag("fail", name, "dump", `${name}: the last backup is ${ago(last.at, now)}`);
      continue;
    }
    if (!report.mounted) flag("fail", name, "dump", `${name}: its disk is not mounted on ${where}`);
    if (report.push && !report.push.ok) flag("fail", name, "dump", `${name}: the last push failed`);
    if (report.disk?.size) {
      const ratio = report.disk.used / report.disk.size;
      flag(bar(ratio)[1], name, "dump", `${name}: its disk is ${(ratio * 100).toFixed(0)}% full`);
    }
    if (report.btrfs_errors) flag("fail", name, "dump", `${name}: ${report.btrfs_errors} btrfs errors on its disk`);
    const listed = report.copies ?? [];
    for (const share of takenShares) {
      const [copy] = newestSnapshot(listed, share);
      if (copy === null) flag("warn", name, "dump", `${name}: no copy of ${share} yet`);
      else if (now - copy > 36 * 3600) flag("fail", name, "dump", `${name}: newest copy of ${share} is ${ago(copy, now)}`);
    }
  }

  const cacheStats = hosts.hive?.cache_stats;
  if (!cacheStats) {
    flag("warn", "cache", "hive", "hive sent no cache numbers");
  } else {
    const runs = gcRuns(hosts.hive);
    if (runs.length && runs[runs.length - 1].result === "failed") {
      flag("fail", "cache", "hive", "the last cache cleanup failed");
    }
    const pending = (cacheStats.chunks ?? []).filter((c) => c.state === "D").reduce((a, c) => a + (c.count ?? 0), 0);
    if (pending) flag("warn", "cache", "hive", `${pending} cache chunks are waiting to be deleted`);
  }

  for (const host of HOSTS) {
    for (const d of hosts[host]?.disks ?? []) {
      if (!d.size) continue;
      const ratio = d.used / d.size;
      flag(bar(ratio)[1], "disks", host, `${host}: ${d.target} is ${(ratio * 100).toFixed(0)}% full`);
    }
    for (const md of hosts[host]?.raid ?? []) {
      if (!["0", "", undefined].includes(md.degraded) || !["clean", "active", "active-idle"].includes(md.state ?? "")) {
        flag("fail", "disks", host, `${host}: ${md.name} is ${md.state}, degraded ${md.degraded}`);
      }
    }
    for (const d of hosts[host]?.smart ?? []) {
      if (d.usb) continue;
      if (d.passed === false || (d.media_errors ?? 0) > 0) {
        flag("fail", "disks", host, `${host}: ${d.dev} (${d.model}) fails its health check`);
      } else if (d.passed === null || d.passed === undefined) {
        flag("warn", "disks", host, `${host}: ${d.dev} gives no health report`);
      } else if ((d.temp ?? 0) > 70 || (d.used ?? 0) > 80) {
        flag("warn", "disks", host, `${host}: ${d.dev} is at ${d.temp} °C, ${d.used}% worn`);
      }
    }
    for (const fs of hosts[host]?.btrfs_errors ?? []) {
      if (!fs.mounted) flag("fail", "disks", host, `${host}: ${fs.mount} is not mounted`);
      else if (fs.errors) flag("fail", "disks", host, `${host}: ${fs.mount} has ${fs.errors} btrfs errors`);
    }
  }

  return { ...raw, problems };
}

function readJsonFile<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/* Reads /var/lib/status and /var/lib/dump into an evaluated StatusSnapshot. */
export function loadSnapshotFromDirs(dataDir: string, dumpDir: string, now = Math.floor(Date.now() / 1000)): StatusSnapshot {
  const targets = readJsonFile<Record<string, DumpTarget>>(join(dumpDir, "targets.json")) ?? {};
  const agents = readJsonFile<{ manager?: DumpManager }>(join(dumpDir, "agents.json")) ?? {};
  const manager: DumpManager = agents.manager ?? {};

  const hosts: Record<string, HostReport | null> = {};
  const sizes: Record<string, SizesReport | null> = {};
  for (const host of HOSTS) {
    const slow = readJsonFile<HostReport>(join(dataDir, `${host}.json`));
    const live = readJsonFile<HostReport>(join(dataDir, `${host}-live.json`));
    if (!slow && !live) {
      hosts[host] = null;
    } else {
      hosts[host] = {
        ...(slow ?? {}),
        ...(live ?? {}),
        slow_at: slow?.at,
        at: (live ?? slow)?.at,
        live: live !== null,
      };
    }
    sizes[host] = readJsonFile<SizesReport>(join(dataDir, `${host}-sizes.json`));
  }

  const dumped: Record<string, DumpTargetReport | null> = {};
  for (const name of Object.keys(targets)) {
    dumped[name] = readJsonFile<DumpTargetReport>(join(dataDir, `dump-${name}.json`));
  }

  const history: HistoryRow[] = [];
  const histPath = join(dataDir, "history.jsonl");
  if (existsSync(histPath)) {
    for (const line of readFileSync(histPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        history.push(JSON.parse(line) as HistoryRow);
      } catch {
        // Ignore malformed lines.
      }
    }
  }

  return evaluateSnapshot({ now, hosts, sizes, dumped, history, targets, manager });
}

export function saveTargetsFile(dumpDir: string, targets: Record<string, DumpTarget>): void {
  mkdirSync(dumpDir, { recursive: true });
  const tmp = join(dumpDir, "targets.json.new");
  writeFileSync(tmp, JSON.stringify(targets, null, 1), "utf8");
  chmodSync(tmp, 0o644);
  renameSync(tmp, join(dumpDir, "targets.json"));
}

export interface DumpChangeResult {
  ok: boolean;
  redirect: string;
  message: string;
  targets: Record<string, DumpTarget>;
}

/* Validates and applies dump target changes matching status.py apply_change. */
export function applyDumpChange(
  currentTargets: Record<string, DumpTarget>,
  manager: DumpManager,
  action: "add" | "disk" | "remove" | "forget",
  form: Record<string, string>,
): DumpChangeResult {
  const targets: Record<string, DumpTarget> = { ...currentTargets };

  if (action === "add") {
    const name = (form.name ?? "").trim();
    if (!TARGET_NAME_RE.test(name) || name in targets) {
      return { ok: false, redirect: "/dump/overview", message: "a name of lowercase letters, digits and dashes, not yet used", targets };
    }
    const keep = (form.keep ?? "").trim() || "14d 8w 12m";
    if (!KEEP_RE.test(keep)) {
      return { ok: false, redirect: "/dump/overview", message: "keep reads like 14d 8w 12m", targets };
    }
    if (form.kind === "restic") {
      const repository = (form.repository ?? "").trim();
      if (!REPOSITORY_RE.test(repository)) {
        return { ok: false, redirect: "/dump/overview", message: "a restic repository, such as rclone:gdrive:dump", targets };
      }
      targets[name] = { kind: "restic", repository, keep, state: "active" };
    } else {
      const host = (form.host ?? "").trim();
      const user = (form.user ?? "").trim() || "dump";
      if (!HOST_RE.test(host) || !USER_RE.test(user)) {
        return { ok: false, redirect: "/dump/overview", message: "the machine's address, such as pc2.netbird, and its user", targets };
      }
      targets[name] = { kind: "btrbk", host, user, keep, state: "active" };
    }
    return { ok: true, redirect: `/dump/${name}`, message: "added; nest looks at it within five minutes", targets };
  }

  const name = (form.name ?? "").trim();
  if (!name || !(name in targets)) {
    return { ok: false, redirect: "/dump/overview", message: "not possible", targets };
  }
  const t: DumpTarget = { ...targets[name] };

  if (action === "disk") {
    const disks = manager.targets?.[name]?.disks ?? [];
    const disk = disks.find((d) => d.id && d.id === form.disk);
    if (!disk || !disk.blank) {
      return { ok: false, redirect: `/dump/${name}`, message: "pick one of the blank disks nest found", targets };
    }
    if ((form.confirm ?? "").trim() !== disk.serial) {
      return { ok: false, redirect: `/dump/${name}`, message: "the serial typed does not match that disk; nothing changes", targets };
    }
    t.disk = disk.id;
    t.serial = disk.serial;
    t.confirm = disk.serial;
    targets[name] = t;
    return { ok: true, redirect: `/dump/${name}`, message: "confirmed; nest formats it within five minutes", targets };
  }

  if (action === "remove") {
    t.state = "removed";
    const wipe = (form.wipe ?? "").trim();
    if (wipe) t.wipe = wipe;
    targets[name] = t;
    const message =
      "removed; nest stops sending copies" + (wipe ? "; it wipes the disk if that serial matches" : "");
    return { ok: true, redirect: `/dump/${name}`, message, targets };
  }

  if (action === "forget" && t.state === "removed") {
    delete targets[name];
    return { ok: true, redirect: "/dump/overview", message: `${name} is gone from the list`, targets };
  }

  return { ok: false, redirect: "/dump/overview", message: "not possible", targets };
}
