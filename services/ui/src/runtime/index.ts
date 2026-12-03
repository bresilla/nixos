import { SERVICES, TOKENS } from "../tokens";
import { accent, reroll } from "./accent";
import { bindActions } from "./actions";
import { header } from "./header";
import { icon } from "./icon";
import { bindPaletteShortcuts, closePalette, mountSwitcher, openPalette, togglePalette } from "./palette";
import { selects } from "./selects";
import { title } from "./title";
import { bindZoomShortcuts, resetZoom, stepZoom, zoom } from "./zoom";

export interface InitOptions {
  varName?: string;
  anchor?: string;
  selects?: boolean;
  iconFromHeader?: boolean;
}

function init(options: InitOptions = {}): void {
  accent(options.varName ? { varName: options.varName } : {});
  zoom();
  bindActions();
  bindPaletteShortcuts();
  bindZoomShortcuts();

  const onReady = () => {
    if (options.anchor) mountSwitcher(options.anchor);
    if (options.iconFromHeader) {
      const mark = document.querySelector("header svg");
      if (mark) icon(mark.outerHTML, { append: true });
    }
    if (options.selects) selects();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onReady, { once: true });
  } else {
    onReady();
  }
}

const api = Object.freeze({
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
    mount: mountSwitcher,
  }),
  services: SERVICES,
  tokens: TOKENS,
});

declare global {
  // eslint-disable-next-line no-var
  var BresillaUI: typeof api | undefined;
}

if (!globalThis.BresillaUI) {
  globalThis.BresillaUI = api;
  zoom();
  bindActions();
  bindPaletteShortcuts();
  bindZoomShortcuts();
}
