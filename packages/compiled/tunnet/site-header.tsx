import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { navSections, overviewItem } from "@/components/app/app-sidebar";
import { cloudNav } from "@/components/app/cloud-sidebar";

type Tab = Pick<typeof overviewItem, "to" | "label" | "exact" | "badge">;
const sections: Tab[] = [overviewItem, ...navSections.map(section => ({
  label: section.label, to: section.items[0].to,
}))];
const cloudPages: Tab[] = cloudNav.filter(item => !item.disabled);
const cloudSections: Tab[] = [...sections, { label: "Cloud", to: "/cloud" }];
type Counts = { tunnels: number; serves: number };

function matches(tab: Tab, path: string) {
  return path === tab.to || (!tab.exact && path.startsWith(tab.to + "/"));
}

function Navigation({ label, tabs, active, counts, level }: {
  label: string;
  tabs: Tab[];
  active?: string;
  counts?: Counts;
  level: "section" | "page";
}) {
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
  }, [active, tabs]);

  function scroll(direction: number) {
    const strip = nav.current;
    if (strip) strip.scrollBy({ left: direction * strip.clientWidth * 0.8 });
  }

  return (
    <div className="gate-nav">
      {overflow && <button className="gate-scroll" type="button" aria-label={`Scroll ${label} left`} onClick={() => scroll(-1)}><ChevronLeft /></button>}
      <nav ref={nav} aria-label={label}>
        {tabs.map(tab => (
          <Link key={tab.to} to={tab.to} className={tab.to === active ? "on" : undefined}
            activeOptions={{ exact: true }} aria-current={tab.to === active ? (level === "page" ? "page" : "location") : undefined}>
            {tab.label}
            {tab.badge && !!counts?.[tab.badge] && <span className="gate-count">{counts[tab.badge]}</span>}
          </Link>
        ))}
      </nav>
      {overflow && <button className="gate-scroll" type="button" aria-label={`Scroll ${label} right`} onClick={() => scroll(1)}><ChevronRight /></button>}
    </div>
  );
}

export function SiteHeader({ children, counts, cloud = false }: { children?: ReactNode; counts?: Counts; cloud?: boolean }) {
  const path = useRouterState({ select: ({ location }) => {
    const target = location.pathname === "/login" && new URLSearchParams(location.searchStr).get("redirect");
    return (target || location.pathname).split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
  } });
  const section = navSections.find(group => group.items.some(tab => matches(tab, path)));
  const pages = cloud ? cloudPages : section?.items;
  const activeSection = cloud ? "/cloud" : section?.items[0].to ?? (path === "/" ? "/" : undefined);

  return (
    <>
      <header className="site">
        <button type="button" className="site-logo site-switch-btn" data-site-switcher
          aria-label="Switch service" title="Switch service (Ctrl+K)">
          <span className="gate-logo" aria-hidden="true" />
        </button>
        <Link to="/">gate</Link>
        <Navigation level="section" label="Sections" tabs={cloud ? cloudSections : sections} active={activeSection} />
        {children && <div className="who">{children}</div>}
      </header>
      {pages && (
        <div className="gate-page-bar">
          <div className="gate-container">
            <Navigation level="page" label={cloud ? "Cloud pages" : `${section!.label} pages`}
              tabs={pages} active={pages.find(tab => matches(tab, path))?.to} counts={counts} />
          </div>
        </div>
      )}
    </>
  );
}
