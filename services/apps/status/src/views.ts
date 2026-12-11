import statusCss from "./status.css" with { type: "text" };
import type { NavLink, SiteUiAssets, State, TabItem } from "../../../lib";
import { band, bar, dot, escapeHtml, pill, RANK, renderPage, reveal, section, segmented, spark, table, tile, worst } from "../../../lib";
import { ago, allTimers, btrbkShares, gcRuns, newestSnapshot, parseNumber } from "./engine";
import type { HistoryRow, ManagerTargetState, StatusProblem, StatusSnapshot, ViewLayout } from "./types";
import { BACKUP_JOB_RE, buildViews, DUMP, HIVE, HOSTS, NEST } from "./types";

const AUTO_RELOAD_SCRIPT = `\nsetInterval(() => {
  const busy = document.querySelector("details.reveal[open]") || document.activeElement?.matches("input, select, textarea");
  if (!busy) location.reload();
}, 30000);\n`;

function size(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  let v = Math.abs(n);
  for (const unit of ["B", "KB", "MB", "GB", "TB"] as const) {
    if (v < 1024 || unit === "TB") return unit === "B" ? `${sign}${v.toFixed(0)} ${unit}` : `${sign}${v.toFixed(1)} ${unit}`;
    v /= 1024;
  }
  return "—";
}

function change(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return `${n >= 0 ? "+" : ""}${size(n)}`;
}

function duration(seconds: number | null | undefined): string {
  if (!seconds) return "—";
  const s = Math.trunc(seconds);
  const d = Math.floor(s / 86400);
  const rem = s % 86400;
  const h = Math.floor(rem / 3600);
  const m = Math.floor((rem % 3600) / 60);
  return d ? `${d} d ${h} h` : `${h} h ${m} min`;
}

