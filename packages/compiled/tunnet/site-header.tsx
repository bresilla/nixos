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
      {children}
      <a className="gate-source" href="https://git.bresilla.com/bresilla/nixos/src/branch/main/packages/compiled/tunnet">Source</a>
    </header>
  );
}
