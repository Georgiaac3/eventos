"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { EventCard } from "@/components/EventCard";
import { ActButton, Avatar, type PersonAction, personAction } from "@/components/People";
import { type EventItem, type FeedItem, type PersonProfile, api, firstName, useAppState } from "@/lib/api";

const WEEK = 7 * 86400_000;

/** Someone's profile: who they are, how you're connected, and the events they're going to (if you follow them). */
export default function ProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { state, refresh } = useAppState();
  const [p, setP] = useState<PersonProfile | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setP(await api<PersonProfile>(`people/${id}`));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  async function act(action: PersonAction) {
    await personAction(id, action);
    await Promise.all([load(), refresh()]);
  }

  const back = <Link href="/people" className="back small muted">← People</Link>;
  if (err) return <main className="fade">{back}<p className="err" style={{ marginTop: 24 }}>{err}</p></main>;
  if (!state || !p) return null;

  const name = p.name || "Someone";
  const first = firstName(name);
  const events = p.events ?? [];
  const now = Date.now();
  const soon = events.filter((ev) => new Date(ev.start).getTime() - now < WEEK);
  const later = events.filter((ev) => new Date(ev.start).getTime() - now >= WEEK);
  const interested = events.filter((ev) => ev.rsvp === "needs_action").length;
  const rsvpd = events.length - interested;
  const both = p.me ? 0 : events.filter((ev) => isGoing(state.signups[ev.id]?.status)).length;

  const card = (ev: EventItem) => {
    const mine = state.feed.find((r) => r.event.id === ev.id);
    // On their own profile, "Alex is going" would only repeat the page: show the other people you follow.
    const friends = (state.friendsGoing[ev.id] ?? []).filter((f) => f.id !== p.id);
    return (
      <EventCard key={ev.id} item={mine ?? asItem(ev)} external={!mine} signup={state.signups[ev.id]} tz={state.profile.timezone}
                 onChange={() => Promise.all([load(), refresh()])} friends={friends}
                 hidden={state.hiddenFromFollowers.includes(ev.id)}
                 theirRsvp={{ who: p.me ? "You're" : `${first} is`, pending: ev.rsvp === "needs_action" }} />
    );
  };

  return (
    <main className="fade">
      {back}
      <header className="profile-head">
        <Avatar name={name} size={84} />
        <div className="profile-id">
          <h1 className="display">{p.me ? "You" : name}</h1>
          <div className="profile-meta">
            {p.program && <span>{p.program}</span>}
            <span><strong>{p.followers}</strong> follower{p.followers === 1 ? "" : "s"}</span>
            <span><strong>{p.followingCount}</strong> following</span>
            {p.events && <span><strong>{rsvpd}</strong> going</span>}
            {p.events && interested > 0 && <span title="Opened the RSVP page but haven't confirmed registering yet"><strong>{interested}</strong> interested</span>}
            {p.followsMe === "accepted" && <span className="tag">Follows you</span>}
          </div>
        </div>
        <div className="profile-actions">
          {!p.me && <FollowButton p={p} act={act} />}
          {p.me && <Link href="/onboarding" className="pill sm ghost">Edit name</Link>}
        </div>
      </header>

      {p.followsMe === "pending" && (
        <div className="callout small request">
          <span><strong>{first}</strong> wants to follow you and see the events you&apos;re going to.</span>
          <span className="person-actions">
            <ActButton onClick={() => act("decline")} className="text sm">Decline</ActButton>
            <ActButton onClick={() => act("accept")} className="pill sm">Accept</ActButton>
          </span>
        </div>
      )}
      {p.me && (
        <p className="callout small">
          This is what people who follow you see: the events you&apos;re going to or RSVP&apos;d to. To leave one out, use
          &ldquo;Hide me&rdquo; on its card.
        </p>
      )}

      {p.events === null ? (
        <div className="empty locked">
          <p>{p.following === "pending"
            ? <>Request sent. You&apos;ll see {first}&apos;s events once they accept.</>
            : <>Follow {first} to see the events they&apos;re going to.</>}</p>
        </div>
      ) : events.length === 0 ? (
        <div className="empty"><p>{p.me ? "You're" : `${first}'s`} not going to anything yet.</p></div>
      ) : (
        <>
          {both > 0 && (
            <p className="both">You&apos;re both going to {both === 1 ? "one of these" : `${both} of these`}.</p>
          )}
          {soon.length > 0 && (
            <>
              <div className="label">This week <span className="count">{soon.length}</span></div>
              <div className="cards">{soon.map(card)}</div>
            </>
          )}
          {later.length > 0 && (
            <>
              <div className="label">Later <span className="count">{later.length}</span></div>
              <div className="cards">{later.map(card)}</div>
            </>
          )}
        </>
      )}

      {!p.me && p.followsMe === "accepted" && (
        <p className="small muted remove-follower">
          {first} sees the events you&apos;re going to.{" "}
          <ActButton onClick={() => act("remove")} className="text sm">Remove as follower</ActButton>
        </p>
      )}
    </main>
  );
}

const isGoing = (status: string | undefined) => status === "confirmed" || status === "needs_action";

/** A friend's event that isn't in your own feed, shaped like a feed item for the card. */
function asItem(ev: EventItem): FeedItem {
  return { event: ev, score: 0, reason: "", byAgent: false, hot: { hot: false, score: 0, label: "" }, conflict: false, canAutoSignup: false };
}

function FollowButton({ p, act }: { p: PersonProfile; act: (a: PersonAction) => Promise<void> }) {
  const [sure, setSure] = useState(false);
  if (p.following === "pending") return <ActButton onClick={() => act("unfollow")} className="pill sm ghost">Requested · Cancel</ActButton>;
  if (p.following !== "accepted") {
    return <ActButton onClick={() => act("follow")} className="pill sm">{p.followsMe === "accepted" ? "Follow back" : "Follow"}</ActButton>;
  }
  return sure
    ? (
      <>
        <button className="text sm" onClick={() => setSure(false)}>Keep</button>
        <ActButton onClick={() => act("unfollow")} className="pill sm danger">Unfollow</ActButton>
      </>
    )
    : <button className="pill sm ghost" onClick={() => setSure(true)}>Following ✓</button>;
}
