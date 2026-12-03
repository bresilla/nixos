import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="site">
      <button type="button" className="site-logo site-switch-btn" data-site-switcher
        aria-label="Switch service" title="Switch service (Ctrl+K)">
        <span className="gate-logo" aria-hidden="true" />
      </button>
      <Link to="/">gate</Link>
      <nav aria-label="Gate"><a href="https://git.bresilla.com/bresilla/nixos/src/branch/main/packages/compiled/tunnet">Source</a></nav>
      <div className="who">{children}</div>
    </header>
  );
}
