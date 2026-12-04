
(() => {
  const sheet = document.createElement("link");
  sheet.rel = "stylesheet";
  sheet.href = "/pkg/override.css?v=@VERSION@";
  document.head.append(sheet);
  BresillaUI.accent();

  const logo = @LOGO@;
  const header = BresillaUI.header({logo, name: "id", home: "/ui/apps", className: "site"});
  const old = document.querySelector("nav.navbar");
  if (old) {
    for (const link of old.querySelectorAll(".navbar-nav:not(.ms-md-auto) a.nav-link")) {
      const path = new URL(link.href, location).pathname;
      const selected = location.pathname === path || location.pathname.startsWith(path + "/");
      link.className = selected ? "on" : "";
      if (selected) link.setAttribute("aria-current", "location");
      link.querySelector("[data-feather]")?.remove();
      header.querySelector("nav").append(link);
    }
    const account = document.createElement("details");
    account.className = "site-account";
    const summary = document.createElement("summary");
    summary.setAttribute("aria-label", "Account");
    summary.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>';
    const options = document.createElement("div");
    for (const link of old.querySelectorAll(".navbar-nav.ms-md-auto a.nav-link")) {
      link.className = "item";
      options.append(link);
    }
    account.append(summary, options);
    if (options.childElementCount) header.querySelector(".who").append(account);
    old.remove();
    fetch("/v1/self", { credentials: "same-origin" }).then((r) => r.ok ? r.json() : null).then((self) => {
      const name = self?.youare?.attrs?.name?.[0];
      if (!name) return;
      const who = document.createElement("span");
      who.className = "mute";
      who.textContent = name;
      options.prepend(who);
      summary.setAttribute("aria-label", name + " account");
    });
  }
  document.body.prepend(header);

  let url = BresillaUI.icon(logo);
  const tint = () => {
    for (const img of document.querySelectorAll('img[src*="logo-square.svg"], img.oauth2-img')) {
      if (img.src !== url) img.src = url;
    }
  };
  function decorate() {
    tint();
    const menu = document.querySelector("main .side-menu");
    if (!menu || menu.previousElementSibling?.classList.contains("id-context-title")) return;
    const title = document.createElement("div");
    title.className = "id-context-title";
    const section = header.querySelector("nav .on") || menu.querySelector(".active");
    title.textContent = ["id", section?.textContent.trim()].filter(Boolean).join(" / ");
    menu.before(title);
  }
  decorate();
  document.body.addEventListener("htmx:afterSettle", decorate);
  document.addEventListener("bresilla:accent", () => {
    url = BresillaUI.icon(logo);
    tint();
  });
  // The tab: Kanidm's page name without "Kanidm", as "page · id".
  BresillaUI.title("id", (raw) => raw.replace(/kanidm/gi, "").replace(/^[\s|·:-]+|[\s|·:-]+$/g, ""));
})();
