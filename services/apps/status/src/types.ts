import type { State } from "../../../lib";

export const HOSTS = ["hive", "nest"] as const;
export const HIVE = ["hive"] as const;
export const NEST = ["nest"] as const;
export const BOTH = HOSTS;
export const DUMP = ["dump"] as const;

export const STALE_SEC = 15 * 60;
export const LIVE_STALE_SEC = 3 * 60;
export const BACKUP_JOB_RE = /backup|btrbk|scrub|keep|dump/;

export const TARGET_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const KEEP_RE = /^(\d{1,4}[hdwmy])( \d{1,4}[hdwmy]){0,5}$/;
export const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
export const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
export const REPOSITORY_RE =
  /^(?!.*\.\.)(?:rclone:[A-Za-z0-9._-]+:[A-Za-z0-9/._-]{0,200}|s3:https:\/\/[A-Za-z0-9._-]+(?::\d{1,5})?\/[A-Za-z0-9/._-]{1,200})$/;

export type ViewLayout = "machine" | "function";

export interface Vitals {
  uptime?: number;
  load?: number[];
  cpus?: number;
  temp?: number | null;
  kernel?: string;
  mem?: { total?: number; available?: number };
}

export interface FailedUnit {
  unit?: string;
  description?: string;
  sub?: string;
}

export interface StorageUnit {
  Id?: string;
  Description?: string;
  ActiveState?: string;
  SubState?: string;
}

export interface TimerEntry {
  activates?: string;
  machine?: string;
  last?: number;
  next?: number;
  service?: { ActiveState?: string; Result?: string };
}

export interface ContainerEntry {
  unit?: string;
  active?: string;
  sub?: string;
}

export interface ContainerStat {
  unit?: string;
  NRestarts?: string | number;
  ActiveEnterTimestamp?: string | number;
  MemoryCurrent?: string | number;
  MemoryPeak?: string | number;
  CPUUsageNSec?: string | number;
  TasksCurrent?: string | number;
}

export interface CertEntry {
  name: string;
  from?: number | null;
  until?: number | null;
  code?: number | null;
  took?: number | null;
  issuer?: string | null;
}

export interface CacheStats {
  chunks?: { state: string; count?: number; size?: number }[];
  week?: { objects?: number; size?: number };
  nars?: { count?: number; size?: number; unheld?: number };
  caches?: { name: string; objects?: number; size?: number; newest?: string }[];
  gc?: { at: number; text: string }[];
}

export interface NixStoreReport {
  size?: number;
  paths?: number;
  gc?: { at: number; text: string }[];
}

export interface DiskEntry {
  target: string;
  source: string;
  used: number;
  avail: number;
  size: number;
}

export interface RaidEntry {
  name: string;
  level?: string;
  state?: string;
  degraded?: string;
  sync?: string;
}

export interface SmartEntry {
  dev: string;
  model?: string;
  usb?: boolean;
  passed?: boolean | null;
  temp?: number | null;
  used?: number | null;
  hours?: number | null;
  media_errors?: number | null;
}

export interface BtrfsErrorEntry {
  mount: string;
  mounted?: boolean;
  errors?: number;
}

export interface HostReport {
  at?: number;
  slow_at?: number;
  live?: boolean;
  vitals?: Vitals;
  failed?: FailedUnit[];
  units?: StorageUnit[];
  timers?: TimerEntry[];
  inner_timers?: TimerEntry[];
  containers?: ContainerEntry[];
  container_stats?: ContainerStat[];
  certs?: CertEntry[];
  cache_stats?: CacheStats;
  pins?: { caches?: string[] }[];
  nix_store?: NixStoreReport;
  disks?: DiskEntry[];
  raid?: RaidEntry[];
  smart?: SmartEntry[];
  btrfs_errors?: BtrfsErrorEntry[];
  scrub?: { mount: string; text?: string }[];
  backups?: { snapshots?: string[]; taken?: string[] };
}

export interface SizesReport {
  at?: number;
  container_disk?: { name: string; size: number }[];
  shares_du?: {
    live?: { share: string; total?: number; exclusive?: number }[];
    snapshots?: { share: string; count?: number; exclusive?: number }[];
  };
}

export interface DumpTarget {
  kind: "btrbk" | "restic";
  host?: string;
  user?: string;
  repository?: string;
  keep?: string;
  state?: "active" | "removed";
  disk?: string;
  serial?: string;
  confirm?: string;
  wipe?: string;
}

export interface ManagerDisk {
  id?: string;
  model?: string;
  size?: number;
  serial?: string;
  path?: string;
  blank?: boolean;
}

export interface ManagerTargetState {
  state?: "ready" | "pick-disk" | "error" | "wiped" | string;
  detail?: string;
  disks?: ManagerDisk[];
}

export interface DumpManager {
  key?: string;
  targets?: Record<string, ManagerTargetState>;
}

export interface DumpTargetReport {
  at?: number;
  mounted?: boolean;
  copies?: string[];
  disk?: { used: number; size: number };
  btrfs_errors?: number;
  push?: { at?: number; ok?: boolean; output?: string[] };
  restic?: { at?: number; ok?: boolean; output?: string[] };
}

