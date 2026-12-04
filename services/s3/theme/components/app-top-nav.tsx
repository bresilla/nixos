"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslation } from "react-i18next"
import { SiteHeader } from "@/components/site-header"
import { TopNavBreadcrumb } from "@/components/top-nav-breadcrumb"
import navs from "@/config/navs"
import { usePermissions } from "@/hooks/use-permissions"
import { canAccessDashboardRoute } from "@/lib/dashboard-route-meta"
import { getIconComponent } from "@/lib/icon-map"
import { getThemeManifest } from "@/lib/theme/manifest"
import { getVisibleNavigation, groupNavigation, isNavigationItemActive } from "@/lib/sidebar-navigation"

export function AppTopNav() {
  const { t } = useTranslation()
  const pathname = usePathname()
  const { isAdmin, canAccessPath, hasFetchedPolicy, hasResolvedAdmin } = usePermissions()
  const visible = hasResolvedAdmin && (isAdmin || hasFetchedPolicy)
    ? getVisibleNavigation(navs, path => canAccessDashboardRoute(path, { isAdmin, canAccessPath }))
    : []
  const sections = groupNavigation(visible).map(group => ({
    label: group.label,
    pages: group.items.flatMap(item => item.children ?? [item]),
  }))
  const section = sections.find(group => group.pages.some(item => isNavigationItemActive(item, pathname)))
  const active = section?.pages.find(item => isNavigationItemActive(item, pathname))
  const Icon = getIconComponent(active?.icon)

  return (
    <>
      <SiteHeader signedIn>
        <nav className="service-sections" id="site-sections" aria-label={t("Main navigation")}>
          {sections.map(group => (
            <Link key={group.label} href={group.pages[0].to!} className={group === section ? "on" : undefined}
              aria-current={group === section ? "location" : undefined}>{t(group.label)}</Link>
          ))}
        </nav>
      </SiteHeader>
      <div className="service-context">
        <div className="service-width service-title">
          {Icon && <Icon aria-hidden />}
          <span>{getThemeManifest().brand.name}</span><span aria-hidden>/</span><TopNavBreadcrumb />
        </div>
        <div id="bucket-navigation" className="service-width" />
        {section && (
          <nav className="ui secondary pointing menu" aria-label={t(section.label)}>
            <div className="service-width service-tab-row">
              {section.pages.map(item => {
                const PageIcon = getIconComponent(item.icon)
                return <Link key={item.to} href={item.to!} className={item === active ? "active item" : "item"}
                  aria-current={item === active ? "page" : undefined}>
                  {PageIcon && <PageIcon aria-hidden />}{t(item.label)}
                </Link>
              })}
            </div>
          </nav>
        )}
      </div>
    </>
  )
}
