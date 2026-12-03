import { Link, useRouterState } from "@tanstack/react-router";
import { Network } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { navSections, overviewItem } from "@/components/app/app-sidebar";
import { cloudNav } from "@/components/app/cloud-sidebar";
import { OrgSwitcher } from "@/components/app/org-switcher";
import { SiteHeader } from "@/components/app/site-header";
import { UserMenu } from "@/components/app/user-menu";
import { useServes, useTunnels } from "@/lib/queries/management";

type Tab = Pick<typeof overviewItem, "label" | "to" | "icon"> & { count?: number };

function TabBar({ label, items, selected, secondary = false }: {
  label: string;
  items: Tab[];
  selected?: string;
  secondary?: boolean;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = strip.current;
    const link = nav?.querySelector<HTMLElement>("[data-selected]");
    if (!nav || !link || nav.scrollWidth <= nav.clientWidth) return;
    const tab = link.getBoundingClientRect();
    const bounds = nav.getBoundingClientRect();
    if (tab.left < bounds.left) nav.scrollLeft += tab.left - bounds.left;
    else if (tab.right > bounds.right) nav.scrollLeft += tab.right - bounds.right;
  }, [selected]);

  return (
    <nav ref={strip} className={secondary ? "gate-subtabs" : "gate-tabs"} aria-label={label}>
      {items.map(({ to, icon: Icon, label: name, count }) => (
        <Link key={to} to={to} data-selected={to === selected || undefined}
          aria-current={to === selected ? "location" : undefined} activeOptions={{ exact: true }}>
          <Icon className="gate-tab-icon" /><span>{name}</span>
          {!!count && <span className="gate-count">{count}</span>}
        </Link>
      ))}
    </nav>
  );
}

function Workspace({ title, primary, secondary, canvas, children }: {
  title: ReactNode;
  primary: ReactNode;
  secondary?: ReactNode;
  canvas?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={canvas ? "gate-workspace gate-map-view" : "gate-workspace"}>
      <SiteHeader><UserMenu /></SiteHeader>
      <div className="gate-band">
        <div className="gate-container">
          <div className="gate-context"><Network size={20} aria-hidden="true" />{title}</div>
          {primary}
        </div>
      </div>
      <main className="gate-container gate-content">
        {secondary}
        <div className={canvas ? "gate-map" : "gate-page"}>{children}</div>
      </main>
    </div>
  );
}

export function OrganizationWorkspace({ orgId, canvas, children }: { orgId?: string; canvas: boolean; children: ReactNode }) {
  const path = useRouterState({ select: state => state.location.pathname });
  const { data: tunnels } = useTunnels(orgId);
  const { data: serves } = useServes(orgId);
  const activeSection = navSections.find(section =>
    section.items.some(item => path === item.to || path.startsWith(item.to + "/")));
  const tabs = [overviewItem, ...navSections.map(section => ({
    ...section.items[0], label: section.label,
  }))];
  const sections = activeSection?.items.map(item => ({
    ...item, count: (item.badge === "tunnels" ? tunnels : item.badge === "serves" ? serves : undefined)
      ?.filter(entry => entry.status === "active").length,
  }));
  const selected = sections?.find(item => path === item.to || path.startsWith(item.to + "/"));
  return (
    <Workspace canvas={canvas} title={<><Link to="/">Tunnet</Link><span className="gate-slash">/</span><OrgSwitcher /></>}
      primary={<TabBar label="Workspace" items={tabs}
        selected={path === "/" ? "/" : activeSection?.items[0].to} />}
      secondary={activeSection && sections && <TabBar secondary label={activeSection.label} items={sections} selected={selected?.to} />}>
      {children}
    </Workspace>
  );
}

export function CloudWorkspace({ children }: { children: ReactNode }) {
  const path = useRouterState({ select: state => state.location.pathname.replace(/\/$/, "") });
  const items = cloudNav.filter(item => !item.disabled);
  const active = items.find(item => path === item.to || (!item.exact && path.startsWith(item.to + "/")));
  return (
    <Workspace title={<><Link to="/">Tunnet</Link><span className="gate-slash">/</span>Cloud</>}
      primary={<TabBar label="Cloud administration" items={items} selected={active?.to} />}>
      {children}
    </Workspace>
  );
}
