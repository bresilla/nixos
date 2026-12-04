(() => {
  BresillaUI.accent({ varName: "--brand" });
  const logo = @LOGO@;
  const tint = () => BresillaUI.icon(logo);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", tint);
  else tint();
  const dismissDetachedMenus = new MutationObserver((changes) => {
    for (const { target } of changes) {
      if (!target.matches("[data-base-ui-portal] [data-anchor-hidden]")) continue;
      const item = target.querySelector('[role="menu"] [role^="menuitem"]');
      item?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }
  });
  dismissDetachedMenus.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["data-anchor-hidden"] });
  BresillaUI.title("storage", () => document.querySelector("main h1, .site-login-card h1")?.firstChild?.textContent || "", { page: true });
})();
