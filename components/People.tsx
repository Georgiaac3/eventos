"use client";

import Link from "next/link";
import { useState } from "react";
import { type Friend, type Person, api, firstName } from "@/lib/api";

export type PersonAction = "follow" | "unfollow" | "accept" | "decline" | "remove";

/** Changes a connection, then tells the top bar to recheck its follow-request badge. */
export async function personAction(userId: string, action: PersonAction) {
  await api("people", { userId, action });
  window.dispatchEvent(new Event("eventos:people"));
}

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const initials = (name.trim() || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span className="avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}>
      {initials}
    </span>
  );
}

/** One person in a list; the name opens their profile. */
export function PersonRow({ person, note, children }: { person: Person; note?: React.ReactNode; children?: React.ReactNode }) {
  const name = person.name || "Someone";
  return (
    <div className="person">
      <Link href={`/people/${person.id}`} className="person-link">
        <Avatar name={name} />
        <span className="who">
          <span className="name">{name}</span>
          {(person.program || note) && (
            <span className="small muted">{person.program}{person.program && note ? " · " : ""}{note}</span>
          )}
        </span>
      </Link>
      <span className="person-actions">{children}</span>
    </div>
  );
}

/** A button that shows "…" while its action runs, and the error if it fails. */
export function ActButton({ onClick, className, children }: { onClick: () => Promise<void>; className: string; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      {err && <span className="err small">{err}</span>}
      <button className={className} disabled={busy} onClick={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await onClick();
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}>
        {busy ? "…" : children}
      </button>
    </>
  );
}

/**
 * "Alex is going", "Alex and Sam are going", "Alex and 2 others you follow are going", with names linking to profiles.
 * People who opened the RSVP page but haven't finished it are listed apart: "Sam is interested".
 */
export function FriendsGoing({ friends }: { friends: Friend[] }) {
  if (!friends.length) return null;
  const going = friends.filter((f) => !f.rsvpPending);
  const interested = friends.filter((f) => f.rsvpPending);
  return (
    <>
      <FriendsLine friends={going} verb={["is going", "are going"]} />
      <FriendsLine friends={interested} verb={["is interested", "are interested"]}
                   title="Interested, but haven't finished their RSVP yet" muted />
    </>
  );
}

function FriendsLine({ friends, verb: [one, many], title, muted }: {
  friends: Friend[]; verb: [string, string]; title?: string; muted?: boolean;
}) {
  if (!friends.length) return null;
  const link = (f: Friend) => <Link key={f.id} href={`/people/${f.id}`}>{firstName(f.name)}</Link>;
  return (
    <div className={`friends ${muted ? "interested" : ""}`} title={[title, friends.map((f) => f.name).join(", ")].filter(Boolean).join(": ")}>
      {friends.length === 1 && <>{link(friends[0])} {one}</>}
      {friends.length === 2 && <>{link(friends[0])} and {link(friends[1])} {many}</>}
      {friends.length > 2 && <>{link(friends[0])} and {friends.length - 1} others you follow {many}</>}
    </div>
  );
}
