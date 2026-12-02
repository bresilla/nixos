
export function applyTheme(mark) {
    const root = document.documentElement;
    root.style.setProperty("--gate-accent", globalThis.BresillaUI.accent());
    globalThis.BresillaUI.icon(mark);
    globalThis.BresillaUI.title("gate", title => title.replace(/\s+-\s+Pangolin$/i, ""));
}
