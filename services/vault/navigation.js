(() => {
  const header = document.querySelector("header.site");
  const sections = header.querySelector("nav");
  sections.className = "service-sections";
  sections.setAttribute("aria-label", "Vault sections");
  const more = document.createElement("button");
  more.type = "button";
  more.textContent = "⋯";
  more.className = "vault-more";
  more.setAttribute("aria-label", "More vault navigation");
  more.setAttribute("aria-controls", "bit-side-nav");
  more.setAttribute("aria-expanded", "false");
  more.hidden = true;
  header.querySelector(".who").append(more);

  const band = document.createElement("div");
  band.className = "service-context";
  band.hidden = true;
  band.innerHTML = '<div class="service-width service-title"><span>vault</span><span aria-hidden="true">/</span><span></span></div><nav class="ui secondary pointing menu"><div class="service-width service-tab-row"></div></nav>';
  header.after(band);
  const title = band.querySelector(".service-title > :last-child");
  const tabs = band.querySelector(".service-tab-row");
  const item = '[data-testid="nav-item-interactive"]';
  const controls = new WeakMap();
  let side;
  let chosen;
  const label = el => el.getAttribute("aria-label") || el.textContent.trim();
  const groupOf = el => el.closest("bit-nav-group");
  const toggle = () => side?.querySelector('button[aria-controls="bit-side-nav"]');

  function showMenu(open) {
    if (!side) return;
    const restoreFocus = !open && side.contains(document.activeElement);
    side.toggleAttribute("data-vault-open", open);
    more.setAttribute("aria-expanded", String(open));
    if (open) {
      side.querySelector(item)?.focus();
    } else if (restoreFocus) more.focus();
  }
  more.onclick = () => showMenu(!side?.hasAttribute("data-vault-open"));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && side?.hasAttribute("data-vault-open") && !document.querySelector(".cdk-overlay-pane")) {
      showMenu(false);
    }
  });
  document.addEventListener("pointerdown", event => {
    if (side?.hasAttribute("data-vault-open") && !side.contains(event.target) &&
      !more.contains(event.target) && !event.target.closest(".cdk-overlay-container")) showMenu(false);
  });

  function render(row, sources, current) {
    sources.forEach((source, i) => {
      let tab = controls.get(source);
      if (!tab) {
        tab = document.createElement(source.matches("a[href]") ? "a" : "button");
        if (tab.tagName === "BUTTON") tab.type = "button";
        tab.onclick = event => {
          if (tab.tagName === "A" && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
          event.preventDefault();
          const group = groupOf(source);
          if (row === sections) chosen = group;
          source.click();
          schedule();
        };
        controls.set(source, tab);
      }
      if (source.hasAttribute("href")) tab.setAttribute("href", source.getAttribute("href"));
      if (tab.textContent !== label(source)) tab.textContent = label(source);
      tab.className = row === tabs ? (source === current ? "active item" : "item") : (source === current ? "on" : "");
      if (source === current) tab.setAttribute("aria-current", row === tabs ? "page" : "location");
      else tab.removeAttribute("aria-current");
      if (row.children[i] !== tab) row.insertBefore(tab, row.children[i] || null);
    });
    while (row.children.length > sources.length) row.lastElementChild.remove();
  }

  function sync() {
    const filterHead = document.querySelector("app-vault-filter [data-testid=filters-header]");
    if (filterHead && !filterHead.querySelector(".vault-filter-toggle")) {
      const text = Array.from(filterHead.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (text) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "vault-filter-toggle";
        toggle.textContent = text.textContent.trim();
        toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = () => toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
        text.replaceWith(toggle);
      }
    }
    const next = document.querySelector("bit-layout bit-side-nav");
    if (next !== side) {
      side = next;
      chosen = null;
      more.setAttribute("aria-expanded", "false");
    }
    const expand = toggle();
    if (expand?.getAttribute("aria-expanded") === "false") expand.click();
    const links = Array.from(side?.querySelectorAll(item) || []);
    const roots = links.filter(el => !el.parentElement.closest('[role="group"]'));
    more.hidden = !roots.length;
    if (!roots.length) {
      side?.closest("bit-layout")?.removeAttribute("data-vault-layout");
      render(sections, [], null);
      band.hidden = true;
      return;
    }
    const layout = side.closest("bit-layout");
    const grid = layout.querySelector("main#main-content")?.parentElement;
    if (grid) {
      const tracks = grid.style.gridTemplateColumns.replace(/^\S+\s+/, "0px ").replace(/minmax\([\d.]+px, 1fr\)/, "minmax(0px, 1fr)");
      if (tracks && grid.style.getPropertyValue("--vault-tracks") !== tracks) grid.style.setProperty("--vault-tracks", tracks);
    }
    layout.setAttribute("data-vault-layout", "");
    const path = location.hash.split("?")[0].replace(/\/$/, "");
    const active = links.find(el => el.hasAttribute("href") && el.hash === location.hash) ||
      links.find(el => el.getAttribute("aria-current") === "page") ||
      links.filter(el => el.hash && (path === el.hash || path.startsWith(el.hash + "/"))).sort((a,b) => b.hash.length-a.hash.length)[0];
    const current = roots.find(el => el === active || groupOf(el)?.contains(active)) ||
      roots.find(el => chosen && groupOf(el) === chosen);
    const group = current && groupOf(current);
    const pages = group ? links.filter(el => group.contains(el) && el !== current) : [];
    render(sections, roots, current);
    render(tabs, pages, active);
    const name = current ? label(current) : layout.querySelector("main h1")?.textContent.trim();
    if (title.textContent !== (name || "")) title.textContent = name || "";
    band.hidden = !name;
    tabs.parentElement.hidden = !pages.length;
    tabs.parentElement.setAttribute("aria-label", (name || "Vault") + " pages");
  }
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; sync(); });
  }
  new MutationObserver(schedule).observe(document.querySelector("app-root") || document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current", "aria-expanded", "href", "style"],
  });
  window.addEventListener("hashchange", () => { if (side?.hasAttribute("data-vault-open")) showMenu(false); schedule(); });
  sync();
})();
