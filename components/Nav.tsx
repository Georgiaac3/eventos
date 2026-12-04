"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { signOut, supabase } from "@/lib/supabase";
import { ThemeToggle } from "./ThemeToggle";

/** Developer mode only (no Supabase login): delete the dev user's data and go back to sign-up. */
async function startOver() {
  if (!window.confirm("Start over? This deletes your profile, sign-ups, settings and linked calendars for the dev user.")) return;
  try {
    await api("reset", {});
    window.location.href = "/onboarding"; // full reload so no old state lingers
  } catch (e) {
    window.alert(`Couldn't reset: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const LINKS = [
  ["/", "For you", ["/"]],
  ["/calendar", "Calendar", ["/calendar"]],
  ["/people", "People", ["/people"]],
  ["/sources", "Settings", ["/sources", "/onboarding", "/activity"]],
] as const;

export function Nav() {
  const path = usePathname();
  const [email, setEmail] = useState<string | null>(null);
  const requests = useFollowRequests(path);
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setEmail(data.session?.user.email ?? null));
    const { data } = supabase.auth.onAuthStateChange((_e, session) => setEmail(session?.user.email ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  const wordmark = (
    <Link href="/" className="wordmark">
      <img src="/logo-globe.png" alt="" width={24} height={24} className="logo" />
      eventos
    </Link>
  );
  if (path === "/login" || path === "/privacy") {
    return <nav className="nav">{wordmark}<ThemeToggle /></nav>;
  }
  return (
    <nav className="nav">
      {wordmark}
      {LINKS.map(([href, label, match]) => (
        <Link key={href} href={href} className={`link ${(match as readonly string[]).includes(path) ? "active" : ""}`}>
          {label}
          {href === "/people" && requests > 0 && <span className="badge" aria-label={`${requests} follow requests`}>{requests}</span>}
        </Link>
      ))}
      {email && <button className="link" title={email} onClick={signOut}>Sign out</button>}
      {!supabase && <button className="link" title="Developer mode: wipe the dev user and sign up again" onClick={startOver}>Start over</button>}
      <ThemeToggle />
    </nav>
  );
}

/** Follow requests waiting for an answer, rechecked on each page change (and when the People page changes them). */
function useFollowRequests(path: string): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (path === "/login" || path === "/privacy") return;
    let live = true;
    const check = () => api<{ count: number }>("people/requests").then((r) => live && setN(r.count)).catch(() => {});
    check();
    window.addEventListener("eventos:people", check);
    return () => {
      live = false;
      window.removeEventListener("eventos:people", check);
    };
  }, [path]);
  return n;
}

/** Tabs at the top of the settings pages. */
export function SettingsTabs() {
  const path = usePathname();
  return (
    <div className="tabs">
      <Link href="/sources" className={path === "/sources" ? "on" : ""}>Sources</Link>
      <Link href="/onboarding" className={path === "/onboarding" ? "on" : ""}>Preferences</Link>
      <Link href="/activity" className={path === "/activity" ? "on" : ""}>Activity</Link>
    </div>
  );
}
