"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ActButton, Avatar, type PersonAction, PersonRow, personAction } from "@/components/People";
import { type People, type Person, api, useAppState, when } from "@/lib/api";

/** The list of people: requests, who you follow, your followers, and search. Each name opens the person's profile. */
export default function PeoplePage() {
  const { state } = useAppState();
  const [people, setPeople] = useState<People | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPeople(await api<People>("people"));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function act(userId: string, action: PersonAction) {
    await personAction(userId, action);
    await load();
  }

  if (!state || !people) return err ? <main><p className="err">{err}</p></main> : null;
  const tz = state.profile.timezone;
  const following = people.following.filter((p) => p.following === "accepted");
  const pending = people.following.filter((p) => p.following === "pending");

  return (
    <main className="fade people-page">
      <div className="people-head">
        <div>
          <h1 className="display">People</h1>
          <p className="lede">Follow friends to see which events they&apos;re going to.</p>
        </div>
        <Link href={`/people/${state.user.id}`} className="pill sm ghost">See what your followers see</Link>
      </div>
      {!state.profile.name.trim() && (
        <p className="callout small">
          Add your name in <Link href="/onboarding">Preferences</Link> so people can find you and know who&apos;s asking.
        </p>
      )}

      <Search onAct={act}>
        {people.suggested.length > 0 && (
          <>
            <div className="label">Suggested for you</div>
            <div className="suggested">
              {people.suggested.map((p) => (
                <div key={p.id} className="suggest">
                  <Link href={`/people/${p.id}`} className="suggest-link">
                    <Avatar name={p.name} size={56} />
                    <span className="name">{p.name}</span>
                    <span className="small muted">{p.why}</span>
                  </Link>
                  {p.following === "pending"
                    ? <ActButton onClick={() => act(p.id, "unfollow")} className="pill sm ghost">Requested</ActButton>
                    : <ActButton onClick={() => act(p.id, "follow")} className="pill sm">{p.followsMe ? "Follow back" : "Follow"}</ActButton>}
                </div>
              ))}
            </div>
          </>
        )}
      </Search>

      {people.requests.length > 0 && (
        <>
          <div className="label">Requests <span className="count">{people.requests.length}</span></div>
          <div className="rows">
            {people.requests.map((p) => (
              <PersonRow key={p.id} person={p} note="wants to follow you">
                <ActButton onClick={() => act(p.id, "decline")} className="text sm">Decline</ActButton>
                <ActButton onClick={() => act(p.id, "accept")} className="pill sm">Accept</ActButton>
              </PersonRow>
            ))}
          </div>
        </>
      )}

      <div className="label">Following <span className="count">{following.length || ""}</span></div>
      {following.length === 0 && pending.length === 0
        ? <p className="small muted">Nobody yet. Search for a friend above.</p>
        : (
          <div className="rows">
            {following.map((p) => {
              const next = p.next && when(p.next.start, tz);
              return (
                <PersonRow key={p.id} person={p} note={
                  p.eventCount === 0 ? "No upcoming events"
                    : <>{goingLine(p.eventCount - (p.interestedCount ?? 0), p.interestedCount ?? 0)}{next && <> · next: {p.next!.title}, {next.dow} {next.month} {next.day}</>}</>
                }>
                  <Link href={`/people/${p.id}`} className="text sm">View →</Link>
                </PersonRow>
              );
            })}
            {pending.map((p) => (
              <PersonRow key={p.id} person={p} note="Request sent">
                <ActButton onClick={() => act(p.id, "unfollow")} className="text sm">Cancel request</ActButton>
              </PersonRow>
            ))}
          </div>
        )}

      <div className="label">Your followers <span className="count">{people.followers.length || ""}</span></div>
      {people.followers.length === 0
        ? <p className="small muted">Nobody yet.</p>
        : (
          <div className="rows">
            {people.followers.map((p) => (
              <PersonRow key={p.id} person={p} note="Sees the events you're going to">
                {p.following === null && <ActButton onClick={() => act(p.id, "follow")} className="pill sm ghost">Follow back</ActButton>}
                <ActButton onClick={() => act(p.id, "remove")} className="text sm">Remove</ActButton>
              </PersonRow>
            ))}
          </div>
        )}
    </main>
  );
}

/** Search box with its results; while it's empty, shows its children (the suggestions) instead. */
function Search({ onAct, children }: { onAct: (id: string, action: PersonAction) => Promise<void>; children?: React.ReactNode }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Person[] | null>(null);

  const search = useCallback(async (text: string) => {
    if (text.trim().length < 2) {
      setResults(null);
      return;
    }
    setResults(await api<Person[]>(`people/search?q=${encodeURIComponent(text.trim())}`).catch(() => []));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => search(q), 250);
    return () => clearTimeout(t);
  }, [q, search]);

  async function act(id: string, action: PersonAction) {
    await onAct(id, action);
    await search(q);
  }

  return (
    <div className="people-search">
      <input className="input" type="search" placeholder="Find people by name" value={q} onChange={(e) => setQ(e.target.value)} />
      {!results && children}
      {results && (
        <div className="rows">
          {results.length === 0 && <p className="small muted" style={{ padding: "12px 0" }}>No one on Eventos by that name.</p>}
          {results.map((p) => (
            <PersonRow key={p.id} person={p} note={p.followsMe === "accepted" ? "Follows you" : undefined}>
              {p.following === "accepted" ? <span className="small muted">Following</span>
                : p.following === "pending" ? <ActButton onClick={() => act(p.id, "unfollow")} className="text sm">Requested · Cancel</ActButton>
                : <ActButton onClick={() => act(p.id, "follow")} className="pill sm">Follow</ActButton>}
            </PersonRow>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Going to 2 events · interested in 1": interested = opened the RSVP page but hasn't confirmed registering. */
function goingLine(going: number, interested: number): string {
  const n = (k: number) => `${k} event${k === 1 ? "" : "s"}`;
  if (!interested) return `Going to ${n(going)}`;
  if (!going) return `Interested in ${n(interested)}`;
  return `Going to ${n(going)} · interested in ${interested}`;
}