function when(t: number | null | undefined): string {
  if (!t) return "—";
  const d = new Date(t * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function stamp(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(String(v).replace(/^@/, ""));
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

export function viewSwitch(assets: SiteUiAssets, view: ViewLayout): string {
  return segmented(assets, [
    ["/-/view/machine", "by machine", view === "machine"],
    ["/-/view/function", "by function", view === "function"],
  ]);
}

export function firstPath(snap: StatusSnapshot, view: ViewLayout): string {
  const layout = buildViews(snap.targets)[view];
  const sec = layout.sections[0];
  return `/${sec.key}/${sec.tabs[0].key}`;
}

class ReportRenderer {
  private readonly views: ReturnType<typeof buildViews>;

  constructor(
    private readonly assets: SiteUiAssets,
    private readonly snap: StatusSnapshot,
    private readonly admin: boolean,
  ) {
    this.views = buildViews(snap.targets);
  }

  private matching(topics: readonly string[], hosts: readonly string[]): StatusProblem[] {
    return this.snap.problems.filter((p) => hosts.includes(p.host) && (topics.includes("*") || topics.includes(p.topic)));
  }

  private stateOf(topics: readonly string[], hosts: readonly string[]): State {
    const states = this.matching(topics, hosts).map((p) => p.state);
    return worst(states.length ? states : ["ok"]);
  }

  private series(pick: (row: HistoryRow) => number | undefined, days = 7): (number | null)[] {
    const since = this.snap.now - days * 86400;
    return this.snap.history.filter((r) => (r.at ?? 0) >= since).map((r) => {
      const v = pick(r);
      return v ? v : null;
    });
  }

  private growth(pick: (row: HistoryRow) => number | undefined, days = 7): number | null {
    const since = this.snap.now - days * 86400;
    const pts = this.snap.history
      .filter((r) => (r.at ?? 0) >= since)
      .map((r) => [r.at ?? 0, pick(r)] as const)
      .filter((p): p is readonly [number, number] => Boolean(p[1]));
    if (pts.length < 2 || pts[pts.length - 1][0] - pts[0][0] < 86400) return null;
    return pts[pts.length - 1][1] - pts[0][1];
  }

  private where(view: ViewLayout, topic: string, host: string): [string, string] | null {
    for (const sec of this.views[view].sections) {
      for (const tab of sec.tabs) {
        if (tab.topics.includes(topic) && tab.hosts.includes(host)) {
          return [`/${sec.key}/${tab.key}`, `${sec.title} · ${tab.label}`];
        }
      }
    }
    return null;
  }

  private takenShares(): string[] {
    return btrbkShares(this.snap.hosts.nest, this.snap.now)
      .filter((s) => !s.retired)
      .map((s) => s.share);
  }

  private copies(name: string): Record<string, [number | null, number]> {
    const listed = this.snap.dumped[name]?.copies ?? [];
    const out: Record<string, [number | null, number]> = {};
    for (const share of this.takenShares()) out[share] = newestSnapshot(listed, share);
    return out;
  }

  private machineTile(host: string): string {
    const e = escapeHtml;
    const data = this.snap.hosts[host];
    if (!data) return tile(host, [["report", "none"]], "fail");
    const v = data.vitals ?? {};
    const mem = v.mem ?? {};
    const used = (mem.total ?? 0) - (mem.available ?? 0);
    const loadStr = (v.load ?? []).map(String).join(" · ") + (v.cpus ? ` on ${v.cpus} CPUs` : "");
    const memHtml =
      (mem.total ? bar(used / mem.total)[0] : "—") + ` <span class=mute>${size(used)} of ${size(mem.total)}</span>`;
    return tile(
      host,
      [
        ["report", e(ago(data.at, this.snap.now))],
        ["up", e(duration(v.uptime))],
        ["load", e(loadStr || "—")],
        ["memory", memHtml],
        ["CPU", e(v.temp !== null && v.temp !== undefined ? `${v.temp.toFixed(0)} °C` : "—")],
        ["failed units", String((data.failed ?? []).length)],
        ["kernel", e(v.kernel ?? "—")],
      ],
      this.stateOf(["*"], [host]),
    );
  }

  private glance(host: string): string {
    const e = escapeHtml;
    if (host === "hive") {
      const h = this.snap.hosts.hive;
      const containers = h?.containers ?? [];
      const sites = (h?.certs ?? []).filter((c) => c.code !== null && c.code !== undefined);
      const stored = (h?.cache_stats?.chunks ?? []).filter((c) => c.state === "V").reduce((a, c) => a + (c.size ?? 0), 0);
      return tile("hive at a glance", [
        ["containers", `${containers.filter((c) => c.active === "active").length} of ${containers.length} running`],
        ["sites", `${sites.filter((c) => (c.code ?? 0) >= 200 && (c.code ?? 0) < 500).length} of ${sites.length} answering`],
        ["timers", `${allTimers(this.snap.hosts, HIVE).length}, ${this.matching(["timers", "backups", "nix"], HIVE).length} failed`],
        ["cache", e(size(stored))],
        ["Nix store", e(size(h?.nix_store?.size))],
      ]);
    }
    const du = this.snap.sizes.nest?.shares_du;
    const live = du?.live ?? [];
    const snaps = btrbkShares(this.snap.hosts.nest, this.snap.now).filter((s) => !s.retired && s.snap);
    const newest = snaps.length ? Math.max(...snaps.map((s) => s.snap!)) : null;
    const rows: [string, string][] = [
      ["shares", e(`${live.length}, ${size(live.reduce((a, s) => a + (s.total ?? 0), 0))}`)],
      ["newest snapshot", e(ago(newest, this.snap.now))],
    ];
    for (const [name, t] of Object.entries(this.snap.targets)) {
      if (t.kind === "btrbk" && t.state !== "removed") {
        const vals = Object.values(this.copies(name)).map((c) => c[0]);
        rows.push([`on ${name}`, e(!vals.length || vals.includes(null) ? "—" : ago(Math.min(...(vals as number[])), this.snap.now))]);
      }
    }
    rows.push(["Nix store", e(size(this.snap.hosts.nest?.nix_store?.size))]);
    return tile("nest at a glance", rows);
  }

  private overview(hosts: readonly string[], view: ViewLayout): string {
    const e = escapeHtml;
    const list = [...this.matching(["*"], hosts)]
      .sort((a, b) => RANK[b.state] - RANK[a.state])
      .map((p) => {
        const target = this.where(view, p.topic, p.host);
        const link = target ? `<a href="${target[0]}">${e(target[1])}</a>` : "";
        return `<li>${dot(p.state)}${e(p.text)}${link}</li>`;
      })
      .join("");
    const grid = `<div class=grid>${hosts.map((h) => this.machineTile(h) + this.glance(h)).join("")}</div>`;
    return (
      grid +
      section(
        "Problems",
        list ? `<ul class=problems>${list}</ul>` : '<div class="empty mute">nothing failed and nothing to look at</div>',
        this.stateOf(["*"], hosts),
      )
    );
  }

  private machine(hosts: readonly string[]): string {
    const e = escapeHtml;
    const host = hosts[0];
    const data = this.snap.hosts[host];
    const failed = (data?.failed ?? []).map((u) => [dot("fail") + e(u.unit ?? ""), e(u.description ?? ""), pill("fail", u.sub ?? "failed")]);
    let body = `<div class=grid>${this.machineTile(host)}${this.glance(host)}</div>`;
    body += section("Failed units", table(["unit", "what", ""], failed), failed.length ? "fail" : "ok");
    if (host === "nest") {
      const rows = (data?.units ?? []).map((u) => {
        const st: State = u.ActiveState === "active" ? "ok" : "fail";
        return [dot(st) + e(u.Id ?? ""), e(u.Description ?? ""), pill(st, u.SubState ?? "?")];
      });
      body += section("Storage services", table(["unit", "what", ""], rows));
    }
    return body;
  }

  private containers(): string {
    const e = escapeHtml;
    const stats = new Map((this.snap.hosts.hive?.container_stats ?? []).filter((s) => s.unit).map((s) => [s.unit!, s]));
    const disk = new Map((this.snap.sizes.hive?.container_disk ?? []).map((d) => [d.name, d.size]));
    const rows = (this.snap.hosts.hive?.containers ?? []).map((c) => {
      const unit = c.unit ?? "";
      const name = unit.replace(/^container@/, "").replace(/\.service$/, "");
      const s = stats.get(unit);
      const up = c.active === "active";
      const restarts = parseNumber(s?.NRestarts) ?? 0;
      const state: State = !up ? "fail" : restarts > 3 ? "warn" : "ok";
      const since = stamp(s?.ActiveEnterTimestamp);
      const cpu = parseNumber(s?.CPUUsageNSec);
      return [
        dot(state) + e(name),
        pill(state, c.sub ?? ""),
        e(since && up ? duration(this.snap.now - since) : "—"),
        e(size(parseNumber(s?.MemoryCurrent))),
        e(size(parseNumber(s?.MemoryPeak))),
        e(cpu ? duration(cpu / 1e9) : "—"),
        e(String(s?.TasksCurrent ?? "—")),
        String(restarts),
        e(size(disk.get(name))),
        spark(this.series((r) => r.containers?.[name], 30)),
      ];
    });
    return section(
      "Containers on hive",
      table(["container", "state", "up", "memory", "peak", "CPU time", "tasks", "restarts", "disk", "disk, 30 days"], rows, [3, 4, 5, 6, 7, 8]),
      this.stateOf(["containers"], HIVE),
    );
  }

  private timerTable(timers: ReturnType<typeof allTimers>): string {
    const e = escapeHtml;
    const rows = timers.map(([, where, t]) => {
      const name = (t.activates ?? "").replace(/\.service$/, "").replaceAll("\\x2d", "-");
      const service = t.service ?? {};
      const last = (t.last ?? 0) / 1e6;
      const nxt = (t.next ?? 0) / 1e6;
      const result = service.Result ?? "";
      const state: State = !last ? "none" : service.ActiveState === "failed" || (result !== "" && result !== "success") ? "fail" : "ok";
      const nxtText = !nxt ? "—" : nxt < this.snap.now ? "due" : ago(nxt, this.snap.now);
      return {
        rank: -RANK[state],
        where,
        name,
        cells: [dot(state) + e(name), e(where), e(ago(last, this.snap.now)), e(nxtText), pill(state, last ? result || "—" : "not run")],
      };
    });
    rows.sort((a, b) => a.rank - b.rank || a.where.localeCompare(b.where) || a.name.localeCompare(b.name));
    return table(
      ["job", "runs on", "last run", "next run", "result"],
      rows.map((r) => r.cells),
    );
  }

  private timers(hosts: readonly string[]): string {
    const note = hosts.length === 1 && hosts[0] === "hive" ? "hive and the containers on it" : "hive, nest and the containers on hive";
    return section("Timers", this.timerTable(allTimers(this.snap.hosts, hosts)), this.stateOf(["timers", "backups", "nix"], hosts), note);
  }

  private sites(): string {
    const e = escapeHtml;
    const rows = (this.snap.hosts.hive?.certs ?? []).map((c) => {
      const { from: start, until, code } = c;
      const isSite = code !== null && code !== undefined;
      const bad = (isSite && (!code || code >= 500)) || !until || until < this.snap.now;
      const close = Boolean(until && start && until - this.snap.now < (until - start) / 4);
      const state: State = bad ? "fail" : close ? "warn" : "ok";
      const issuer = (c.issuer ?? "").replace(/.*CN *= */, "") || "—";
      return [
        dot(state) + e(c.name),
        e(isSite ? String(code) : "—"),
        e(isSite && c.took ? `${(c.took * 1000).toFixed(0)} ms` : "—"),
        e(issuer),
        e(when(until)),
        e(until ? ago(until, this.snap.now) : "—"),
        pill(state),
      ];
    });
    return section("Sites and certificates", table(["name", "HTTP", "answer", "issuer", "expires", "left", ""], rows, [1, 2]), this.stateOf(["sites"], HIVE), "as hive sees them");
  }

  private cache(): string {
    const e = escapeHtml;
    const stats = this.snap.hosts.hive?.cache_stats;
    const state = this.stateOf(["cache"], HIVE);
    if (!stats) return section("Cache", '<div class="empty mute">no numbers from hive yet</div>', state);
    const chunks = new Map((stats.chunks ?? []).map((c) => [c.state, c]));
    const perCache = new Map<string, number>();
    for (const p of this.snap.hosts.hive?.pins ?? []) {
      for (const c of p.caches ?? []) perCache.set(c, (perCache.get(c) ?? 0) + 1);
    }
    const week = stats.week ?? {};
    const nars = stats.nars ?? {};
    const runs = gcRuns(this.snap.hosts.hive);
    const stored = chunks.get("V")?.size ?? 0;
    const grid =
      '<div class=grid>' +
      tile("Stored", [
        ["on disk", `<span class=big>${e(size(stored))}</span>`],
        ["chunks", e((chunks.get("V")?.count ?? 0).toLocaleString())],
        ["packages", e(`${(nars.count ?? 0).toLocaleString()} · ${size(nars.size)} unpacked`)],
        ["30 days", spark(this.series((r) => r.chunks, 30), 160, 26)],
      ]) +
      tile("This week", [
        ["pushed", e(`${(week.objects ?? 0).toLocaleString()} paths`)],
        ["their size", e(size(week.size))],
        ["growth", e(change(this.growth((r) => r.chunks)))],
      ]) +
      tile(
        "Cleanup",
        [
          ["waiting to delete", e(`${(chunks.get("D")?.count ?? 0).toLocaleString()} chunks`)],
          ["unused packages", e((nars.unheld ?? 0).toLocaleString())],
          ["last run", e(runs.length ? ago(runs[runs.length - 1].at, this.snap.now) : "none in 30 days")],
        ],
        state,
      ) +
      "</div>";
    const rows = (stats.caches ?? []).map((c) => [
      e(c.name),
      e((c.objects ?? 0).toLocaleString()),
      e(size(c.size)),
      String(perCache.get(c.name) ?? 0),
      e((c.newest ?? "—").slice(0, 16).replace("T", " ")),
      spark(this.series((r) => r.cache?.[c.name], 30)),
    ]);
    const done = [...runs.slice(-15)].reverse().map((r) => [
      e(when(r.at)),
      String(r.deleted),
      String(r.passes),
      pill(r.result === "success" ? "ok" : r.result === "failed" ? "fail" : "none", r.result),
    ]);
    return (
      grid +
      section("Caches", table(["cache", "paths", "size", "pins", "newest push", "30 days"], rows, [1, 2, 3])) +
      section(
        "Cleanup runs (attic-gc)",
        table(["started", "unpinned paths dropped", "passes", "result"], done, [1, 2]),
        state,
        "nightly, keeps every pinned build and its closure",
      )
    );
  }

  private nix(hosts: readonly string[]): string {
    const e = escapeHtml;
    const many = hosts.length > 1;
    let tiles = "";
    const logs: string[][] = [];
    for (const host of hosts) {
      const store = this.snap.hosts[host]?.nix_store ?? {};
      const holding = (this.snap.hosts[host]?.disks ?? []).filter((d) => d.target === "/" || "/nix/store".startsWith(`${d.target}/`));
      const fs = holding.sort((a, b) => b.target.length - a.target.length)[0];
      const gc = allTimers(this.snap.hosts, [host]).find(([, w, t]) => w === host && t.activates === "nix-gc.service")?.[2];
      tiles += tile(
        host,
        [
          ["store", `<span class=big>${e(size(store.size))}</span>`],
          ["paths", e((store.paths ?? 0).toLocaleString())],
          ["its disk", fs ? `${bar(fs.used / fs.size)[0]} <span class=mute>${e(fs.target)}</span>` : "—"],
          ["7 days", e(change(this.growth((r) => r.nix?.[host])))],
          ["30 days", spark(this.series((r) => r.nix?.[host], 30), 160, 26)],
          [
            "nix-gc",
            e(gc ? `last ${ago((gc.last ?? 0) / 1e6, this.snap.now)}, next ${ago((gc.next ?? 0) / 1e6, this.snap.now)}` : "no timer"),
          ],
        ],
        this.stateOf(["nix"], [host]),
      );
      for (const line of [...(store.gc ?? [])].reverse()) {
        logs.push([...(many ? [e(host)] : []), e(when(line.at)), e(line.text)]);
      }
    }
    const head = [...(many ? ["on"] : []), "when", ""];
    return `<div class=grid>${tiles}</div>` + section("What nix-gc freed", table(head, logs.slice(0, 30)), this.stateOf(["nix"], hosts), "last 60 days");
  }

  private disks(hosts: readonly string[]): string {
    const e = escapeHtml;
    const many = hosts.length > 1;
    const fsRows: string[][] = [];
    const raidRows: string[][] = [];
    const smartRows: string[][] = [];
    const btrfsRows: string[][] = [];
    for (const host of hosts) {
      const col = many ? [e(host)] : [];
      for (const d of this.snap.hosts[host]?.disks ?? []) {
        const [cell, st] = d.size ? bar(d.used / d.size) : ["—", "none" as State];
        const key = `${host}:${d.target}`;
        fsRows.push([dot(st) + e(d.target), ...col, e(d.source), cell, e(size(d.used)), e(size(d.avail)), spark(this.series((r) => r.disks?.[key], 30))]);
      }
      for (const md of this.snap.hosts[host]?.raid ?? []) {
        const bad = !["0", "", undefined].includes(md.degraded) || !["clean", "active", "active-idle"].includes(md.state ?? "");
        const st: State = bad ? "fail" : "ok";
        raidRows.push([dot(st) + e(md.name), ...col, e(md.level ?? ""), e(md.state ?? ""), e(md.degraded ?? ""), e(md.sync ?? ""), pill(st)]);
      }
      for (const d of this.snap.hosts[host]?.smart ?? []) {
        if (d.usb) {
          smartRows.push([dot("none") + e(d.dev), ...col, e(d.model ?? ""), "—", "—", "—", "—", pill("none", "not available over USB")]);
          continue;
        }
        const st: State =
          d.passed === false || (d.media_errors ?? 0) > 0
            ? "fail"
            : d.passed === null || d.passed === undefined || (d.temp ?? 0) > 70 || (d.used ?? 0) > 80
              ? "warn"
              : "ok";
        smartRows.push([
          dot(st) + e(d.dev),
          ...col,
          e(d.model ?? ""),
          e(d.temp !== null && d.temp !== undefined ? `${d.temp} °C` : "—"),
          e(d.used !== null && d.used !== undefined ? `${d.used}%` : "—"),
          e(d.hours !== null && d.hours !== undefined ? `${d.hours} h` : "—"),
          e(d.media_errors !== null && d.media_errors !== undefined ? String(d.media_errors) : "—"),
          pill(st, d.passed ? "passed" : d.passed === false ? "failed" : "unknown"),
        ]);
      }
      const scrubs = new Map((this.snap.hosts[host]?.scrub ?? []).map((s) => [s.mount, s.text ?? ""]));
      for (const fs of this.snap.hosts[host]?.btrfs_errors ?? []) {
        const st: State = !fs.mounted || fs.errors ? "fail" : "ok";
        const summary = (scrubs.get(fs.mount) ?? "")
          .split("\n")
          .filter((l) => /^\s*(Status|Scrub started|Error summary)/.test(l))
          .map((l) => l.trim())
          .join("\n");
        btrfsRows.push([dot(st) + e(fs.mount), ...col, e(String(fs.errors ?? "—")), `<pre>${e(summary) || "—"}</pre>`, pill(st)]);
      }
    }
    const h = many ? ["on"] : [];
    const offset = many ? 1 : 0;
    return (
      section("Filesystems", table(["mount", ...h, "device", "used", "used", "free", "30 days"], fsRows, [3 + offset, 4 + offset]), this.stateOf(["disks"], hosts)) +
      section("RAID", table(["array", ...h, "level", "state", "degraded", "sync", ""], raidRows)) +
      section("Drives", table(["drive", ...h, "model", "temperature", "worn", "powered on", "media errors", "health"], smartRows)) +
      section("btrfs errors and checks", table(["filesystem", ...h, "errors", "last check", ""], btrfsRows))
    );
  }

  private shares(): string {
    const e = escapeHtml;
    const du = this.snap.sizes.nest?.shares_du;
    const snaps = new Map((du?.snapshots ?? []).map((s) => [s.share, s]));
    const taken = new Set(this.takenShares());
    const rows = [...(du?.live ?? [])]
      .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
      .map((s) => {
        const sn = snaps.get(s.share);
        const kept = taken.has(s.share) ? pill("ok", "backed up") : pill("none", s.share === "@cache-chunks" ? "not backed up" : "retired");
        return [
          e(s.share),
          e(size(s.total)),
          e(size(s.exclusive)),
          String(sn?.count ?? 0),
          e(sn ? size(sn.exclusive) : "—"),
          e(change(this.growth((r) => r.shares?.[s.share]))),
          spark(this.series((r) => r.shares?.[s.share])),
          kept,
        ];
      });
    const measured = this.snap.sizes.nest?.at;
    return section(
      "Shares on nest",
      table(["share", "size", "its own", "snapshots", "held by snapshots", "7 days", "7 days", ""], rows, [1, 2, 3, 4, 5]),
      undefined,
      measured ? `measured ${ago(measured, this.snap.now)}` : "not measured yet",
    );
  }

  private backups(hosts: readonly string[]): string {
    const e = escapeHtml;
    let body = "";
    if (hosts.includes("nest")) {
      const pulled = Object.entries(this.snap.targets)
        .filter(([, t]) => t.kind === "btrbk" && t.state !== "removed")
        .map(([n]) => n);
      const got = new Map(pulled.map((n) => [n, this.copies(n)]));
      const rows = btrbkShares(this.snap.hosts.nest, this.snap.now).map(({ share, snap, count, retired }) => {
        if (retired) {
          return [dot("none") + e(share), e(ago(snap, this.snap.now)), String(count), ...pulled.map(() => "—"), pill("none", "retired")];
        }
        const states: State[] = [snap && this.snap.now - snap < 2 * 3600 ? "ok" : "fail"];
        const cells = pulled.map((n) => {
          const [copy, cnt] = got.get(n)?.[share] ?? [null, 0];
          states.push(copy === null ? "warn" : this.snap.now - copy > 36 * 3600 ? "fail" : "ok");
          return e(copy ? `${ago(copy, this.snap.now)} · ${cnt}` : "none yet");
        });
        const st = worst(states);
        return [dot(st) + e(share), e(ago(snap, this.snap.now)), String(count), ...cells, pill(st)];
      });
      const matching = this.matching(["backups", ...pulled], ["nest", "dump"]).map((p) => p.state);
      body += section(
        "Snapshots on nest, and copies on each dump target",
        table(["share", "newest snapshot", "snapshots", ...pulled.map((n) => `on ${n}`), ""], rows, [2]),
        worst(matching.length ? matching : ["ok"]),
        "copies: newest · how many",
      );
    }
    const jobs = allTimers(this.snap.hosts, hosts).filter(([, , t]) => BACKUP_JOB_RE.test(t.activates ?? ""));
    body += section("Backup jobs", this.timerTable(jobs), this.stateOf(["backups"], hosts), hosts === NEST ? "nest's own" : "every machine and container");
    return body;
  }

  private targetTile(name: string, link = true): string {
    const e = escapeHtml;
    const t = this.snap.targets[name];
    const report = this.snap.dumped[name] ?? {};
    const st = this.snap.manager.targets?.[name] ?? {};
    const removed = t.state === "removed";
    const state: State = removed ? "none" : this.stateOf([name], DUMP);
    const labelMap: Record<string, string> = { ready: "ready", "pick-disk": "pick a disk", error: "error", wiped: "wiped" };
    let label = removed ? "removed" : labelMap[st.state ?? ""] ?? "setting up";
    if (label === "ready" && (state === "warn" || state === "fail")) label = state === "fail" ? "failing" : "look at it";
    const rows: [string, string][] = [
      ["kind", e(t.kind === "btrbk" ? "disk over SSH" : "restic repository")],
      ["where", e(t.host || t.repository || "?")],
    ];
    if (t.kind === "btrbk") {
      const disk = report.disk;
      rows.push(["disk", disk?.size ? `${bar(disk.used / disk.size)[0]} <span class=mute>${size(disk.used)} of ${size(disk.size)}</span>` : "—"]);
      rows.push(["last push", e(report.push ? `${ago(report.push.at, this.snap.now)}, ${report.push.ok ? "ok" : "failed"}` : "not yet")]);
    } else {
      rows.push(["last backup", e(report.restic ? `${ago(report.restic.at, this.snap.now)}, ${report.restic.ok ? "ok" : "failed"}` : "not yet")]);
    }
    rows.push(["keeps", e(t.keep || "—")]);
    return tile(name, rows, state, { href: link ? `/dump/${name}` : undefined, note: pill(state, label) });
  }

  private form(action: string, fields: string, button: string, danger = false): string {
    const e = escapeHtml;
    return `<form method=post action="${e(action)}" class=card style="max-width:720px;margin:0;border:0;padding:0;background:none">${fields}<div class=actions><button class="${danger ? "danger" : ""}">${e(button)}</button></div></form>`;
  }

  private addForm(): string {
    return this.form(
      "/-/dump/add",
      '<div class=options>' +
        '<label class=choice><input type=radio name=kind value=btrbk checked> <b>A disk in a machine</b>' +
        '<span>nest reaches it over SSH, formats the disk you pick and pushes btrbk copies each night</span></label>' +
        '<label class=choice><input type=radio name=kind value=restic> <b>A repository online</b>' +
        '<span>restic, encrypted on nest: Google Drive, OneDrive, B2 or anything rclone reaches</span></label></div>' +
        '<div class=fields>' +
        '<label for=t-name>name</label><input id=t-name name=name required pattern="[a-z0-9][a-z0-9-]{0,30}" placeholder="pc2">' +
        '<label class=for-btrbk for=t-host>machine</label><input class=for-btrbk id=t-host name=host placeholder="pc2.netbird">' +
        '<label class=for-btrbk for=t-user>its user</label><input class=for-btrbk id=t-user name=user value="dump">' +
        '<label class=for-restic for=t-repo>repository</label><input class=for-restic id=t-repo name=repository placeholder="rclone:gdrive:dump">' +
        '<label for=t-keep>keep</label><input id=t-keep name=keep value="14d 8w 12m"></div>',
      "Add target",
    );
  }

  private setupHelp(): string {
    const e = escapeHtml;
    const key = this.snap.manager.key || "nest has not made its key yet";
    return (
      "<p>nest logs in as <code>dump</code> with its key, limited to btrbk's filtered commands under <code>/mnt/dump</code> and the <code>dump-target</code> helper (probe, format a confirmed blank disk, mount, report, wipe).</p>" +
      `<div class=key-box><pre id=dumpkey>${e(key)}</pre><button type=button class="ghost small" data-copy=dumpkey>copy</button></div>` +
      '<ol class=steps><li><b>NixOS:</b> <code>bresilla.dump.target</code> on that machine, as in <code>devices/tron/default.nix</code>.</li>' +
      '<li><b>Anything else:</b> the same by hand: the key with <code>restrict,command=</code> and <code>from=</code>, and <code>shared/services/dump/target.sh</code> as the helper.</li>' +
      '<li><b>NetBird:</b> a rule letting nest reach it on port 22.</li></ol>'
    );
  }

  private dump(): string {
    const e = escapeHtml;
    const allNames = Object.keys(this.snap.targets);
    const active = allNames.filter((n) => this.snap.targets[n].state !== "removed");
    const removed = allNames.filter((n) => !active.includes(n));
    let body = "";
    if (this.admin) {
      body +=
        '<div class=actions style="margin-bottom:var(--s4)">' +
        reveal(this.assets, "Add a target", this.addForm()) +
        reveal(this.assets, "Getting a machine ready", this.setupHelp(), { ico: "key", kind: "ghost" }) +
        "</div>";
    }
    body += active.length
      ? `<div class=grid>${active.map((n) => this.targetTile(n)).join("")}</div>`
      : '<div class="card empty">no targets yet: add one above</div>';
    const listing = [...this.matching(allNames, DUMP)]
      .sort((a, b) => RANK[b.state] - RANK[a.state])
      .map((p) => `<li>${dot(p.state)}${e(p.text)}<a href="/dump/${e(p.topic)}">${e(p.topic)}</a></li>`)
      .join("");
    if (listing) body += section("To look at", `<ul class=problems>${listing}</ul>`, this.stateOf(allNames, DUMP));
    if (removed.length) {
      body += section(
        "Removed",
        table(
          ["target", "where", ""],
          removed.map((n) => [
            `<a href="/dump/${e(n)}">${e(n)}</a>`,
            e(this.snap.targets[n].host || this.snap.targets[n].repository || "?"),
            pill("none", "removed"),
          ]),
        ),
        undefined,
        "copies stay where they are until forgotten or wiped",
      );
    }
    if (!this.admin) body += "<p class=mute>Only status admins on gate.bresilla.com can add or remove targets.</p>";
    return body;
  }

  private diskPicker(name: string, st: ManagerTargetState): string {
    const e = escapeHtml;
    const options = (st.disks ?? [])
      .map((d) => {
        const facts = `${size(d.size)} · serial ${d.serial || "?"} · ${d.path || ""}`;
        if (d.blank && d.id) {
          return `<label class=choice><input type=radio name=disk value="${e(d.id)}" required> <b>${e(d.model || "disk")}</b><span>${e(facts)} · blank</span></label>`;
        }
        return `<label class="choice off"><input type=radio disabled> <b>${e(d.model || "disk")}</b><span>${e(facts)} · in use, not offered</span></label>`;
      })
      .join("");
    return this.form(
      `/-/dump/disk/${name}`,
      `<div class=options>${options || "<p class=mute>nest found no disks yet</p>"}</div>` +
        '<div class=fields><label for=d-confirm>serial, to confirm</label><input id=d-confirm name=confirm required autocomplete=off placeholder="the disk\'s serial, as shown"></div>' +
        "<p class=mute>The disk picked is wiped: LVM and btrfs go on it, then nest starts sending copies.</p>",
      "Wipe and use this disk",
      true,
    );
  }

  private target(name: string): string {
    const e = escapeHtml;
    const t = this.snap.targets[name];
    const report = this.snap.dumped[name] ?? {};
    const st = this.snap.manager.targets?.[name] ?? {};
    const removed = t.state === "removed";
    let body = "";
    if (this.admin) {
      let acts = "";
      if (removed) {
        acts += reveal(
          this.assets,
          "Forget it",
          this.form(`/-/dump/forget/${name}`, "<p>Drops it from the list. Nothing on the disk or repository changes.</p>", "Forget"),
          { ico: "x", kind: "ghost" },
        );
      } else {
        const wipe =
          t.kind === "btrbk"
            ? '<div class=fields><label for=r-wipe>also wipe the disk</label><input id=r-wipe name=wipe autocomplete=off placeholder="type its serial to wipe it"></div>'
            : "";
        acts += reveal(
          this.assets,
          "Remove",
          this.form(`/-/dump/remove/${name}`, `<p>nest stops sending copies here; what is there stays, unless you wipe it.</p>${wipe}`, "Remove", true),
          { ico: "trash", kind: "danger" },
        );
      }
      body += `<div class=actions style="margin-bottom:var(--s4)">${acts}</div>`;
    }
    body += `<div class=grid>${this.targetTile(name, false)}</div>`;
    if (st.detail && st.state !== "ready" && st.state !== "pick-disk") body += `<div class=flash>${e(st.detail)}</div>`;
    if (removed) return body;
    if (t.kind === "btrbk") {
      if (st.state === "pick-disk") {
        body += section("Pick its disk", this.admin ? this.diskPicker(name, st) : "<p class=mute>A status admin picks the disk here.</p>", "warn");
      }
      if (st.state === "ready") {
        const rows = Object.entries(this.copies(name))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([share, [copy, count]]) => {
            const cState: State = copy === null ? "warn" : this.snap.now - copy > 36 * 3600 ? "fail" : "ok";
            return [dot(cState) + e(share), e(when(copy)), e(copy ? ago(copy, this.snap.now) : "none yet"), String(count), pill(cState)];
          });
        body += section(`Copies on ${name}`, table(["share", "newest copy", "", "copies", ""], rows, [3]), this.stateOf([name], DUMP), `/mnt/dump/${name}/nest on ${t.host}`);
        const push = report.push;
        body += section(
          "Last push",
          `<pre>${e((push?.output ?? []).join("\n")) || "not yet"}</pre>`,
          push ? (push.ok ? "ok" : "fail") : undefined,
          push ? ago(push.at, this.snap.now) : "",
        );
      }
    } else {
      const last = report.restic;
      body += section(
        "Last backup",
        `<pre>${e((last?.output ?? []).join("\n")) || "not yet"}</pre>`,
        last ? (last.ok ? "ok" : "fail") : undefined,
        "rclone logs in once on nest: sudo rclone config --config /var/lib/dump/rclone.conf",
      );
    }
    return body;
  }

  private renderBand(sectionKey: string, activeTab: string): string {
    const e = escapeHtml;
    const sec = Object.values(this.views)
      .flatMap((l) => l.sections)
      .find((s) => s.key === sectionKey)!;
    const seen = new Set<string>();
    const items: TabItem[] = sec.tabs.map((tab) => {
      const found = this.matching(tab.topics, tab.hosts);
      for (const p of found) seen.add(p.text);
      const fails = found.filter((p) => p.state === "fail").length;
      const warns = found.filter((p) => p.state === "warn").length;
      return [`/${sec.key}/${tab.key}`, tab.label, tab.icon, fails || warns || "", fails ? "fail" : "warn", tab.key === activeTab];
    });
    const mine = this.snap.problems.filter((p) => seen.has(p.text));
    const fails = mine.filter((p) => p.state === "fail").length;
    const warns = mine.filter((p) => p.state === "warn").length;
    const covered = new Set(sec.tabs.flatMap((t) => [...t.hosts]));
    const ages: string[] = [];
    for (const h of HOSTS) {
      if (covered.has(h)) ages.push(`${h} ${ago(this.snap.hosts[h]?.at, this.snap.now)}`);
    }
    if (covered.has("dump")) {
      for (const [n, t] of Object.entries(this.snap.targets)) {
        if (t.state !== "removed") ages.push(`${n} ${ago(this.snap.dumped[n]?.at, this.snap.now)}`);
      }
    }
    const summary =
      pill(fails ? "fail" : "ok", `${fails} failed`) +
      pill(warns ? "warn" : "ok", `${warns} to look at`) +
      (ages.length ? `<span class=mute>reported ${e(ages.join(" · "))}</span>` : "") +
      viewSwitch(this.assets, sec.view);
    return band(this.assets, sec.title, sec.icon, { summary, items });
  }

  render(sectionKey: string, tabKey: string, flash = ""): { title: string; view: ViewLayout; body: string } | null {
    const sec = Object.values(this.views)
      .flatMap((l) => l.sections)
      .find((s) => s.key === sectionKey);
    if (!sec) return null;
    const tab = sec.tabs.find((t) => t.key === tabKey);
    if (!tab) return null;

    let content = "";
    if (tab.draw.startsWith("target:")) content = this.target(tab.draw.slice("target:".length));
    else if (tab.draw === "overview") content = this.overview(tab.hosts, sec.view);
    else if (tab.draw === "machine") content = this.machine(tab.hosts);
    else if (tab.draw === "containers") content = this.containers();
    else if (tab.draw === "timers") content = this.timers(tab.hosts);
    else if (tab.draw === "sites") content = this.sites();
    else if (tab.draw === "cache") content = this.cache();
    else if (tab.draw === "nix") content = this.nix(tab.hosts);
    else if (tab.draw === "disks") content = this.disks(tab.hosts);
    else if (tab.draw === "shares") content = this.shares();
    else if (tab.draw === "backups") content = this.backups(tab.hosts);
    else if (tab.draw === "dump") content = this.dump();

    const note = flash ? `<div class=flash>${escapeHtml(flash)}</div>` : "";
    return {
      title: `${tab.label} · ${sec.title}`,
      view: sec.view,
      body: this.renderBand(sectionKey, tabKey) + note + content,
    };
  }
}

export function renderStatusPage(
  assets: SiteUiAssets,
  snap: StatusSnapshot,
  opts: {
    sectionKey: string;
    tabKey: string;
    user: string | null;
    admin: boolean;
    here: string;
    flash?: string;
  },
): { title: string; html: string } | null {
  const renderer = new ReportRenderer(assets, snap, opts.admin);
  const rendered = renderer.render(opts.sectionKey, opts.tabKey, opts.flash);
  if (!rendered) return null;
  const views = buildViews(snap.targets);
  const links: NavLink[] = views[rendered.view].sections.map((s) => [s.key, `/${s.key}`, s.title]);
  return {
    title: rendered.title,
    html: renderPage(assets, {
      site: "status",
      title: rendered.title,
      body: rendered.body,
      links,
      active: opts.sectionKey,
      user: opts.user,
      here: opts.here,
      extraCss: statusCss,
      extraScript: AUTO_RELOAD_SCRIPT,
    }),
  };
}

export function renderStatusErrorPage(
  assets: SiteUiAssets,
  snap: StatusSnapshot,
  opts: { title: string; message: string; view: ViewLayout; active?: string; user: string | null; here: string },
): string {
  const views = buildViews(snap.targets);
  const links: NavLink[] = views[opts.view].sections.map((s) => [s.key, `/${s.key}`, s.title]);
  const body = (opts.user ? viewSwitch(assets, opts.view) : "") + `<div class="card empty">${escapeHtml(opts.message)}</div>`;
  return renderPage(assets, {
    site: "status",
    title: opts.title,
    body,
    links,
    active: opts.active ?? "",
    user: opts.user,
    here: opts.here,
    extraCss: statusCss,
    extraScript: AUTO_RELOAD_SCRIPT,
  });
}
