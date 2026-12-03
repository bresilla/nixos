import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@tunnet/ui/components/button";
import { useEffect, useState } from "react";
import { SiteHeader } from "@/components/app/site-header";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
    signedOut: search.signedOut === 1 || search.signedOut === "1" || search.signedOut === true,
  }),
  component: LoginPage,
});

function destination(redirect?: string) {
  const origin = window.location.origin;
  try {
    const url = new URL(redirect || "/", origin);
    if (url.origin === origin && url.pathname !== "/login") return url.href;
  } catch {}
  return origin + "/";
}

function LoginPage() {
  const { redirect, error, signedOut } = Route.useSearch();
  const [failed, setFailed] = useState(Boolean(error));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if ((error || signedOut) && !attempt) return;
    let cancelled = false;
    async function signIn() {
      const callbackURL = destination(redirect);
      const session = await authClient.getSession();
      if (cancelled) return;
      if (session.data) {
        window.location.replace(callbackURL);
        return;
      }
      const retry = new URL("/login", window.location.origin);
      retry.searchParams.set("error", "kanidm");
      retry.searchParams.set("redirect", callbackURL);
      const result = await authClient.signIn.sso({
        providerId: "kanidm", callbackURL, errorCallbackURL: retry.href,
      });
      if (cancelled) return;
      if (!result.data?.url || result.error) setFailed(true);
      else window.location.replace(result.data.url);
    }
    void signIn().catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [redirect, error, signedOut, attempt]);

  return (
    <div className="gate-login">
      <SiteHeader />
      <main className="gate-auth">
        <h1>Sign in to Gate</h1>
        {failed ? <>
          <p role="alert">Kanidm sign-in could not be completed.</p>
          <Button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Try again</Button>
        </> : signedOut && !attempt ? (
          <Button onClick={() => setAttempt(1)}>Sign in with Kanidm</Button>
        ) : <p role="status">Opening id.bresilla.com…</p>}
      </main>
    </div>
  );
}
