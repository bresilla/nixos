export interface HeaderOptions {
  logo: string;
  name: string;
  home: string;
  className?: string;
}

export const HEADER_MARKUP =
  '<header@ATTRS@><button type="button" class="site-logo site-switch-btn" data-site-switcher aria-label="Switch service" title="Switch service (Ctrl+K)">@LOGO@</button><a href="@HOME@">@NAME@</a><nav id="site-sections" aria-label="Main navigation">@NAV@</nav><div class=who>@ACCOUNT@</div><button type="button" class="site-nav-toggle" aria-label="Main navigation" aria-controls="site-sections" aria-expanded="false">☰</button></header>';

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#x27;",
  }[ch] || ch));
}

export function header({ logo, name, home, className = "" }: HeaderOptions): HTMLElement {
  const values: Record<string, string> = {
    ATTRS: className ? ` class="${escapeHtml(className)}"` : "",
    LOGO: logo,
    HOME: escapeHtml(home),
    NAME: escapeHtml(name),
    NAV: "",
    ACCOUNT: "",
  };
  const fragment = document.createElement("template");
  fragment.innerHTML = HEADER_MARKUP.replace(
    /@(ATTRS|LOGO|HOME|NAME|NAV|ACCOUNT)@/g,
    (_, key: string) => values[key] ?? "",
  );
  return fragment.content.firstElementChild as HTMLElement;
}
