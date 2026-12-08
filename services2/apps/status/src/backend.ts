import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runJson } from "../../../lib";
import { applyDumpChange, evaluateSnapshot } from "./engine";
import type { DumpManager, DumpTarget, DumpTargetReport, HistoryRow, HostReport, SizesReport, StatusProblem, StatusSnapshot } from "./types";

export interface DumpActionReply {
  ok: boolean;
  redirect: string;
  message: string;
}

export interface StatusBackend {
  snapshot(signal?: AbortSignal): Promise<StatusSnapshot>;
  problems(opts?: { host?: string; topic?: string }, signal?: AbortSignal): Promise<StatusProblem[]>;
  dumpChange(action: "add" | "disk" | "remove" | "forget", form: Record<string, string>, signal?: AbortSignal): Promise<DumpActionReply>;
}

interface RawFixture {
  ageOffsetSec?: number;
  hosts: Record<string, HostReport | null>;
  sizes: Record<string, SizesReport | null>;
  dumped: Record<string, DumpTargetReport | null>;
  history: HistoryRow[];
  targets: Record<string, DumpTarget>;
  manager: DumpManager;
}

/* Stateful offline fixture backend for status.bresilla.com. */
export class FixtureStatusBackend implements StatusBackend {
  private readonly raw: RawFixture;
  private targets: Record<string, DumpTarget>;
  private readonly manager: DumpManager;

  constructor(dir: string) {
    const file = join(dir, "snapshot.json");
    this.raw = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as RawFixture)
      : { hosts: { hive: null, nest: null }, sizes: { hive: null, nest: null }, dumped: {}, history: [], targets: {}, manager: {} };
    this.targets = structuredClone(this.raw.targets ?? {});
    this.manager = structuredClone(this.raw.manager ?? {});
  }

  private buildSnapshot(): StatusSnapshot {
    const now = Math.floor(Date.now() / 1000);
    const base = 1796635000;
    const shift = now - base;
    const shiftTs = (ts?: number | null) => (typeof ts === "number" && ts > 1_000_000_000 ? ts + shift : ts);

    const hosts: Record<string, HostReport | null> = {};
    for (const [k, h] of Object.entries(this.raw.hosts)) {
      if (!h) {
        hosts[k] = null;
        continue;
      }
      const copy = structuredClone(h);
      copy.at = shiftTs(copy.at) as number | undefined;
      copy.slow_at = shiftTs(copy.slow_at) as number | undefined;
      for (const c of copy.certs ?? []) {
        c.from = shiftTs(c.from) as number | undefined;
        c.until = shiftTs(c.until) as number | undefined;
      }
      for (const t of [...(copy.timers ?? []), ...(copy.inner_timers ?? [])]) {
        if (t.last) t.last = t.last + shift * 1e6;
        if (t.next) t.next = t.next + shift * 1e6;
      }
      if (copy.backups?.snapshots) {
        const recent = new Date((now - 1800) * 1000);
        const pad = (n: number) => String(n).padStart(2, "0");
        const stamp = `${recent.getUTCFullYear()}${pad(recent.getUTCMonth() + 1)}${pad(recent.getUTCDate())}T${pad(recent.getUTCHours())}${pad(recent.getUTCMinutes())}`;
        copy.backups.snapshots = copy.backups.snapshots.map((s) => s.replace("RECENT", stamp));
      }
      hosts[k] = copy;
    }

    const dumped: Record<string, DumpTargetReport | null> = {};
    for (const [k, r] of Object.entries(this.raw.dumped)) {
      if (!r) {
        dumped[k] = null;
        continue;
      }
      const copy = structuredClone(r);
      copy.at = shiftTs(copy.at) as number | undefined;
      if (copy.push?.at) copy.push.at = shiftTs(copy.push.at) as number | undefined;
      if (copy.restic?.at) copy.restic.at = shiftTs(copy.restic.at) as number | undefined;
      if (copy.copies) {
        const recent = new Date((now - 3600) * 1000);
        const pad = (n: number) => String(n).padStart(2, "0");
        const stamp = `${recent.getUTCFullYear()}${pad(recent.getUTCMonth() + 1)}${pad(recent.getUTCDate())}T${pad(recent.getUTCHours())}${pad(recent.getUTCMinutes())}`;
        copy.copies = copy.copies.map((s) => s.replace("RECENT", stamp));
      }
      dumped[k] = copy;
    }

    const history = this.raw.history.map((row) => ({ ...row, at: shiftTs(row.at) as number | undefined }));

    return evaluateSnapshot({
      now,
      hosts,
      sizes: structuredClone(this.raw.sizes),
      dumped,
      history,
      targets: structuredClone(this.targets),
      manager: structuredClone(this.manager),
    });
  }

  async snapshot(): Promise<StatusSnapshot> {
    return this.buildSnapshot();
  }

  async problems(opts?: { host?: string; topic?: string }): Promise<StatusProblem[]> {
    const snap = this.buildSnapshot();
    return snap.problems.filter((p) => (!opts?.host || p.host === opts.host) && (!opts?.topic || p.topic === opts.topic));
  }

  async dumpChange(action: "add" | "disk" | "remove" | "forget", form: Record<string, string>): Promise<DumpActionReply> {
    const res = applyDumpChange(this.targets, this.manager, action, form);
    if (res.ok) this.targets = res.targets;
    return { ok: res.ok, redirect: res.redirect, message: res.message };
  }
}

export interface HiveStatusCliOptions {
  bin: string;
  dataDir?: string | null;
  dumpDir?: string | null;
}

/* Calls the pinned hive-status CLI with fixed argv arrays and JSON parsing. */
export class HiveStatusCliBackend implements StatusBackend {
  constructor(private readonly opts: HiveStatusCliOptions) {}

  private dirArgs(): string[] {
    const args: string[] = [];
    if (this.opts.dataDir) args.push("--data-dir", this.opts.dataDir);
    if (this.opts.dumpDir) args.push("--dump-dir", this.opts.dumpDir);
    return args;
  }

  async snapshot(signal?: AbortSignal): Promise<StatusSnapshot> {
    return runJson<StatusSnapshot>(
      { bin: this.opts.bin, args: ["snapshot", "--json", ...this.dirArgs()], timeoutMs: 30_000, maxBytes: 16 * 1024 * 1024, signal },
      "hive-status snapshot",
    );
  }

  async problems(opts?: { host?: string; topic?: string }, signal?: AbortSignal): Promise<StatusProblem[]> {
    const args = ["problems", "--json", ...this.dirArgs()];
    if (opts?.host) args.push("--host", opts.host);
    if (opts?.topic) args.push("--topic", opts.topic);
    return runJson<StatusProblem[]>(
      { bin: this.opts.bin, args, timeoutMs: 30_000, maxBytes: 4 * 1024 * 1024, signal },
      "hive-status problems",
    );
  }

  async dumpChange(action: "add" | "disk" | "remove" | "forget", form: Record<string, string>, signal?: AbortSignal): Promise<DumpActionReply> {
    const args = ["dump", action, "--json", ...this.dirArgs()];
    const pairs: [string, string | undefined][] = [
      ["--name", form.name],
      ["--kind", form.kind],
      ["--host", form.host],
      ["--user", form.user],
      ["--repository", form.repository],
      ["--keep", form.keep],
      ["--disk", form.disk],
      ["--confirm", form.confirm],
      ["--wipe", form.wipe],
    ];
    for (const [flag, val] of pairs) {
      if (val) args.push(flag, val);
    }
    return runJson<DumpActionReply>({ bin: this.opts.bin, args, signal }, `hive-status dump ${action}`);
  }
}
