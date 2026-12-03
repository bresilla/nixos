const scheme = window.matchMedia("(prefers-color-scheme: dark)");
function setScheme() {
  document.documentElement.classList.toggle("dark", scheme.matches);
}
setScheme();
scheme.addEventListener("change", setScheme);
window.BresillaUI?.init({ varName: "--brand" });
