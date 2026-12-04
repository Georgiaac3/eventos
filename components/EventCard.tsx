"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { FriendsGoing } from "@/components/People";
import { askAboutRsvp } from "@/components/RsvpCheck";
import { categoryLabels, type FeedItem, type Friend, PLATFORM, type Signup, api, programsLabel, when } from "@/lib/api";

/**
 * One event as a box: cover picture (or a colored poster with the title), date, title, place, price, one action.
 * friends: people you follow who are going. hidden: you hid yourself from this event for your followers.
 * external: an event that isn't in your own feed (seen on someone's People list), so only a link to it.
 * theirRsvp: on someone's profile, where they stand: RSVP'd (going) or interested (hasn't finished the RSVP yet).
 */
export function EventCard({ item, signup, tz, onChange, friends, hidden, external, theirRsvp }: {
  item: FeedItem; signup?: Signup; tz: string; onChange: () => void; friends?: Friend[]; hidden?: boolean; external?: boolean;
  theirRsvp?: { who: string; pending: boolean };
}) {
  const { event: ev, hot } = item;
  const w = when(ev.start, tz);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [noImage, setNoImage] = useState(!ev.imageUrl);
  const [noLogo, setNoLogo] = useState(!ev.logoUrl);
  const [confirming, setConfirming] = useState(false);

  async function post(body: Record<string, unknown>, path = "signup"): Promise<void> {
    setBusy(true);
    setErr(null);
    try {
      await api(path, { eventId: ev.id, ...body });
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Eventos never registers you: open the RSVP page, remember it, and ask when you come back whether you finished
  // (we can't see it). Until then followers see you as interested, not going.
  function rsvp() {
    window.open(ev.url, "_blank", "noopener");
    askAboutRsvp(ev.id, ev.title, post({ action: "signup" }));
  }
  // An old "held" spot from when the agent could sign up: nothing was booked, so it's a suggestion you RSVP to yourself.
  const suggested = signup?.status === "held";
  function book() {
    window.open(ev.url, "_blank", "noopener");
    askAboutRsvp(ev.id, ev.title, post({ action: "book" }));
  }
  function openRsvp() {
    askAboutRsvp(ev.id, ev.title);
  }

  const onPlatform = signup?.status === "confirmed" && !signup.simulated;
  function remove() {
    setConfirming(false);
    post({ action: "release" });
  }

  const tag =
    signup?.status === "confirmed" ? <span className="tag good">Going</span>
    : suggested ? <span className="tag hot">{hot.label || "Selling fast"}</span>
    : signup?.status === "needs_action" ? <span className="tag">Interested · not RSVP&apos;d</span>
    : ev.soldOut ? <span className="tag">Sold out</span>
    : hot.hot ? <span className="tag hot">{hot.label || "Selling fast"}</span>
    : item.conflict ? <span className="tag warn">Calendar clash</span>
    : null;
  const cats = categoryLabels(ev.categories);
  const canHide = !signup && !external;
  // What your followers see: events you're going to or RSVP'd to (keep in sync with SHARED_STATUSES in backend/social.py).
  const shared = signup?.status === "confirmed" || signup?.status === "needs_action";
  const verb = signup?.status === "needs_action" ? "interested" : "going";

  return (
    <article className="card">
      <div className="cover">
        <a href={ev.url} target="_blank" rel="noreferrer" tabIndex={-1} aria-hidden="true" className={`cover-link plat-${ev.platform}`}>
          {noImage
            ? (
              <span className="poster">
                {!noLogo && <img className="logo" src={ev.logoUrl!} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setNoLogo(true)} />}
                <span className="poster-title">{ev.title}</span>
              </span>
            )
            : (
              <>
                {/* The whole picture (square posters aren't cropped), over a blurred copy that fills the box. */}
                <img className="bg" src={ev.imageUrl!} alt="" loading="lazy" referrerPolicy="no-referrer" />
                <img className="fg" src={ev.imageUrl!} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setNoImage(true)} />
              </>
            )}
        </a>
        <span className="date-badge" aria-hidden="true"><span className="m">{w.month}</span><span className="d">{w.day}</span></span>
        {tag && <span className="cover-tag">{tag}</span>}
        {canHide && (
          <button className="x hide" title={ev.soldOut ? "Hide" : "Not for me"} aria-label={ev.soldOut ? "Hide" : "Not for me"}
                  disabled={busy} onClick={() => post({}, "dismiss")}>×</button>
        )}
      </div>

      <div className="card-body">
        <div className="when">{w.dow}, {w.month} {w.day} · {w.time}</div>
        <a className="title" href={ev.url} target="_blank" rel="noreferrer">{ev.title}</a>
        {ev.location && <div className="place">{ev.location}</div>}
        <div className="origin">
          <span className={`plat plat-${ev.platform}`}>{PLATFORM[ev.platform]}</span>
          {programsLabel(item.programs) && <span className="audience">{programsLabel(item.programs)}</span>}
          {ev.host && <span className="host">{ev.host}</span>}
        </div>
        {theirRsvp && (
          <div className={`their-rsvp ${theirRsvp.pending ? "pending" : "done"}`}
               title={theirRsvp.pending ? "Opened the RSVP page but hasn't confirmed registering yet" : "Registered for this event"}>
            {theirRsvp.pending ? <>{theirRsvp.who} interested · not RSVP&apos;d yet</> : <>✓ {theirRsvp.who} going · RSVP&apos;d</>}
          </div>
        )}
        {friends && <FriendsGoing friends={friends} />}
        {item.reason && <div className="why">{item.reason}</div>}
        {cats.length > 0 && <div className="cats">{cats.slice(0, 3).join(" · ")}</div>}
        {shared && !external && (
          <button className="text sm visibility" disabled={busy} onClick={() => post({ hidden: !hidden }, "people/hide")}
                  title={hidden ? "People who follow you don't see this event" : `People who follow you see you're ${verb}`}>
            {hidden ? "Hidden from followers · Show me" : `Followers see you're ${verb} · Hide me`}
          </button>
        )}
        {err && <div className="err">{err}</div>}

        <div className="card-foot">
          <span className="price">{ev.price ?? ""}</span>
          <span className="card-actions">
            {external && !signup && (
              <a className="pill sm ghost" href={ev.url} target="_blank" rel="noreferrer">Open ↗</a>
            )}
            {!signup && !ev.soldOut && !external && (
              <button className="pill sm" disabled={busy} onClick={rsvp}>
                {busy ? "…" : "RSVP ↗"}
              </button>
            )}
            {suggested && (
              <>
                <button className="text sm" disabled={busy} onClick={() => post({ action: "release" })}>Not for me</button>
                <button className="pill sm" disabled={busy} onClick={book}>RSVP ↗</button>
              </>
            )}
            {signup?.status === "needs_action" && (
              <>
                <a className="text sm" href={signup.actionUrl ?? ev.url} target="_blank" rel="noreferrer" onClick={openRsvp}
                   title="Finish your RSVP on the event's page">Open ↗</a>
                <button className="pill sm" disabled={busy} onClick={() => post({ action: "done" })}
                        title="Mark as going: you finished your RSVP on the event's page">I RSVP&apos;d</button>
              </>
            )}
            {(signup?.status === "confirmed" || signup?.status === "needs_action") && (
              <button className="x" title="Remove from my plans" aria-label="Remove from my plans" disabled={busy} onClick={() => setConfirming(true)}>
                <TrashIcon />
              </button>
            )}
          </span>
        </div>
      </div>
      {confirming && (
        <ConfirmDialog open title="Remove from your plans?" confirmLabel="Remove" danger onConfirm={remove} onCancel={() => setConfirming(false)}>
          <p className="confirm-event">{ev.title}</p>
          <p className="confirm-note">
            {onPlatform
              ? <>This doesn&apos;t cancel your RSVP on {PLATFORM[ev.platform]}. Cancel it there so someone else can take the spot.</>
              : "It also leaves your calendar."}
          </p>
        </ConfirmDialog>
      )}
    </article>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
    </svg>
  );
}
