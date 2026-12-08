import { ICONS, SERVICES, type ServiceEntry } from "../tokens";

const ICON_WRAP = (name: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

let backdrop: HTMLDialogElement | null = null;
let input: HTMLInputElement | null = null;
let listEl: HTMLDivElement | null = null;
let previousFocus: HTMLElement | null = null;
let activeIndex = 0;
let visibleItems: HTMLElement[] = [];
let keyBound = false;

function currentSiteId(): string {
  const host = typeof location !== "undefined" ? location.hostname : "";
  const match = SERVICES.find((s) => s.host === host);
  if (match) return match.id;
  const brand = document.querySelector("header > a, header.site > a")?.textContent?.trim();
  return brand || "";
}

function renderItems(query: string): void {
  if (!listEl) return;
  const q = query.trim().toLowerCase();
  const here = currentSiteId();
  const matched = SERVICES.filter((s) => {
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.host.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.scope.includes(q)
    );
  });

  listEl.innerHTML = "";
  visibleItems = [];

  const groups: Array<[string, ServiceEntry[]]> = [
    ["Public", matched.filter((s) => s.scope === "public")],
    ["Overlay \u00b7 NetBird", matched.filter((s) => s.scope === "overlay")],
  ];

  for (const [label, entries] of groups) {
    if (entries.length === 0) continue;
    const heading = document.createElement("div");
    heading.className = "site-palette-group";
    heading.textContent = label;
    listEl.append(heading);

    for (const entry of entries) {
      const link = document.createElement("a");
      link.className = "site-palette-item";
      link.href = entry.url;
      link.setAttribute("role", "option");
      link.setAttribute("aria-label", entry.name);
      link.setAttribute("aria-description", `${entry.description} · ${entry.host}`);
      link.dataset.serviceId = entry.id;
      link.id = `site-option-${entry.id}`;

      const isHere = entry.id === here;
      link.innerHTML = `${ICON_WRAP(entry.icon)}<span class="site-palette-name"></span><span class="site-palette-desc"></span><span class="site-palette-meta"></span>`;
      (link.querySelector(".site-palette-name") as HTMLElement).textContent = entry.name;
      (link.querySelector(".site-palette-desc") as HTMLElement).textContent = entry.description;
      const meta = link.querySelector(".site-palette-meta") as HTMLElement;
      if (isHere) {
        link.setAttribute("aria-current", "page");
        const badge = document.createElement("span");
        badge.className = "site-palette-here";
        badge.textContent = "here";
        meta.append(badge);
      } else {
        meta.textContent = entry.host;
      }

      const idx = visibleItems.length;
      link.addEventListener("mouseenter", () => setActive(idx));
      link.addEventListener("focus", () => setActive(idx));
      listEl.append(link);
      visibleItems.push(link);
    }
  }

  if (visibleItems.length === 0) {
    const empty = document.createElement("div");
    empty.className = "site-palette-empty";
    empty.textContent = "No matching services";
    listEl.append(empty);
    activeIndex = -1;
    input?.removeAttribute("aria-activedescendant");
    return;
  }

  setActive(0);
}

function setActive(index: number): void {
  if (visibleItems.length === 0) return;
  activeIndex = ((index % visibleItems.length) + visibleItems.length) % visibleItems.length;
  input?.setAttribute("aria-activedescendant", visibleItems[activeIndex].id);
  visibleItems.forEach((el, i) => {
    const on = i === activeIndex;
    el.classList.toggle("active", on);
    el.setAttribute("aria-selected", String(on));
    if (on) el.scrollIntoView({ block: "nearest" });
  });
}

function ensureDom(): void {
  if (backdrop) return;
  backdrop = document.createElement("dialog");
  backdrop.className = "site-palette-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-label", "Switch service");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.innerHTML = `
    <div class="site-palette">
      <div class="site-palette-head">
        ${ICON_WRAP("search")}
        <input class="site-palette-input" type="search" role="combobox" aria-label="Find a service" aria-autocomplete="list" aria-expanded="true" aria-controls="site-palette-results" placeholder="Search\u2026" autocomplete="off" spellcheck="false" />
        <span class="site-palette-kbd">Esc</span>
      </div>
      <div class="site-palette-list" id="site-palette-results" role="listbox" aria-label="Services"></div>
    </div>
  `;

  input = backdrop.querySelector<HTMLInputElement>(".site-palette-input");
  listEl = backdrop.querySelector<HTMLDivElement>(".site-palette-list");
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) closePalette();
  });
  backdrop.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePalette();
  });

  input?.addEventListener("input", () => renderItems(input?.value || ""));
  backdrop.addEventListener("keydown", (event) => {
    const last = visibleItems[visibleItems.length - 1] ?? input;
    if (event.key === "Tab" && event.target === (event.shiftKey ? input : last)) {
      event.preventDefault();
      (event.shiftKey ? last : input)?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(activeIndex + (event.key === "ArrowDown" ? 1 : -1));
      if (event.target !== input) visibleItems[activeIndex]?.focus();
    } else if (event.key === "Enter" && event.target === input && visibleItems[activeIndex]) {
      event.preventDefault();
      const target = visibleItems[activeIndex] as HTMLAnchorElement;
      if (event.metaKey || event.ctrlKey) {
        window.open(target.href, "_blank", "noopener");
      } else {
        window.location.assign(target.href);
      }
      closePalette();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePalette();
    }
  });

  document.body.append(backdrop);
}

export function openPalette(): void {
  ensureDom();
  if (!backdrop || !input || backdrop.open) return;
  previousFocus = document.activeElement as HTMLElement | null;
  backdrop.showModal();
  input.value = "";
  renderItems("");
  input.focus({ preventScroll: true });
}

export function closePalette(): void {
  if (!backdrop?.open) return;
  backdrop.close();
  previousFocus?.focus?.({ preventScroll: true });
  previousFocus = null;
}

export function togglePalette(): void {
  if (backdrop?.open) closePalette();
  else openPalette();
}

export function bindPaletteShortcuts(): void {
  if (keyBound) return;
  keyBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      togglePalette();
    } else if (event.key === "Escape" && backdrop?.open) {
      event.preventDefault();
      closePalette();
    }
  });
}

/* Moves an anchor's logo into a shared switcher button so the logo opens the palette and the label stays a home link. */
export function mountSwitcher(anchorSelector: string): HTMLButtonElement | null {
  const anchor = document.querySelector(anchorSelector);
  if (!anchor || anchor.parentElement?.querySelector(".site-switch-btn")) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "site-logo site-switch-btn";
  button.setAttribute("data-site-switcher", "");
  button.setAttribute("aria-label", "Switch service");
  button.setAttribute("title", "Switch service (Ctrl+K)");
  const mark = anchor.querySelector("img, svg");
  if (mark) {
    button.append(mark);
  } else {
    button.classList.add("site-switch-compact");
    button.innerHTML = ICON_WRAP("overview");
  }
  anchor.before(button);
  return button;
}
