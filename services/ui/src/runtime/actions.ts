import { togglePalette } from "./palette";

let bound = false;

/* Installs delegated handlers for service switcher, [data-copy], [data-save], [data-confirm], and [data-autosubmit]. */
export function bindActions(): void {
  if (bound) return;
  bound = true;
  document.documentElement.classList.add("site-navigation-ready");
  function closeSections(focus = false) {
    const open = document.querySelector<HTMLButtonElement>('.site-nav-toggle[aria-expanded="true"]');
    if (!open) return;
    open.setAttribute("aria-expanded", "false");
    if (focus) open.focus();
  }

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    closeSections(true);
    const account = document.querySelector<HTMLDetailsElement>("header details.site-account[open]");
    if (!account) return;
    account.open = false;
    account.querySelector("summary")?.focus();
  });
  document.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement | null;
    const msg = form?.dataset?.confirm;
    if (msg && !window.confirm(msg)) event.preventDefault();
  });

  document.addEventListener("change", (event) => {
    const el = event.target as HTMLInputElement | HTMLSelectElement | null;
    if (el?.dataset?.autosubmit && el.form) el.form.submit();
  });

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const confirmEl = target.closest<HTMLElement>("button[data-confirm], a[data-confirm]");
    if (confirmEl?.dataset.confirm && !window.confirm(confirmEl.dataset.confirm)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const account = document.querySelector<HTMLDetailsElement>("header details.site-account[open]");
    if (account && !account.contains(target)) account.open = false;
    const toggle = target.closest<HTMLButtonElement>(".site-nav-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
      return;
    }
    if (!target.closest("#site-sections") || target.closest("a,button")) closeSections();

    const switcher = target.closest<HTMLElement>("[data-site-switcher], .site-switch-btn");
    if (switcher) {
      event.preventDefault();
      togglePalette();
      return;
    }

    const copyBtn = target.closest<HTMLElement>("[data-copy]");
    if (copyBtn?.dataset.copy) {
      const source = document.getElementById(copyBtn.dataset.copy);
      if (!source) return;
      const text = source.textContent ?? "";
      const mark = () => {
        copyBtn.classList.add("done");
        setTimeout(() => copyBtn.classList.remove("done"), 1200);
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(mark, () => {
          getSelection()?.selectAllChildren(source);
        });
      } else {
        getSelection()?.selectAllChildren(source);
      }
      return;
    }

    const saveBtn = target.closest<HTMLElement>("[data-save]");
    if (saveBtn?.dataset.save) {
      const source = document.getElementById(saveBtn.dataset.save);
      if (!source) return;
      const mime = saveBtn.dataset.type || "text/plain";
      const blob = new Blob([source.textContent ?? ""], { type: mime });
      const link = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(blob),
        download: saveBtn.dataset.name || "download.txt",
      });
      link.click();
      URL.revokeObjectURL(link.href);
    }
  });
}
