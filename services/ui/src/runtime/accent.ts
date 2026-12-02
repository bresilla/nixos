import { TOKENS } from "../tokens";

export interface AccentOptions {
  varName?: string;
}

const COOKIE_NAME = "bresilla_hue";
const STORAGE_KEY = "accent-hue";

let currentColour: string | undefined;
let currentHue: string | undefined;
let activeVar = "--accent";

function isSharedDomain(): boolean {
  const host = typeof location !== "undefined" ? location.hostname : "";
  return host === "bresilla.com" || host.endsWith(".bresilla.com");
}

function validHue(value: string | null | undefined): string | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < 360 ? String(n) : null;
}

function readCookie(): string | null {
  try {
    const parts = document.cookie ? document.cookie.split("; ") : [];
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx !== -1 && part.slice(0, idx) === COOKIE_NAME) {
        return validHue(decodeURIComponent(part.slice(idx + 1)));
      }
    }
  } catch {
    return null;
  }
  return null;
}

function writeCookie(hue: string): void {
  try {
    let attrs = `${COOKIE_NAME}=${encodeURIComponent(hue)}; Path=/; SameSite=Lax`;
    if (isSharedDomain()) attrs += "; Domain=.bresilla.com";
    if (typeof location !== "undefined" && location.protocol === "https:") attrs += "; Secure";
    document.cookie = attrs;
  } catch {
    // Ignore cookie errors when storage is restricted.
  }
}

function readStorage(): string | null {
  try {
    return validHue(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStorage(hue: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, hue);
  } catch {
    // Ignore storage errors in private or sandboxed contexts.
  }
}

function randomHue(): string {
  return String(Math.floor(Math.random() * 360));
}

function applyHue(hue: string, varName: string): string {
  activeVar = varName;
  currentHue = hue;
  const colour = `hsl(${hue} ${TOKENS["accent-saturation"]} ${TOKENS["accent-lightness"]})`;
  currentColour = colour;
  const root = document.documentElement.style;
  if (varName === "--accent") {
    root.setProperty("--accent", colour);
  } else {
    root.removeProperty("--accent");
    root.setProperty(varName, colour);
  }
  writeStorage(hue);
  writeCookie(hue);
  return colour;
}

export function accent(options: AccentOptions = {}): string {
  const varName = options.varName || activeVar;
  if (currentColour) {
    if (varName !== activeVar && currentHue) return applyHue(currentHue, varName);
    return currentColour;
  }
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const reload = nav?.type === "reload";
  let hue: string | null = null;
  if (!reload) {
    hue = isSharedDomain() ? (readCookie() ?? readStorage()) : (readStorage() ?? readCookie());
  }
  if (hue === null) hue = randomHue();
  return applyHue(hue, varName);
}

export function reroll(options: AccentOptions = {}): string {
  const varName = options.varName || activeVar;
  let next = randomHue();
  if (currentHue && next === currentHue) next = String((Number(next) + 47) % 360);
  const colour = applyHue(next, varName);
  document.dispatchEvent(new CustomEvent("bresilla:accent", { detail: { hue: next, colour } }));
  return colour;
}

export function currentAccent(): string {
  return currentColour || accent();
}
