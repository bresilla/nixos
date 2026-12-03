"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiUserSettingsLine } from "@remixicon/react"
import { useAuth } from "@/contexts/auth-context"
import { usePermissions } from "@/hooks/use-permissions"
import { resolveAccountDisplayName } from "@/lib/account-display"
import { getLoginRoute } from "@/lib/routes"
import { getThemeManifest } from "@/lib/theme/manifest"
import { SITE_LOGO } from "@/components/site-logo"

function Account() {
  const { t } = useTranslation()
  const router = useRouter()
  const { logoutWithOidcRedirect } = useAuth()
  const { userInfo } = usePermissions()
  const who = userInfo as { account_name?: string; username?: string; email?: string } | null
  const name = resolveAccountDisplayName({
    access_key: who?.account_name ?? "",
    username: who?.username,
    email: who?.email,
  })

  const signOut = async (event: React.MouseEvent) => {
    event.preventDefault()
    if (!(await logoutWithOidcRedirect())) router.push(getLoginRoute())
  }

  return (
    <>
      {name ? (
        <Link href="/account" className="site-account" aria-label={name} title={name}>
          <span>{name}</span><RiUserSettingsLine aria-hidden />
        </Link>
      ) : null}
      <a href="#" className="item" onClick={signOut}>
        {t("Sign out")}
      </a>
    </>
  )
}

// The header of git, cache, build and id: header.html's markup, drawn by React.
export function SiteHeader({ signedIn = false, children }: { signedIn?: boolean; children?: React.ReactNode }) {
  return (
    <header className="site">
      <button
        type="button"
        className="site-logo site-switch-btn"
        data-site-switcher
        aria-label="Switch service"
        title="Switch service (Ctrl+K)"
        dangerouslySetInnerHTML={{ __html: SITE_LOGO }}
      />
      <Link href="/">{getThemeManifest().brand.name}</Link>
      {children}
      <div className="who">{signedIn ? <Account /> : null}</div>
    </header>
  )
}