export interface HistoryRow {
  at?: number;
  chunks?: number;
  containers?: Record<string, number>;
  cache?: Record<string, number>;
  nix?: Record<string, number>;
  disks?: Record<string, number>;
  shares?: Record<string, number>;
}

export interface StatusProblem {
  state: State;
  topic: string;
  host: string;
  text: string;
}

export interface StatusSnapshot {
  now: number;
  hosts: Record<string, HostReport | null>;
  sizes: Record<string, SizesReport | null>;
  dumped: Record<string, DumpTargetReport | null>;
  history: HistoryRow[];
  targets: Record<string, DumpTarget>;
  manager: DumpManager;
  problems: StatusProblem[];
}

export interface TabDef {
  key: string;
  label: string;
  icon: string;
  draw: string;
  topics: readonly string[];
  hosts: readonly string[];
}

export interface SectionDef {
  view: ViewLayout;
  key: string;
  title: string;
  icon: string;
  tabs: TabDef[];
}

export interface LayoutDef {
  label: string;
  sections: SectionDef[];
}

export function buildViews(targets: Record<string, DumpTarget>): Record<ViewLayout, LayoutDef> {
  const targetNames = Object.keys(targets);
  const dumpTabs: TabDef[] = [
    { key: "overview", label: "Overview", icon: "overview", draw: "dump", topics: ["*"], hosts: DUMP },
    ...targetNames.map((name) => ({
      key: name,
      label: name,
      icon: targets[name]?.kind === "btrbk" ? "drive" : "database",
      draw: `target:${name}`,
      topics: [name],
      hosts: DUMP,
    })),
  ];

  return {
    machine: {
      label: "by machine",
      sections: [
        {
          view: "machine",
          key: "hive",
          title: "hive",
          icon: "server",
          tabs: [
            { key: "overview", label: "Overview", icon: "overview", draw: "overview", topics: ["*"], hosts: HIVE },
            { key: "containers", label: "Containers", icon: "box", draw: "containers", topics: ["containers"], hosts: HIVE },
            { key: "timers", label: "Timers", icon: "clock", draw: "timers", topics: ["timers", "backups"], hosts: HIVE },
            { key: "sites", label: "Sites", icon: "globe", draw: "sites", topics: ["sites"], hosts: HIVE },
            { key: "cache", label: "Cache", icon: "database", draw: "cache", topics: ["cache"], hosts: HIVE },
            { key: "nix", label: "Nix", icon: "snow", draw: "nix", topics: ["nix"], hosts: HIVE },
            { key: "disks", label: "Disks", icon: "disk", draw: "disks", topics: ["disks"], hosts: HIVE },
          ],
        },
        {
          view: "machine",
          key: "nest",
          title: "nest",
          icon: "drive",
          tabs: [
            { key: "overview", label: "Overview", icon: "overview", draw: "overview", topics: ["*"], hosts: NEST },
            { key: "shares", label: "Shares", icon: "folder", draw: "shares", topics: ["shares"], hosts: NEST },
            { key: "backups", label: "Backups", icon: "history", draw: "backups", topics: ["backups"], hosts: NEST },
            { key: "nix", label: "Nix", icon: "snow", draw: "nix", topics: ["nix"], hosts: NEST },
            { key: "disks", label: "Disks", icon: "disk", draw: "disks", topics: ["disks"], hosts: NEST },
          ],
        },
        {
          view: "machine",
          key: "dump",
          title: "dump",
          icon: "drive",
          tabs: dumpTabs,
        },
      ],
    },
    function: {
      label: "by function",
      sections: [
        {
          view: "function",
          key: "servers",
          title: "Servers",
          icon: "server",
          tabs: [
            { key: "overview", label: "Overview", icon: "overview", draw: "overview", topics: ["*"], hosts: BOTH },
            { key: "hive", label: "hive", icon: "server", draw: "machine", topics: ["host"], hosts: HIVE },
            { key: "nest", label: "nest", icon: "server", draw: "machine", topics: ["host"], hosts: NEST },
            { key: "containers", label: "Containers", icon: "box", draw: "containers", topics: ["containers"], hosts: HIVE },
            { key: "timers", label: "Timers", icon: "clock", draw: "timers", topics: ["timers"], hosts: BOTH },
            { key: "sites", label: "Sites", icon: "globe", draw: "sites", topics: ["sites"], hosts: HIVE },
          ],
        },
        {
          view: "function",
          key: "storage",
          title: "Storage",
          icon: "drive",
          tabs: [
            { key: "shares", label: "Shares", icon: "folder", draw: "shares", topics: ["shares"], hosts: NEST },
            { key: "backups", label: "Backups", icon: "history", draw: "backups", topics: ["backups"], hosts: BOTH },
            { key: "dump", label: "Dump", icon: "drive", draw: "dump", topics: targetNames.length ? targetNames : ["dump"], hosts: DUMP },
            { key: "cache", label: "Cache", icon: "database", draw: "cache", topics: ["cache"], hosts: HIVE },
            { key: "nix", label: "Nix", icon: "snow", draw: "nix", topics: ["nix"], hosts: BOTH },
            { key: "disks", label: "Disks", icon: "disk", draw: "disks", topics: ["disks"], hosts: BOTH },
          ],
        },
      ],
    },
  };
}
