(() => {
  BresillaUI.accent({ varName: "--brand" });
  const logo = @LOGO@;
  const tint = () => BresillaUI.icon(logo);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", tint);
  else tint();
  BresillaUI.title("storage", () => document.querySelector("main h1, .site-login-card h1")?.firstChild?.textContent || "", { page: true });
})();
