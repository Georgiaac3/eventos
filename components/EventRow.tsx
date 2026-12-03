"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { categoryLabels, type FeedItem, PLATFORM, type Signup, api, programsLabel, when } from "@/lib/api";

/** One event: date, title, one line of details, one status tag, one action. */
export function EventRow({ item, signup, tz, onChange }: { item: FeedItem; signup?: Signup; tz: string; onChange: () => void }) {
  const { event: ev, hot } = item;
  const w = when(ev.start, tz);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function post(body: Record<string, unknown>, path = "signup") {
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

  // Platforms we can't register on automatically: open the RSVP page right away and remember it.
  function rsvp() {
    if (!item.canAutoSignup) window.open(ev.url, "_blank", "noopener");
    post({ action: "signup" });
  }

  // Removing takes it off your plans (Going tab, calendar, .ics feed), like "Remove from my plans" on the calendar page.
  const [confirming, setConfirming] = useState(false);
  const onPlatform = signup?.status === "confirmed" && !signup.simulated; // a real RSVP we can't cancel for you
  function remove() {
    setConfirming(false);
    post({ action: "release" });
  }

  const tag =
    signup?.status === "confirmed" ? <span className="tag good">Going{signup.simulated ? " · dry-run" : ""}</span>
    : signup?.status === "held" ? <span className="tag hot">Spot saved</span>
    : signup?.status === "needs_action" ? <span className="tag">RSVP pending</span>
    : ev.soldOut ? <span className="tag">Sold out</span>
    : hot.hot ? <span className="tag hot">{hot.label || "Selling fast"}</span>
    : item.conflict ? <span className="tag warn">Calendar clash</span>
    : null;

  return (
    <article className="row">
      <div className="date">
        <div className="dow">{w.dow}</div>
        <div className="md">{w.month} {w.day}</div>
      </div>

      <div className="body">
        <div className="origin">
          <span className={`plat plat-${ev.platform}`}>{PLATFORM[ev.platform]}</span>
          {programsLabel(item.programs) && <span className="audience">{programsLabel(item.programs)}</span>}
          {ev.host && <span className="host">{ev.host}</span>}
        </div>
        <a className="title" href={ev.url} target="_blank" rel="noreferrer">{ev.title}</a>
        <div className="meta">
          {w.time}
          {ev.price ? <> · <span className="price">{ev.price}</span></> : ""}
          {ev.location ? ` · ${ev.location}` : ""}
        </div>
        {categoryLabels(ev.categories).length > 0 && <div className="cats">{categoryLabels(ev.categories).join(" · ")}</div>}
        {item.reason && <div className="why">{item.reason}</div>}
        {(tag || err) && <div className="tags">{tag}{err && <span className="err">{err}</span>}</div>}
      </div>

      <div className="side">
        {!signup && !ev.soldOut && (
          <>
            <button className="pill sm" disabled={busy} onClick={rsvp}>
              {busy ? "…" : item.canAutoSignup ? "Sign up" : "RSVP ↗"}
            </button>
            <button className="x" title="Not for me" aria-label="Not for me" disabled={busy} onClick={() => post({}, "dismiss")}>×</button>
          </>
        )}
        {!signup && ev.soldOut && (
          <button className="x" title="Hide" aria-label="Hide" disabled={busy} onClick={() => post({}, "dismiss")}>×</button>
        )}
        {signup?.status === "held" && (
          <>
            <button className="pill sm" disabled={busy} onClick={() => post({ action: "keep" })}>Keep</button>
            <button className="text sm" disabled={busy} onClick={() => post({ action: "release" })}>Release</button>
          </>
        )}
        {signup?.status === "needs_action" && (
          <a className="pill sm ghost" href={signup.actionUrl ?? ev.url} target="_blank" rel="noreferrer">Open ↗</a>
        )}
        {(signup?.status === "confirmed" || signup?.status === "needs_action") && (
          <button className="x" title="Remove from my plans" aria-label="Remove from my plans" disabled={busy} onClick={() => setConfirming(true)}>
            <TrashIcon />
          </button>
        )}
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
