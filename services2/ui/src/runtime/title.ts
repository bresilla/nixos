export interface TitleOptions {
  page?: boolean;
}

/* Normalizes document.title to "page · site" and observes SPA/head title changes. */
export function title(
  site: string,
  clean: (raw: string) => string = (raw) => raw,
  { page: follow = false }: TitleOptions = {},
): void {
  let own = "";
  let raw = document.title;

  const apply = () => {
    if (document.title !== own) raw = document.title;
    const page = String(clean(raw) || "").trim();
    const next = page && page !== site ? `${page} \u00b7 ${site}` : site;
    if (next !== document.title) document.title = next;
    own = next;
  };

  apply();

  if (follow) {
    let queued = false;
    new MutationObserver(() => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          apply();
        });
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  const watch = () => {
    const node = document.querySelector("head > title");
    if (node) new MutationObserver(apply).observe(node, { childList: true, characterData: true, subtree: true });
  };

  if (document.querySelector("head > title")) {
    watch();
  } else {
    new MutationObserver((_, observer) => {
      if (document.querySelector("head > title")) {
        observer.disconnect();
        watch();
        apply();
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
}
