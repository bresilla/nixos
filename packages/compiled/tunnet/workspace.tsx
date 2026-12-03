import type { ReactNode } from "react";
import { OrgSwitcher } from "@/components/app/org-switcher";
import { SiteHeader } from "@/components/app/site-header";
import { UserMenu } from "@/components/app/user-menu";
import { useServes, useTunnels } from "@/lib/queries/management";

function Workspace({ header, canvas, children }: { header: ReactNode; canvas?: boolean; children: ReactNode }) {
  return (
    <div className={canvas ? "gate-workspace gate-map-view" : "gate-workspace"}>
      {header}
      <main className="gate-container gate-content">
        <div className={canvas ? "gate-map" : "gate-page"}>{children}</div>
      </main>
    </div>
  );
}

export function OrganizationWorkspace({ orgId, canvas, children }: { orgId?: string; canvas: boolean; children: ReactNode }) {
  const { data: tunnels } = useTunnels(orgId);
  const { data: serves } = useServes(orgId);
  const header = (
    <SiteHeader counts={{
      tunnels: tunnels?.filter(tunnel => tunnel.status === "active").length ?? 0,
      serves: serves?.filter(serve => serve.status === "active").length ?? 0,
    }}>
      <div className="gate-org"><OrgSwitcher /></div>
      <UserMenu />
    </SiteHeader>
  );
  return <Workspace canvas={canvas} header={header}>{children}</Workspace>;
}

export function CloudWorkspace({ children }: { children: ReactNode }) {
  return <Workspace header={<SiteHeader cloud><UserMenu /></SiteHeader>}>{children}</Workspace>;
}
