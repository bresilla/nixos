import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { navSections, overviewItem } from "@/components/app/app-sidebar";
import { cloudNav } from "@/components/app/cloud-sidebar";

type Tab = Pick<typeof overviewItem, "to" | "label" | "exact" | "badge">;
const pages: Tab[] = [overviewItem, ...navSections.flatMap(section => section.items)];
const cloudPages: Tab[] = cloudNav.filter(item => !item.disabled);
type Counts = { tunnels: number; serves: number };

export function SiteHeader({ children, counts, cloud = false }: { children?: ReactNode; counts?: Counts; cloud?: boolean }) {
  const tabs = cloud ? cloudPages : pages;
  const path = useRouterState({ select: state => state.location.pathname.replace(/\/$/, "") || "/" });
  const current = tabs.find(tab => path === tab.to || (!tab.exact && path.startsWith(tab.to + "/")));
  const nav = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const strip = nav.current;
    if (!strip) return;
    const container = strip.parentElement!;
    const measure = () => {
      setOverflow(strip.scrollWidth > container.clientWidth + 1);
      const active = strip.querySelector<HTMLElement>('[aria-current]');
      if (!active) return;
      const item = active.getBoundingClientRect();
      const bounds = strip.getBoundingClientRect();
      if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
      if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    observer.observe(container);
    measure();
    return () => observer.disconnect();
  }, [current]);

  function scroll(direction: number) {
    const strip = nav.current;
    if (strip) strip.scrollBy({ left: direction * strip.clientWidth * 0.8 });
  }

  return (
    <header className="site">
      <button type="button" className="site-logo site-switch-btn" data-site-switcher
        aria-label="Switch service" title="Switch service (Ctrl+K)">
        <span className="gate-logo" aria-hidden="true" />
      </button>
      <Link to="/">gate</Link>
      <div className="gate-nav">
        {overflow && <button className="gate-scroll" type="button" aria-label="Scroll tabs left" onClick={() => scroll(-1)}><ChevronLeft /></button>}
        <nav ref={nav} aria-label={cloud ? "Cloud administration" : "Dashboard pages"}>
          {tabs.map(tab => (
            <Link key={tab.to} to={tab.to} className={tab === current ? "on" : undefined}
              activeOptions={{ exact: true }} aria-current={tab === current ? "page" : undefined}>
              {tab.label}
              {tab.badge && !!counts?.[tab.badge] && <span className="gate-count">{counts[tab.badge]}</span>}
            </Link>
          ))}
        </nav>
        {overflow && <button className="gate-scroll" type="button" aria-label="Scroll tabs right" onClick={() => scroll(1)}><ChevronRight /></button>}
      </div>
      {children && <div className="who">{children}</div>}
    </header>
  );
}
