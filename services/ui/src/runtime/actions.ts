import { togglePalette } from "./palette";

let bound = false;

/* Installs delegated handlers for service switcher, [data-copy], and [data-save]. */
export function bindActions(): void {
  if (bound) return;
  bound = true;

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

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
