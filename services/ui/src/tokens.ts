export type ServiceScope = "public" | "overlay";

export interface ServiceEntry {
  id: string;
  name: string;
  host: string;
  url: string;
  icon: string;
  scope: ServiceScope;
  description: string;
}

export const TOKENS = {
  font: '"Goku", monospace',
  "code-font": '"Goku", ui-monospace, monospace',
  "font-size": "14px",
  "font-small": "13px",
  "font-tiny": "12px",
  "line-height": "1.6",
  "accent-hue": "210",
  "accent-saturation": "65%",
  "accent-lightness": "50%",
  "light-bg": "#ffffff",
  "light-fg": "#1a1a1a",
  "light-mute": "#56616f",
  "light-tint": "5%",
  "dark-bg": "#1e1f20",
  "dark-fg": "#f2f2f2",
  "dark-mute": "#9ca3af",
  "dark-tint": "8%",
  space: "8px",
  radius: "8px",
  "radius-small": "6px",
  "radius-large": "12px",
  "page-width": "1280px",
  "header-height": "51px",
  "context-height": "42px",
  "tab-height": "40px",
  "header-gap": "4px",
  "header-padding": "20px",
  "header-border": "2px",
  "logo-size": "24px",
  "logo-pad-y": "0px",
  "logo-pad-x": "0px",
  "brand-gap": "12px",
  "nav-height": "32px",
  "nav-pad": "12px",
  "nav-radius": "8px",
  "account-gap": "12px",
  "hover-tint": "14%",
  "nav-hover": "9%",
  "nav-active": "18%",
  "sidebar-item-height": "36px",
} as const;

export type Tokens = typeof TOKENS;

export const SERVICES: readonly ServiceEntry[] = [
  { id: "gate", name: "gate", host: "gate.bresilla.com", url: "https://gate.bresilla.com/", icon: "globe", scope: "public", description: "Tunnet dashboard" },
  { id: "git", name: "git", host: "git.bresilla.com", url: "https://git.bresilla.com/", icon: "repo", scope: "overlay", description: "Repositories & wikis" },
  { id: "build", name: "build", host: "build.bresilla.com", url: "https://build.bresilla.com/", icon: "builds", scope: "overlay", description: "CI builds & builders" },
  { id: "cache", name: "cache", host: "cache.bresilla.com", url: "https://cache.bresilla.com/", icon: "database", scope: "overlay", description: "Nix binary caches" },
  { id: "storage", name: "storage", host: "storage.bresilla.com", url: "https://storage.bresilla.com/", icon: "box", scope: "overlay", description: "S3 object storage" },
  { id: "search", name: "search", host: "search.bresilla.com", url: "https://search.bresilla.com/", icon: "search", scope: "overlay", description: "Web & local search" },
  { id: "id", name: "id", host: "id.bresilla.com", url: "https://id.bresilla.com/ui/apps", icon: "user", scope: "overlay", description: "Identity & passkeys" },
  { id: "work", name: "work", host: "work.bresilla.com", url: "https://work.bresilla.com/", icon: "check", scope: "overlay", description: "Projects, tasks & agents" },
  { id: "status", name: "status", host: "status.bresilla.com", url: "https://status.bresilla.com/", icon: "server", scope: "overlay", description: "Hive, nest & backups" },
  { id: "net", name: "net", host: "net.bresilla.com", url: "https://net.bresilla.com/", icon: "globe", scope: "overlay", description: "Innernet peers & ACLs" },
  { id: "vault", name: "vault", host: "vault.bresilla.com", url: "https://vault.bresilla.com/", icon: "private", scope: "overlay", description: "Password vault" },
];

export const ICONS: Record<string, string> = {
  public: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  private: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  pull: '<path d="M7 17a5 5 0 1 1 1-9.9A6 6 0 0 1 19 9a4 4 0 0 1 0 8"/><path d="M12 11v9M9 17l3 3 3-3"/>',
  push: '<path d="M7 17a5 5 0 1 1 1-9.9A6 6 0 0 1 19 9a4 4 0 0 1 0 8"/><path d="M12 20v-9M9 14l3-3 3 3"/>',
  pins: '<path d="M9 3h6l-1 7 4 4H6l4-4zM12 14v7"/>',
  paths: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  repo: '<path d="M4 19V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2"/><path d="M19 19H6"/>',
  builds: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
  attrs: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  drive: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 14h.01M11 14h6"/>',
  database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  snow: '<path d="M12 2v20M4 7l16 10M20 7L4 17"/>',
  disk: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  org: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20c0-3 3-5 6-5s6 2 6 5M14 15c3 0 8 1 8 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
  pin: '<path d="M12 17v5M8 3h8l-1 6 3 4H6l3-4z"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  play: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
  news: '<path d="M5 4h11a2 2 0 0 1 2 2v14H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1z"/><path d="M18 9h2v9a2 2 0 0 1-2 2M8 8h6M8 12h6M8 16h4"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5M8 7h7"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
};

export const PAGE_NAMES = [
  "caches",
  "repositories",
  "builders",
  "settings",
  "new cache",
  "pins",
  "sign in",
  "peers",
  "groups",
  "access",
  "new peer",
] as const;
