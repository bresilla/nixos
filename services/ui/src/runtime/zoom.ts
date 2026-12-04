const COOKIE_NAME = "bresilla_zoom";
const STORAGE_KEY = "site-zoom";
const MAX_AGE = 60 * 60 * 24 * 365;

export const ZOOM_STEPS = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.35, 1.5, 1.75, 2] as const;

let currentScale: number | undefined;
let keysBound = false;

function isSharedDomain(): boolean {
  const host = typeof location !== "undefined" ? location.hostname : "";
  return host === "bresilla.com" || host.endsWith(".bresilla.com");
}

function parseScale(value: string | null | undefined): number | null {
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0.5 || n > 2.5) return null;
  return Math.round(n * 100) / 100;
}

function readCookie(): number | null {
  try {
    const parts = document.cookie ? document.cookie.split("; ") : [];
    for (const part of parts) {
      const idx = part.indexOf("=");
      if (idx !== -1 && part.slice(0, idx) === COOKIE_NAME) {
        return parseScale(decodeURIComponent(part.slice(idx + 1)));
      }
    }
  } catch {
    return null;
  }
  return null;
}

function writeCookie(scale: number): void {
  try {
    let attrs = `${COOKIE_NAME}=${encodeURIComponent(String(scale))}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax`;
    if (isSharedDomain()) attrs += "; Domain=.bresilla.com";
    if (typeof location !== "undefined" && location.protocol === "https:") attrs += "; Secure";
    document.cookie = attrs;
  } catch {
    // Ignore cookie errors when storage is restricted.
  }
}

function readStorage(): number | null {
  try {
    return parseScale(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStorage(scale: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(scale));
  } catch {
    // Ignore storage errors in private or sandboxed contexts.
  }
}

function applyScale(scale: number, persist: boolean): number {
  const clean = parseScale(String(scale)) ?? 1;
  currentScale = clean;
  const style = document.documentElement.style as CSSStyleDeclaration & { zoom: string };
  if (clean === 1) style.removeProperty("zoom");
  else style.setProperty("zoom", String(clean));
  if (persist) {
    writeStorage(clean);
    writeCookie(clean);
  }
  document.dispatchEvent(new CustomEvent("bresilla:zoom", { detail: { scale: clean } }));
  return clean;
}

export function zoom(value?: number): number {
  if (typeof value === "number") return applyScale(value, true);
  const saved = isSharedDomain() ? (readCookie() ?? readStorage()) : (readStorage() ?? readCookie());
  const scale = saved ?? currentScale ?? 1;
  return scale === currentScale ? scale : applyScale(scale, false);
}

export function stepZoom(delta: -1 | 1): number {
  const now = zoom();
  if (delta > 0) {
    const next = ZOOM_STEPS.find((s) => s > now + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    return applyScale(next, true);
  }
  let prev: number = ZOOM_STEPS[0];
  for (const s of ZOOM_STEPS) {
    if (s < now - 0.001) prev = s;
  }
  return applyScale(prev, true);
}

export function resetZoom(): number {
  return applyScale(1, true);
}

export function bindZoomShortcuts(): void {
  if (keysBound) return;
  keysBound = true;
  const sync = () => { zoom(); };
  window.addEventListener("focus", sync);
  window.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) sync();
  });
  window.addEventListener("storage", event => {
    if (event.key === STORAGE_KEY || event.key === null) sync();
  });
  window.cookieStore?.addEventListener("change", event => {
    if (event.changed.some(cookie => cookie.name === COOKIE_NAME) ||
        event.deleted.some(cookie => cookie.name === COOKIE_NAME)) sync();
  });
  let wheelDelta = 0;
  let lastWheel = 0;
  document.addEventListener("wheel", event => {
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
        event.defaultPrevented || !event.cancelable || !event.deltaY) return;
    event.preventDefault();
    if (event.timeStamp - lastWheel > 200 || Math.sign(event.deltaY) !== Math.sign(wheelDelta)) wheelDelta = 0;
    lastWheel = event.timeStamp;
    wheelDelta += event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(wheelDelta) < 40) return;
    stepZoom(wheelDelta < 0 ? 1 : -1);
    wheelDelta = 0;
  }, { passive: false });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") {
      event.preventDefault();
      stepZoom(1);
    } else if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") {
      event.preventDefault();
      stepZoom(-1);
    } else if (event.key === "0" || event.code === "Numpad0") {
      event.preventDefault();
      resetZoom();
    }
  });
}
