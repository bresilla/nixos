import type { NavLink } from "../../../lib";

export const SOURCE_URL = "https://github.com/bresilla/searx";

export const CATEGORIES = [
  ["general", "Web", "search"],
  ["images", "Images", "image"],
  ["videos", "Videos", "play"],
  ["forums", "Forums", "user"],
  ["models", "3D", "box"],
  ["science", "Papers", "book"],
] as const;

export type SearchCategory = (typeof CATEGORIES)[number][0];

export const KNOWN_CATEGORIES = new Set<string>(CATEGORIES.map((c) => c[0]));

export const SITE_TABS: Record<string, readonly string[]> = {
  forums: ["reddit.com", "news.ycombinator.com", "lobste.rs", "lemmy.world", "stackexchange.com", "stackoverflow.com", "discourse.nixos.org"],
  models: ["sketchfab.com", "turbosquid.com", "cgtrader.com", "printables.com", "thingiverse.com", "polyhaven.com", "free3d.com", "cults3d.com", "blendswap.com", "makerworld.com"],
};

export const BANGS: Record<string, string> = {
  git: "https://git.bresilla.com/explore/repos?q={}",
  work: "https://work.bresilla.com/search?q={}",
  nix: "https://search.nixos.org/packages?channel=unstable&query={}",
  nixo: "https://search.nixos.org/options?channel=unstable&query={}",
  hm: "https://home-manager-options.extranix.com/?release=master&query={}",
  dot: "https://github.com/search?type=code&q=repo%3Abresilla%2Fnixos+{}",
};

export const TIMES = [
  ["", "Any time"],
  ["day", "Past day"],
  ["week", "Past week"],
  ["month", "Past month"],
  ["year", "Past year"],
] as const;

export const SEARCH_LINKS: readonly NavLink[] = [
  ["search", "/", "Search"],
  ["sites", "/sites", "Sites"],
  ["engines", "/engines", "Engines"],
];

export const ELSEWHERE: readonly (readonly [string, string])[] = [
  ["Wikipedia", "https://en.wikipedia.org/wiki/Special:Search?search="],
  ["GitHub", "https://github.com/search?q="],
  ["YouTube", "https://www.youtube.com/results?search_query="],
  ["Reddit", "https://www.reddit.com/search/?q="],
  ["Maps", "https://www.openstreetmap.org/search?query="],
  ["Google", "https://www.google.com/search?q="],
];

export const FEATURES = [
  ["answers", "Worked-out answers", "Arithmetic, units, time zones, colours and hashes above the results."],
  ["ai", "Quick answer", "The ✦ box: a model writes an answer from the top results, with citations."],
  ["ai_auto", "Ask automatically", "Start the quick answer by itself when the search ends with ?."],
  ["strips", "Images and videos in Web", "A strip of pictures and three videos between the web results."],
  ["yours", "Yours", "My gitea repositories and work's projects, tasks and plans above the results."],
  ["group", "Group by site", "Later results from the same site go under the first one as links."],
  ["tools", "Archived and read links", "The Wayback copy, and the page's text in the side panel."],
  ["rank", "Raise, lower, block", "The buttons on each result; the sites page keeps working either way."],
] as const;

export type FeatureKey = (typeof FEATURES)[number][0];
export type SiteVerdict = "raise" | "lower" | "block";

export interface UserPrefs {
  answers: boolean;
  ai: boolean;
  ai_auto: boolean;
  strips: boolean;
  yours: boolean;
  group: boolean;
  tools: boolean;
  rank: boolean;
  ollama: string;
  model: string;
  off: string[];
}

export function defaultPrefs(ollama = "", model = "qwen3:8b"): UserPrefs {
  return {
    answers: true,
    ai: true,
    ai_auto: true,
    strips: true,
    yours: true,
    group: true,
    tools: true,
    rank: true,
    ollama,
    model,
    off: [],
  };
}

export interface UserHistory {
  on: boolean;
  items: string[];
}

export interface WebResult {
  title?: string;
  url?: string;
  content?: string;
  publishedDate?: string;
  author?: string;
  engine?: string;
  engines?: string[];
  thumbnail?: string;
  thumbnail_src?: string;
  img_src?: string;
  template?: string;
  resolution?: string;
  img_format?: string;
  metadata?: string | Record<string, string>;
  _verdict?: SiteVerdict | null;
  _more?: WebResult[];
}

export interface PaperResult {
  title: string;
  url: string;
  abstract: string;
  year: number | null;
  type: string;
  venue: string;
  cites: number;
  pdf: string;
  doi: string;
  authors: string[];
}

export interface ModelResult {
  title: string;
  url: string;
  thumb: string;
  by: string;
  likes: number;
  note: string;
  site: string;
}

export interface OwnItem {
  title: string;
  url: string;
  kind: "repo" | "project" | "task" | "plan";
  note: string;
}

export interface Infobox {
  infobox?: string;
  title?: string;
  content?: string;
  img_src?: string;
  engine?: string;
  attributes?: Record<string, string> | { label: string; value: string }[];
  urls?: { title: string; url: string }[];
}

export interface EngineInfo {
  name: string;
  enabled: boolean;
  categories: string[];
}

export interface ReadResult {
  title?: string;
  site?: string;
  url: string;
  blocks?: [string, string][];
  error?: string;
}

export interface QueryPayload {
  status: number;
  redirect: string | null;
  results: (WebResult | PaperResult | ModelResult)[];
  number_of_results: number;
  answers: (string | { answer?: string; content?: string; url?: string })[];
  corrections: string[];
  suggestions: string[];
  infoboxes: Infobox[];
  unresponsive_engines: (string | string[])[];
  strips: {
    images: WebResult[];
    videos: WebResult[];
    own: OwnItem[];
  };
}
