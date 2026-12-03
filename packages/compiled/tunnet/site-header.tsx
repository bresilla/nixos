import { Link, useRouterState } from "@tanstack/react-router";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@tunnet/ui/components/dropdown-menu";
import { Cloud, Ellipsis, Menu, Settings } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { navSections, overviewItem } from "@/components/app/app-sidebar";
import { cloudNav } from "@/components/app/cloud-sidebar";

type Tab = typeof overviewItem;
type Counts = { tunnels: number; serves: number };
const sections: Tab[] = [overviewItem, ...navSections.map(({ label, items }) => ({
  ...items[0], label,
}))];
const cloudSection = { label: "Cloud", to: "/cloud", icon: Cloud };
const cloudSections = [...sections, cloudSection];
const cloudPages = cloudNav.filter(tab => !tab.disabled);

function matches(tab: Tab, path: string) {
  return path === tab.to || (!tab.exact && path.startsWith(tab.to + "/"));
}

function TabContents({ tab, counts }: { tab: Tab; counts?: Counts }) {
  const count = tab.badge && counts?.[tab.badge];
  return <><tab.icon className="gate-tab-icon" />{tab.label}{!!count && <span className="gate-count">{count}</span>}</>;
}

function PageTabs({ label, tabs, active, counts }: {
  label: string; tabs: Tab[]; active?: string; counts?: Counts;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(tabs.length);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const links = Array.from(el.querySelectorAll<HTMLElement>(".item"));
    const more = el.querySelector<HTMLElement>(".gate-more")!;
    const measure = () => {
      const widths = links.map(link => {
        const style = getComputedStyle(link);
        return link.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight);
      });
      if (widths.reduce((sum, width) => sum + width, 0) <= el.clientWidth) {
        setVisible(links.length);
        return;
      }
      let remaining = el.clientWidth - more.offsetWidth;
      const firstHidden = widths.findIndex(width => (remaining -= width) < 0);
      setVisible(firstHidden < 0 ? links.length : firstHidden);
    };
    const observer = new ResizeObserver(measure);
    [el, more, ...links].forEach(target => observer.observe(target));
    measure();
    return () => observer.disconnect();
  }, [tabs]);

  const overflow = tabs.slice(visible);
  return (
    <nav className="ui secondary pointing menu" aria-label={label + " pages"}>
      <div className="gate-container gate-tab-row" ref={row}>
        {tabs.map((tab, index) => (
          <Link key={tab.to} to={tab.to} className={tab.to === active ? "active item" : "item"}
            data-overflow={index >= visible || undefined} aria-current={tab.to === active ? "page" : undefined}>
            <TabContents tab={tab} counts={counts} />
          </Link>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger render={<button type="button" className="gate-more"
            data-overflow={!overflow.length || undefined} aria-label={"More " + label + " pages"} />}>
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {overflow.map(tab => (
              <DropdownMenuItem key={tab.to} render={<Link to={tab.to} aria-current={tab.to === active ? "page" : undefined} />}>
                <TabContents tab={tab} counts={counts} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}

export function SiteHeader({ children, organization, counts, cloud = false }: {
  children?: ReactNode; organization?: ReactNode; counts?: Counts; cloud?: boolean;
}) {
  const path = useRouterState({ select: ({ location }) => {
    const target = location.pathname === "/login" && new URLSearchParams(location.searchStr).get("redirect");
    return (target || location.pathname).split(/[?#]/, 1)[0].replace(/\/$/, "") || "/";
  } });
  const group = navSections.find(section => section.items.some(tab => matches(tab, path)));
  const inCloud = cloud || path === "/cloud" || path.startsWith("/cloud/");
  const entries = inCloud ? cloudSections : sections;
  const current = inCloud ? cloudSection : sections.find(tab => group ? tab.label === group.label : tab.to === path);
  const context = current ?? (path === "/settings" ? { label: "Settings", icon: Settings } : undefined);
  const pages = inCloud ? cloudPages : group?.items;
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => setExpanded(false), [path]);

  return (
    <>
      <header className="site" onKeyDown={event => {
        if (expanded && event.key === "Escape") { setExpanded(false); toggle.current?.focus(); }
      }}>
        <button type="button" className="site-logo site-switch-btn" data-site-switcher
          aria-label="Switch service" title="Switch service (Ctrl+K)">
          <span className="gate-logo" aria-hidden="true" />
        </button>
        <Link to="/">gate</Link>
        <nav id="gate-sections" aria-label="Sections" data-expanded={expanded || undefined}>
          {entries.map(tab => (
            <Link key={tab.to} to={tab.to} className={tab === current ? "on" : undefined}
              aria-current={tab === current ? "location" : undefined} onClick={() => setExpanded(false)}>{tab.label}</Link>
          ))}
        </nav>
        {children && <div className="who">{children}</div>}
        <button type="button" ref={toggle} className="gate-menu-toggle" aria-label="Sections menu"
          aria-controls="gate-sections" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Menu />
        </button>
      </header>
      {context && (
        <div className="gate-section">
          <div className="gate-container gate-title">
            <context.icon className="gate-title-icon" />
            <h1><span className="gate-org">{organization ?? "Tunnet"}</span><span aria-hidden="true">/</span>{context.label}</h1>
          </div>
          {pages && <PageTabs key={context.label} label={context.label} tabs={pages}
            active={pages.find(tab => matches(tab, path))?.to} counts={counts} />}
        </div>
      )}
    </>
  );
}
