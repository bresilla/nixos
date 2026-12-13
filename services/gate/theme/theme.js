(() => {
  var { defineProperty: __defProp, getOwnPropertyNames: __getOwnPropNames, getOwnPropertyDescriptor: __getOwnPropDesc } = Object, __hasOwnProp = Object.prototype.hasOwnProperty;
  function __accessProp(key) {
    return this[key];
  }
  var __toCommonJS = (from) => {
    var entry = (__moduleCache ??= /* @__PURE__ */ new WeakMap).get(from), desc;
    if (entry)
      return entry;
    if (entry = __defProp({}, "__esModule", { value: !0 }), from && typeof from === "object" || typeof from === "function") {
      for (var key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(entry, key))
          __defProp(entry, key, {
            get: __accessProp.bind(from, key),
            enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
          });
    }
    return __moduleCache.set(from, entry), entry;
  }, __moduleCache;

  // services/ui/src/runtime/index.ts
  var exports_runtime = {};

  // services/ui/src/tokens.ts
  var TOKENS = {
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
    "sidebar-item-height": "36px"
  }, SERVICES = [
    { id: "warp", name: "warp", host: "warp.bresilla.com", url: "https://warp.bresilla.com/", icon: "globe", scope: "overlay", description: "Warp mesh & tunnels" },
    { id: "veco", name: "veco", host: "veco.bresilla.com", url: "https://veco.bresilla.com/", icon: "repo", scope: "overlay", description: "Repositories & wikis" },
    { id: "cast", name: "cast", host: "cast.bresilla.com", url: "https://cast.bresilla.com/", icon: "builds", scope: "overlay", description: "CI builds & builders" },
    { id: "bank", name: "bank", host: "bank.bresilla.com", url: "https://bank.bresilla.com/", icon: "database", scope: "overlay", description: "Nix binary caches" },
    { id: "silo", name: "silo", host: "silo.bresilla.com", url: "https://silo.bresilla.com/", icon: "box", scope: "overlay", description: "S3 object storage" },
    { id: "gate", name: "gate", host: "gate.bresilla.com", url: "https://gate.bresilla.com/ui/apps", icon: "user", scope: "overlay", description: "Identity & passkeys" },
    { id: "info", name: "info", host: "info.bresilla.com", url: "https://info.bresilla.com/", icon: "server", scope: "overlay", description: "Hive, nest & backups" }
  ], ICONS = {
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
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>'
  };

  // services/ui/src/runtime/accent.ts
  var COOKIE_NAME = "bresilla_hue", STORAGE_KEY = "accent-hue", currentColour, currentHue, activeVar = "--accent";
  function isSharedDomain() {
    let host = typeof location < "u" ? location.hostname : "";
    return host === "bresilla.com" || host.endsWith(".bresilla.com");
  }
  function validHue(value) {
    if (!value)
      return null;
    let n = Number(value);
    return Number.isInteger(n) && n >= 0 && n < 360 ? String(n) : null;
  }
  function readCookie() {
    try {
      let parts = document.cookie ? document.cookie.split("; ") : [];
      for (let part of parts) {
        let idx = part.indexOf("=");
        if (idx !== -1 && part.slice(0, idx) === COOKIE_NAME)
          return validHue(decodeURIComponent(part.slice(idx + 1)));
      }
    } catch {
      return null;
    }
    return null;
  }
  function writeCookie(hue) {
    try {
      let attrs = `${COOKIE_NAME}=${encodeURIComponent(hue)}; Path=/; SameSite=Lax`;
      if (isSharedDomain())
        attrs += "; Domain=.bresilla.com";
      if (typeof location < "u" && location.protocol === "https:")
        attrs += "; Secure";
      document.cookie = attrs;
    } catch {}
  }
  function readStorage() {
    try {
      return validHue(localStorage.getItem(STORAGE_KEY));
    } catch {
      return null;
    }
  }
  function writeStorage(hue) {
    try {
      localStorage.setItem(STORAGE_KEY, hue);
    } catch {}
  }
  function randomHue() {
    return String(Math.floor(Math.random() * 360));
  }
  function applyHue(hue, varName) {
    activeVar = varName, currentHue = hue;
    let colour = `hsl(${hue} ${TOKENS["accent-saturation"]} ${TOKENS["accent-lightness"]})`;
    currentColour = colour;
    let root = document.documentElement.style;
    if (varName === "--accent")
      root.setProperty("--accent", colour);
    else
      root.removeProperty("--accent"), root.setProperty(varName, colour);
    return writeStorage(hue), writeCookie(hue), colour;
  }
  function accent(options = {}) {
    let varName = options.varName || activeVar;
    if (currentColour) {
      if (varName !== activeVar && currentHue)
        return applyHue(currentHue, varName);
      return currentColour;
    }
    let reload = performance.getEntriesByType("navigation")[0]?.type === "reload", hue = null;
    if (!reload)
      hue = isSharedDomain() ? readCookie() ?? readStorage() : readStorage() ?? readCookie();
    if (hue === null)
      hue = randomHue();
    return applyHue(hue, varName);
  }
  function reroll(options = {}) {
    let varName = options.varName || activeVar, next = randomHue();
    if (currentHue && next === currentHue)
      next = String((Number(next) + 47) % 360);
    let colour = applyHue(next, varName);
    return document.dispatchEvent(new CustomEvent("bresilla:accent", { detail: { hue: next, colour } })), colour;
  }
  function currentAccent() {
    return currentColour || accent();
  }

  // services/ui/src/runtime/palette.ts
  var ICON_WRAP = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`, backdrop = null, input = null, listEl = null, previousFocus = null, activeIndex = 0, visibleItems = [], keyBound = !1;
  function currentSiteId() {
    let host = typeof location < "u" ? location.hostname : "", match = SERVICES.find((s) => s.host === host);
    if (match)
      return match.id;
    return document.querySelector("header > a, header.site > a")?.textContent?.trim() || "";
  }
  function renderItems(query) {
    if (!listEl)
      return;
    let q = query.trim().toLowerCase(), here = currentSiteId(), matched = SERVICES.filter((s) => {
      if (!q)
        return !0;
      return s.name.toLowerCase().includes(q) || s.host.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.scope.includes(q);
    });
    listEl.innerHTML = "", visibleItems = [];
    let groups = [
      ["Public", matched.filter((s) => s.scope === "public")],
      ["Overlay · NetBird", matched.filter((s) => s.scope === "overlay")]
    ];
    for (let [label, entries] of groups) {
      if (entries.length === 0)
        continue;
      let heading = document.createElement("div");
      heading.className = "site-palette-group", heading.textContent = label, listEl.append(heading);
      for (let entry of entries) {
        let link = document.createElement("a");
        link.className = "site-palette-item", link.href = entry.url, link.setAttribute("role", "option"), link.setAttribute("aria-label", entry.name), link.setAttribute("aria-description", `${entry.description} · ${entry.host}`), link.dataset.serviceId = entry.id, link.id = `site-option-${entry.id}`;
        let isHere = entry.id === here;
        link.innerHTML = `${ICON_WRAP(entry.icon)}<span class="site-palette-name"></span><span class="site-palette-desc"></span><span class="site-palette-meta"></span>`, link.querySelector(".site-palette-name").textContent = entry.name, link.querySelector(".site-palette-desc").textContent = entry.description;
        let meta = link.querySelector(".site-palette-meta");
        if (isHere) {
          link.setAttribute("aria-current", "page");
          let badge = document.createElement("span");
          badge.className = "site-palette-here", badge.textContent = "here", meta.append(badge);
        } else
          meta.textContent = entry.host;
        let idx = visibleItems.length;
        link.addEventListener("mouseenter", () => setActive(idx)), link.addEventListener("focus", () => setActive(idx)), listEl.append(link), visibleItems.push(link);
      }
    }
    if (visibleItems.length === 0) {
      let empty = document.createElement("div");
      empty.className = "site-palette-empty", empty.textContent = "No matching services", listEl.append(empty), activeIndex = -1, input?.removeAttribute("aria-activedescendant");
      return;
    }
    setActive(0);
  }
  function setActive(index) {
    if (visibleItems.length === 0)
      return;
    activeIndex = (index % visibleItems.length + visibleItems.length) % visibleItems.length, input?.setAttribute("aria-activedescendant", visibleItems[activeIndex].id), visibleItems.forEach((el, i) => {
      let on = i === activeIndex;
      if (el.classList.toggle("active", on), el.setAttribute("aria-selected", String(on)), on)
        el.scrollIntoView({ block: "nearest" });
    });
  }
  function ensureDom() {
    if (backdrop)
      return;
    backdrop = document.createElement("dialog"), backdrop.className = "site-palette-backdrop", backdrop.setAttribute("role", "dialog"), backdrop.setAttribute("aria-label", "Switch service"), backdrop.setAttribute("aria-modal", "true"), backdrop.innerHTML = `
    <div class="site-palette">
      <div class="site-palette-head">
        ${ICON_WRAP("search")}
        <input class="site-palette-input" type="search" role="combobox" aria-label="Find a service" aria-autocomplete="list" aria-expanded="true" aria-controls="site-palette-results" placeholder="Search…" autocomplete="off" spellcheck="false" />
        <span class="site-palette-kbd">Esc</span>
      </div>
      <div class="site-palette-list" id="site-palette-results" role="listbox" aria-label="Services"></div>
    </div>
  `, input = backdrop.querySelector(".site-palette-input"), listEl = backdrop.querySelector(".site-palette-list"), backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop)
        closePalette();
    }), backdrop.addEventListener("cancel", (event) => {
      event.preventDefault(), closePalette();
    }), input?.addEventListener("input", () => renderItems(input?.value || "")), backdrop.addEventListener("keydown", (event) => {
      let last = visibleItems[visibleItems.length - 1] ?? input;
      if (event.key === "Tab" && event.target === (event.shiftKey ? input : last))
        event.preventDefault(), (event.shiftKey ? last : input)?.focus();
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (event.preventDefault(), setActive(activeIndex + (event.key === "ArrowDown" ? 1 : -1)), event.target !== input)
          visibleItems[activeIndex]?.focus();
      } else if (event.key === "Enter" && event.target === input && visibleItems[activeIndex]) {
        event.preventDefault();
        let target = visibleItems[activeIndex];
        if (event.metaKey || event.ctrlKey)
          window.open(target.href, "_blank", "noopener");
        else
          window.location.assign(target.href);
        closePalette();
      } else if (event.key === "Escape")
        event.preventDefault(), closePalette();
    }), document.body.append(backdrop);
  }
  function openPalette() {
    if (ensureDom(), !backdrop || !input || backdrop.open)
      return;
    previousFocus = document.activeElement, backdrop.showModal(), input.value = "", renderItems(""), input.focus({ preventScroll: !0 });
  }
  function closePalette() {
    if (!backdrop?.open)
      return;
    backdrop.close(), previousFocus?.focus?.({ preventScroll: !0 }), previousFocus = null;
  }
  function togglePalette() {
    if (backdrop?.open)
      closePalette();
    else
      openPalette();
  }
  function bindPaletteShortcuts() {
    if (keyBound)
      return;
    keyBound = !0, document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented)
        return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k")
        event.preventDefault(), togglePalette();
      else if (event.key === "Escape" && backdrop?.open)
        event.preventDefault(), closePalette();
    });
  }
  function mountSwitcher(anchorSelector) {
    let anchor = document.querySelector(anchorSelector);
    if (!anchor || anchor.parentElement?.querySelector(".site-switch-btn"))
      return null;
    let button = document.createElement("button");
    button.type = "button", button.className = "site-logo site-switch-btn", button.setAttribute("data-site-switcher", ""), button.setAttribute("aria-label", "Switch service"), button.setAttribute("title", "Switch service (Ctrl+K)");
    let mark = anchor.querySelector("img, svg");
    if (mark)
      button.append(mark);
    else
      button.classList.add("site-switch-compact"), button.innerHTML = ICON_WRAP("overview");
    return anchor.before(button), button;
  }

  // services/ui/src/runtime/actions.ts
  var bound = !1;
  function bindActions() {
    if (bound)
      return;
    bound = !0, document.documentElement.classList.add("site-navigation-ready");
    function closeSections(focus = !1) {
      let open = document.querySelector('.site-nav-toggle[aria-expanded="true"]');
      if (!open)
        return;
      if (open.setAttribute("aria-expanded", "false"), focus)
        open.focus();
    }
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape")
        return;
      closeSections(!0);
      let account = document.querySelector("header details.site-account[open]");
      if (!account)
        return;
      account.open = !1, account.querySelector("summary")?.focus();
    }), document.addEventListener("submit", (event) => {
      let msg = event.target?.dataset?.confirm;
      if (msg && !window.confirm(msg))
        event.preventDefault();
    }), document.addEventListener("change", (event) => {
      let el = event.target;
      if (el?.dataset?.autosubmit && el.form)
        el.form.submit();
    }), document.addEventListener("click", (event) => {
      let target = event.target;
      if (!target)
        return;
      let confirmEl = target.closest("button[data-confirm], a[data-confirm]");
      if (confirmEl?.dataset.confirm && !window.confirm(confirmEl.dataset.confirm)) {
        event.preventDefault(), event.stopImmediatePropagation();
        return;
      }
      let account = document.querySelector("header details.site-account[open]");
      if (account && !account.contains(target))
        account.open = !1;
      let toggle = target.closest(".site-nav-toggle");
      if (toggle) {
        toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
        return;
      }
      if (!target.closest("#site-sections") || target.closest("a,button"))
        closeSections();
      if (target.closest("[data-site-switcher], .site-switch-btn")) {
        event.preventDefault(), togglePalette();
        return;
      }
      let copyBtn = target.closest("[data-copy]");
      if (copyBtn?.dataset.copy) {
        let source = document.getElementById(copyBtn.dataset.copy);
        if (!source)
          return;
        let text = source.textContent ?? "", mark = () => {
          copyBtn.classList.add("done"), setTimeout(() => copyBtn.classList.remove("done"), 1200);
        };
        if (navigator.clipboard?.writeText)
          navigator.clipboard.writeText(text).then(mark, () => {
            getSelection()?.selectAllChildren(source);
          });
        else
          getSelection()?.selectAllChildren(source);
        return;
      }
      let saveBtn = target.closest("[data-save]");
      if (saveBtn?.dataset.save) {
        let source = document.getElementById(saveBtn.dataset.save);
        if (!source)
          return;
        let mime = saveBtn.dataset.type || "text/plain", blob = new Blob([source.textContent ?? ""], { type: mime }), link = Object.assign(document.createElement("a"), {
          href: URL.createObjectURL(blob),
          download: saveBtn.dataset.name || "download.txt"
        });
        link.click(), URL.revokeObjectURL(link.href);
      }
    });
  }

  // services/ui/src/runtime/header.ts
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#x27;"
    })[ch] || ch);
  }
  function header({ logo, name, home, className = "" }) {
    let values = {
      ATTRS: className ? ` class="${escapeHtml(className)}"` : "",
      LOGO: logo,
      HOME: escapeHtml(home),
      NAME: escapeHtml(name),
      NAV: "",
      ACCOUNT: ""
    }, fragment = document.createElement("template");
    return fragment.innerHTML = '<header@ATTRS@><button type="button" class="site-logo site-switch-btn" data-site-switcher aria-label="Switch service" title="Switch service (Ctrl+K)">@LOGO@</button><a href="@HOME@">@NAME@</a><nav id="site-sections" aria-label="Main navigation">@NAV@</nav><div class=who>@ACCOUNT@</div><button type="button" class="site-nav-toggle" aria-label="Main navigation" aria-controls="site-sections" aria-expanded="false">☰</button></header>'.replace(/@(ATTRS|LOGO|HOME|NAME|NAV|ACCOUNT)@/g, (_, key) => values[key] ?? ""), fragment.content.firstElementChild;
  }

  // services/ui/src/runtime/icon.ts
  var iconURL = null, lastSvg = null, lastOptions = {}, subscribed = !1;
  function tintUrl(svg, blob) {
    let colour = currentAccent(), tinted = svg.replace(/<style>[\s\S]*?<\/style>/, "").replaceAll("currentColor", colour).replaceAll("#1a1a1a", colour);
    return blob ? URL.createObjectURL(new Blob([tinted], { type: "image/svg+xml" })) : "data:image/svg+xml," + encodeURIComponent(tinted);
  }
  function icon(svg, options = {}) {
    let { append = !1, blob = !1 } = options;
    lastSvg = svg, lastOptions = { append: !1, blob };
    let url = tintUrl(svg, blob), links = append ? [document.createElement("link")] : Array.from(document.querySelectorAll('link[rel~="icon"]'));
    for (let link of links) {
      if (append)
        link.rel = "icon", link.type = "image/svg+xml", document.head.append(link);
      link.href = url;
    }
    if (iconURL)
      URL.revokeObjectURL(iconURL);
    if (iconURL = blob ? url : null, !subscribed)
      subscribed = !0, document.addEventListener("bresilla:accent", () => {
        if (lastSvg)
          icon(lastSvg, lastOptions);
      });
    return url;
  }

  // services/ui/src/runtime/selects.ts
  function selects(root = document) {
    let open = null, close = (focus) => {
      if (!open)
        return;
      let pick = open;
      open = null, pick.classList.remove("open");
      let menu = pick.querySelector(".pick-menu"), button = pick.querySelector(".pick-button");
      if (menu)
        menu.hidden = !0;
      if (button) {
        if (button.setAttribute("aria-expanded", "false"), focus)
          button.focus();
      }
    };
    document.addEventListener("click", (event) => {
      if (open && !open.contains(event.target))
        close(!1);
    });
    for (let select of root.querySelectorAll("select:not([multiple]):not([data-native])")) {
      if (select.closest(".pick"))
        continue;
      let pick = document.createElement("div");
      pick.className = "pick " + select.className;
      let button = Object.assign(document.createElement("button"), {
        type: "button",
        className: "pick-button"
      });
      button.setAttribute("aria-haspopup", "listbox"), button.setAttribute("aria-expanded", "false");
      let label = document.createElement("span");
      button.append(label), button.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.4 6.2 8 9.8l3.6-3.6"/></svg>');
      let menu = Object.assign(document.createElement("div"), {
        className: "pick-menu",
        hidden: !0
      });
      menu.setAttribute("role", "listbox");
      let show = () => {
        label.textContent = select.selectedOptions[0]?.textContent ?? "", items.forEach((item, i) => item.setAttribute("aria-selected", String(i === select.selectedIndex)));
      }, choose = (option) => {
        if (option.disabled)
          return;
        select.value = option.value, select.dispatchEvent(new Event("change", { bubbles: !0 })), show(), close(!0);
      }, items = Array.from(select.options).map((option) => {
        let item = Object.assign(document.createElement("div"), {
          className: "pick-item",
          tabIndex: -1,
          textContent: option.textContent
        });
        if (item.setAttribute("role", "option"), option.disabled)
          item.setAttribute("aria-disabled", "true");
        return item.addEventListener("click", () => choose(option)), menu.append(item), item;
      }), usable = () => items.filter((item) => item.getAttribute("aria-disabled") !== "true"), reveal = () => {
        if (open && open !== pick)
          close(!1);
        open = pick, pick.classList.add("open"), menu.hidden = !1, button.setAttribute("aria-expanded", "true"), (items[select.selectedIndex] || usable()[0])?.focus();
      };
      button.addEventListener("click", () => open === pick ? close(!0) : reveal()), button.addEventListener("keydown", (event) => {
        if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key))
          event.preventDefault(), reveal();
      }), menu.addEventListener("keydown", (event) => {
        let list = usable(), at = list.indexOf(document.activeElement);
        if (event.key === "ArrowDown")
          list[Math.min(at + 1, list.length - 1)]?.focus();
        else if (event.key === "ArrowUp")
          list[Math.max(at - 1, 0)]?.focus();
        else if (event.key === "Home")
          list[0]?.focus();
        else if (event.key === "End")
          list[list.length - 1]?.focus();
        else if (event.key === "Enter" || event.key === " ") {
          let option = select.options[items.indexOf(document.activeElement)];
          if (option)
            choose(option);
        } else if (event.key === "Escape")
          close(!0);
        else if (event.key === "Tab") {
          close(!1);
          return;
        } else
          return;
        event.preventDefault();
      }), select.addEventListener("change", show), select.before(pick), pick.append(button, menu, select), select.hidden = !0, select.tabIndex = -1, show();
    }
  }

  // services/ui/src/runtime/title.ts
  function title(site, clean = (raw) => raw, { page: follow = !1 } = {}) {
    let own = "", raw = document.title, apply = () => {
      if (document.title !== own)
        raw = document.title;
      let page = String(clean(raw) || "").trim(), next = page && page !== site ? `${page} · ${site}` : site;
      if (next !== document.title)
        document.title = next;
      own = next;
    };
    if (apply(), follow) {
      let queued = !1;
      new MutationObserver(() => {
        if (!queued)
          queued = !0, requestAnimationFrame(() => {
            queued = !1, apply();
          });
      }).observe(document.documentElement, { childList: !0, subtree: !0 });
    }
    let watch = () => {
      let node = document.querySelector("head > title");
      if (node)
        new MutationObserver(apply).observe(node, { childList: !0, characterData: !0, subtree: !0 });
    };
    if (document.querySelector("head > title"))
      watch();
    else
      new MutationObserver((_, observer) => {
        if (document.querySelector("head > title"))
          observer.disconnect(), watch(), apply();
      }).observe(document.documentElement, { childList: !0, subtree: !0 });
  }

  // services/ui/src/runtime/zoom.ts
  var ZOOM_STEPS = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.35, 1.5, 1.75, 2], currentScale, keysBound = !1;
  function isSharedDomain2() {
    let host = typeof location < "u" ? location.hostname : "";
    return host === "bresilla.com" || host.endsWith(".bresilla.com");
  }
  function parseScale(value) {
    if (!value)
      return null;
    let n = Number(value);
    if (!Number.isFinite(n) || n < 0.5 || n > 2.5)
      return null;
    return Math.round(n * 100) / 100;
  }
  function readCookie2() {
    try {
      let parts = document.cookie ? document.cookie.split("; ") : [];
      for (let part of parts) {
        let idx = part.indexOf("=");
        if (idx !== -1 && part.slice(0, idx) === "bresilla_zoom")
          return parseScale(decodeURIComponent(part.slice(idx + 1)));
      }
    } catch {
      return null;
    }
    return null;
  }
  function writeCookie2(scale) {
    try {
      let attrs = `bresilla_zoom=${encodeURIComponent(String(scale))}; Path=/; Max-Age=31536000; SameSite=Lax`;
      if (isSharedDomain2())
        attrs += "; Domain=.bresilla.com";
      if (typeof location < "u" && location.protocol === "https:")
        attrs += "; Secure";
      document.cookie = attrs;
    } catch {}
  }
  function readStorage2() {
    try {
      return parseScale(localStorage.getItem("site-zoom"));
    } catch {
      return null;
    }
  }
  function writeStorage2(scale) {
    try {
      localStorage.setItem("site-zoom", String(scale));
    } catch {}
  }
  function applyScale(scale, persist) {
    let clean = parseScale(String(scale)) ?? 1;
    currentScale = clean;
    let style = document.documentElement.style;
    if (clean === 1)
      style.removeProperty("zoom");
    else
      style.setProperty("zoom", String(clean));
    if (persist)
      writeStorage2(clean), writeCookie2(clean);
    return document.dispatchEvent(new CustomEvent("bresilla:zoom", { detail: { scale: clean } })), clean;
  }
  function zoom(value) {
    if (typeof value === "number")
      return applyScale(value, !0);
    let scale = (isSharedDomain2() ? readCookie2() ?? readStorage2() : readStorage2() ?? readCookie2()) ?? currentScale ?? 1;
    return scale === currentScale ? scale : applyScale(scale, !1);
  }
  function stepZoom(delta) {
    let now = zoom();
    if (delta > 0) {
      let next = ZOOM_STEPS.find((s) => s > now + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      return applyScale(next, !0);
    }
    let prev = ZOOM_STEPS[0];
    for (let s of ZOOM_STEPS)
      if (s < now - 0.001)
        prev = s;
    return applyScale(prev, !0);
  }
  function resetZoom() {
    return applyScale(1, !0);
  }
  function bindZoomShortcuts() {
    if (keysBound)
      return;
    keysBound = !0;
    let sync = () => {
      zoom();
    };
    window.addEventListener("focus", sync), window.addEventListener("pageshow", sync), document.addEventListener("visibilitychange", () => {
      if (!document.hidden)
        sync();
    }), window.addEventListener("storage", (event) => {
      if (event.key === "site-zoom" || event.key === null)
        sync();
    }), window.cookieStore?.addEventListener("change", (event) => {
      if (event.changed.some((cookie) => cookie.name === "bresilla_zoom") || event.deleted.some((cookie) => cookie.name === "bresilla_zoom"))
        sync();
    });
    let wheelDelta = 0, lastWheel = 0;
    document.addEventListener("wheel", (event) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.defaultPrevented || !event.cancelable || !event.deltaY)
        return;
      if (event.preventDefault(), event.timeStamp - lastWheel > 200 || Math.sign(event.deltaY) !== Math.sign(wheelDelta))
        wheelDelta = 0;
      if (lastWheel = event.timeStamp, wheelDelta += event.deltaY, event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(wheelDelta) < 40)
        return;
      stepZoom(wheelDelta < 0 ? 1 : -1), wheelDelta = 0;
    }, { passive: !1 }), document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey)
        return;
      if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd")
        event.preventDefault(), stepZoom(1);
      else if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract")
        event.preventDefault(), stepZoom(-1);
      else if (event.key === "0" || event.code === "Numpad0")
        event.preventDefault(), resetZoom();
    });
  }

  // services/ui/src/runtime/index.ts
  function init(options = {}) {
    accent(options.varName ? { varName: options.varName } : {}), zoom(), bindActions(), bindPaletteShortcuts(), bindZoomShortcuts();
    let onReady = () => {
      if (options.anchor)
        mountSwitcher(options.anchor);
      if (options.iconFromHeader) {
        let mark = document.querySelector("header svg");
        if (mark)
          icon(mark.outerHTML, { append: !0 });
      }
      if (options.selects)
        selects();
    };
    if (document.readyState === "loading")
      document.addEventListener("DOMContentLoaded", onReady, { once: !0 });
    else
      onReady();
  }
  var api = Object.freeze({
    accent,
    reroll,
    zoom,
    stepZoom,
    resetZoom,
    icon,
    header,
    title,
    selects,
    init,
    palette: Object.freeze({
      open: openPalette,
      close: closePalette,
      toggle: togglePalette,
      mount: mountSwitcher
    }),
    services: SERVICES,
    tokens: TOKENS
  });
  if (!globalThis.BresillaUI)
    globalThis.BresillaUI = api, zoom(), bindActions(), bindPaletteShortcuts(), bindZoomShortcuts();
})();
