"use client";

import { useState } from "react";
import { categoryLabels, type FeedItem, PLATFORM, type Signup, api, programsLabel, when } from "@/lib/api";

/** One event as a box: cover picture (or a colored poster with the title), date, title, place, price, one action. */
export function EventCard({ item, signup, tz, onChange }: { item: FeedItem; signup?: Signup; tz: string; onChange: () => void }) {
  const { event: ev, hot } = item;
  const w = when(ev.start, tz);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [noImage, setNoImage] = useState(!ev.imageUrl);
  const [noLogo, setNoLogo] = useState(!ev.logoUrl);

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

  const tag =
    signup?.status === "confirmed" ? <span className="tag good">Going{signup.simulated ? " · dry-run" : ""}</span>
    : signup?.status === "held" ? <span className="tag hot">Spot saved</span>
    : signup?.status === "needs_action" ? <span className="tag">RSVP pending</span>
    : ev.soldOut ? <span className="tag">Sold out</span>
    : hot.hot ? <span className="tag hot">{hot.label || "Selling fast"}</span>
    : item.conflict ? <span className="tag warn">Calendar clash</span>
    : null;
  const cats = categoryLabels(ev.categories);
  const canHide = !signup;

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
        {item.reason && <div className="why">{item.reason}</div>}
        {cats.length > 0 && <div className="cats">{cats.slice(0, 3).join(" · ")}</div>}
        {err && <div className="err">{err}</div>}

        <div className="card-foot">
          <span className="price">{ev.price ?? ""}</span>
          <span className="card-actions">
            {!signup && !ev.soldOut && (
              <button className="pill sm" disabled={busy} onClick={rsvp}>
                {busy ? "…" : item.canAutoSignup ? "Sign up" : "RSVP ↗"}
              </button>
            )}
            {signup?.status === "held" && (
              <>
                <button className="text sm" disabled={busy} onClick={() => post({ action: "release" })}>Release</button>
                <button className="pill sm" disabled={busy} onClick={() => post({ action: "keep" })}>Keep</button>
              </>
            )}
            {signup?.status === "needs_action" && (
              <a className="pill sm ghost" href={signup.actionUrl ?? ev.url} target="_blank" rel="noreferrer">Open ↗</a>
            )}
          </span>
        </div>
      </div>
    </article>
  );
}
