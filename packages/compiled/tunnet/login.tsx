import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@tunnet/ui/components/button";
import { Input } from "@tunnet/ui/components/input";
import { Label } from "@tunnet/ui/components/label";
import { type FormEvent, useEffect, useState } from "react";
import { SiteHeader } from "@/components/app/site-header";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === "string" ? search.redirect : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
    method: search.method === "tunnet" ? "tunnet" : undefined,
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
  const { redirect, error, method } = Route.useSearch();
  const [message, setMessage] = useState(error ? "Kanidm sign-in could not be completed." : "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void authClient.getSession().then(({ data }) => {
      if (!cancelled && data) window.location.replace(destination(redirect));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [redirect]);

  async function signIn(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const form = event && new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    const callbackURL = destination(redirect);
    try {
      if (form) {
        const { error } = await authClient.signIn.email({
          email: String(form.get("email")).trim(), password: String(form.get("password")), callbackURL,
        });
        if (error) {
          setMessage(error.status === 401 ? "Invalid email or password." : "Tunnet sign-in could not be completed.");
          return;
        }
        window.location.replace(callbackURL);
        return;
      }
      const retry = new URL("/login", window.location.origin);
      retry.searchParams.set("error", "kanidm");
      retry.searchParams.set("redirect", callbackURL);
      const result = await authClient.signIn.sso({
        providerId: "kanidm", callbackURL, errorCallbackURL: retry.href,
      });
      if (!result.data?.url || result.error) setMessage("Kanidm sign-in could not be completed.");
      else window.location.replace(result.data.url);
    } catch {
      setMessage("Could not reach the sign-in service. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gate-login">
      <SiteHeader />
      <main className="gate-auth">
        <h1>Sign in to Gate</h1>
        <Button className="w-full" disabled={busy} onClick={() => void signIn()}>Sign in with Kanidm</Button>
        <details className="mt-4" open={method === "tunnet" || undefined}>
          <summary className="cursor-pointer">Use a Tunnet account</summary>
          <form className="mt-4 grid gap-3" onSubmit={signIn}>
            <Label htmlFor="gate-email">Email</Label>
            <Input id="gate-email" name="email" type="email" autoComplete="username" required />
            <Label htmlFor="gate-password">Password</Label>
            <Input id="gate-password" name="password" type="password" autoComplete="current-password" required />
            <Button type="submit" variant="outline" disabled={busy}>Sign in with Tunnet</Button>
          </form>
        </details>
        {message && <p className="mt-3" role="alert">{message}</p>}
      </main>
    </div>
  );
}
