"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type EventItem, PLATFORM, type Signup } from "@/lib/api";

export interface CalEntry {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
  location?: string | null;
  source: "mine" | "plan";
  event?: EventItem;
  signup?: Signup;
}

const HOUR = 46; // px per hour
const POP_W = 340; // popover width
const SHOW_KEY = "eventos:calendars"; // which calendars are shown, remembered in this browser
type Source = CalEntry["source"];
const STATUS: Record<string, string> = { confirmed: "Going", held: "Spot saved", needs_action: "RSVP pending" };

/** Wall-clock parts of an instant in a time zone. */
function parts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  return { key: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour), m: Number(p.minute), dow: p.weekday as string };
}
const addDays = (key: string, n: number) => {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
};
const keyDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
};
const fmt = (key: string, o: Intl.DateTimeFormatOptions) => keyDate(key).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
const timeLabel = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });

/** Side-by-side columns for overlapping events within one day. */
function layout(items: { s: number; e: number; entry: CalEntry }[]) {
  const sorted = [...items].sort((a, b) => a.s - b.s || b.e - a.e);
  const out: { entry: CalEntry; s: number; e: number; col: number; cols: number }[] = [];
  let cluster: typeof out = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((c) => c.col + 1));
    cluster.forEach((c) => (c.cols = cols));
    out.push(...cluster);
    cluster = [];
  };
  for (const it of sorted) {
    if (it.s >= clusterEnd && cluster.length) flush();
    const used = new Set(cluster.filter((c) => c.e > it.s).map((c) => c.col));
    let col = 0;
    while (used.has(col)) col++;
    cluster.push({ ...it, col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  if (cluster.length) flush();
  return out;
}

export function WeekCalendar({
  entries, tz, connected, onConnect, onRemove,
}: { entries: CalEntry[]; tz: string; connected: boolean; onConnect: () => void; onRemove: (eventId: string) => void }) {
  const [narrow, setNarrow] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const today = parts(now, tz).key;
  const [anchor, setAnchor] = useState(today);
  // The event whose details are open, and where it was clicked (the popover opens beside it).
  const [selected, setSelected] = useState<{ entry: CalEntry; at: DOMRect; side: "left" | "right" } | null>(null);
  const [show, setShow] = useState<Record<Source, boolean>>({ mine: true, plan: true });
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SHOW_KEY) ?? "null");
      if (saved) setShow({ mine: saved.mine !== false, plan: saved.plan !== false });
    } catch { /* ignore a broken value */ }
  }, []);
  function toggle(src: Source) {
    const next = { ...show, [src]: !show[src] };
    setShow(next);
    localStorage.setItem(SHOW_KEY, JSON.stringify(next));
    if (selected && selected.entry.source === src) setSelected(null);
  }
  // Like Apple Calendar: the popover opens to the right of the event, or to its left late in the week (the last
  // three days shown), so it never covers the end of the week or runs off the screen.
  const open = (entry: CalEntry, el: HTMLElement, day: number) =>
    setSelected({ entry, at: el.getBoundingClientRect(), side: day >= nDays - 3 && nDays > 3 ? "left" : "right" });

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => { mq.removeEventListener("change", on); clearInterval(t); };
  }, []);

  // Week starts Sunday, like Apple / Google Calendar in the US; on phones show 3 days from the anchor.
  const nDays = narrow ? 3 : 7;
  const first = useMemo(() => (narrow ? anchor : addDays(anchor, -keyDate(anchor).getUTCDay())), [anchor, narrow]);
  const days = Array.from({ length: nDays }, (_, i) => addDays(first, i));

  // Bucket entries into days (timed events split at midnight; all-day events span their dates).
  const timed = new Map<string, { s: number; e: number; entry: CalEntry }[]>();
  const allDay = new Map<string, CalEntry[]>();
  for (const en of entries.filter((x) => show[x.source])) {
    const s = new Date(en.start), e = new Date(en.end);
    if (en.allDay) {
      // DTEND of an all-day event is exclusive (midnight after the last day).
      const lastKey = parts(new Date(Math.max(s.getTime(), e.getTime() - 1)), tz).key;
      for (let k = parts(s, tz).key; k <= lastKey && k <= days[days.length - 1]; k = addDays(k, 1)) {
        if (days.includes(k)) allDay.set(k, [...(allDay.get(k) ?? []), en]);
      }
      continue;
    }
    const ps = parts(s, tz), pe = parts(e, tz);
    for (let k = ps.key; k <= pe.key; k = addDays(k, 1)) {
      if (!days.includes(k)) { if (k > days[days.length - 1]) break; continue; }
      const sm = k === ps.key ? ps.h * 60 + ps.m : 0;
      const em = k === pe.key ? pe.h * 60 + pe.m : 24 * 60;
      if (em <= sm && k !== ps.key) continue;
      timed.set(k, [...(timed.get(k) ?? []), { s: sm, e: Math.max(em, sm + 20), entry: en }]);
    }
  }

  // Visible hours: 8am–10pm, widened to fit this week's events.
  const all = [...timed.values()].flat();
  const startH = Math.max(0, Math.min(8, ...all.map((x) => Math.floor(x.s / 60))));
  const endH = Math.min(24, Math.max(22, ...all.map((x) => Math.ceil(x.e / 60))));
  const hours = Array.from({ length: endH - startH }, (_, i) => startH + i);
  const nowP = parts(now, tz);
  const nowMin = nowP.h * 60 + nowP.m;
  const hasAllDay = days.some((d) => allDay.get(d)?.length);

  useEffect(() => {
    // Start scrolled near the current time (or 8am).
    const el = scroller.current;
    if (el) el.scrollTop = Math.max(0, ((days.includes(today) ? nowP.h - 1 : 8) - startH) * HOUR);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, startH]);

  const title = (() => {
    const a = days[0], b = days[days.length - 1];
    const sameMonth = a.slice(0, 7) === b.slice(0, 7);
    return sameMonth
      ? `${fmt(a, { month: "long" })} ${fmt(a, { day: "numeric" })} – ${fmt(b, { day: "numeric" })}, ${a.slice(0, 4)}`
      : `${fmt(a, { month: "short", day: "numeric" })} – ${fmt(b, { month: "short", day: "numeric" })}, ${b.slice(0, 4)}`;
  })();

  const chip = (en: CalEntry) =>
    en.source === "plan"
      ? `ev plan plat-${en.event!.platform} ${en.signup?.status !== "confirmed" ? "pending" : ""}`
      : "ev mine";

  return (
    <div className="cal">
      <div className="cal-bar">
        <div className="cal-nav">
          <button className="pill sm ghost" onClick={() => setAnchor(today)}>Today</button>
          <button className="icon" aria-label="Previous" onClick={() => setAnchor(addDays(anchor, -nDays))}>‹</button>
          <button className="icon" aria-label="Next" onClick={() => setAnchor(addDays(anchor, nDays))}>›</button>
          <span className="cal-title">{title}</span>
        </div>
        {/* Show or hide each calendar, like the checkboxes in Apple Calendar's sidebar. */}
        <div className="legend" role="group" aria-label="Calendars">
          <label className={`cal-toggle mine ${show.mine ? "on" : ""}`}>
            <input type="checkbox" checked={show.mine} onChange={() => toggle("mine")} />
            <i className="sw" aria-hidden="true" />Your calendar
          </label>
          <label className={`cal-toggle plan ${show.plan ? "on" : ""}`}>
            <input type="checkbox" checked={show.plan} onChange={() => toggle("plan")} />
            <i className="sw" aria-hidden="true" />Eventos
          </label>
        </div>
      </div>

      {!connected && (
        <div className="cal-empty">
          Your calendar isn&apos;t connected, so only events from Eventos show here.
          <button className="link" onClick={onConnect}>Connect it</button>
        </div>
      )}

      <div className="cal-frame">
        <div className="cal-head" style={{ gridTemplateColumns: `52px repeat(${nDays}, 1fr)` }}>
          <div />
          {days.map((d) => (
            <div key={d} className={`cal-day ${d === today ? "today" : ""}`}>
              <span className="dow">{fmt(d, { weekday: "short" })}</span>
              <span className="num">{fmt(d, { day: "numeric" })}</span>
            </div>
          ))}
        </div>

        {hasAllDay && (
          <div className="cal-allday" style={{ gridTemplateColumns: `52px repeat(${nDays}, 1fr)` }}>
            <div className="gutter-label">all-day</div>
            {days.map((d, di) => (
              <div key={d} className="ad-cell">
                {(allDay.get(d) ?? []).map((en) => (
                  <button key={en.id + d} className={chip(en)} onClick={(e) => open(en, e.currentTarget, di)}>{en.title}</button>
                ))}
              </div>
            ))}
          </div>
        )}

        <div className="cal-scroll" ref={scroller}>
          <div className="cal-grid" style={{ gridTemplateColumns: `52px repeat(${nDays}, 1fr)`, height: hours.length * HOUR }}>
            <div className="gutter">
              {hours.map((h) => (
                <div key={h} className="hour-label" style={{ top: (h - startH) * HOUR }}>
                  {h === 0 ? "" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`}
                </div>
              ))}
            </div>
            {days.map((d, di) => (
              <div key={d} className={`col ${d === today ? "today" : ""}`}>
                {hours.map((h) => <div key={h} className="hline" style={{ top: (h - startH) * HOUR }} />)}
                {layout(timed.get(d) ?? []).map(({ entry: en, s, e, col, cols }) => {
                  const top = ((s - startH * 60) / 60) * HOUR;
                  const height = Math.max(20, ((e - s) / 60) * HOUR - 2);
                  return (
                    <button
                      key={en.id + d}
                      className={chip(en)}
                      style={{ top, height, left: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)` }}
                      onClick={(e) => open(en, e.currentTarget, di)}
                      title={en.title}
                    >
                      <span className="ev-title">{en.title}</span>
                      {height > 34 && <span className="ev-time">{timeLabel(en.start, tz)}</span>}
                    </button>
                  );
                })}
                {d === today && nowMin >= startH * 60 && nowMin <= endH * 60 && (
                  <div className="now" style={{ top: ((nowMin - startH * 60) / 60) * HOUR }} />
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {selected && (
        <EventPopover entry={selected.entry} at={selected.at} side={selected.side} tz={tz} narrow={narrow} onClose={() => setSelected(null)}
                      onRemove={(id) => { onRemove(id); setSelected(null); }} />
      )}
    </div>
  );
}

/**
 * The details of one event in a popover like Apple Calendar's: an arrow pointing at the event, and stacked rounded
 * sections (title and place, date and time, host, actions). Beside the event (side), kept on screen; on phones, a sheet
 * at the bottom. Closes on ×, Escape, a click elsewhere, or scrolling.
 */
function EventPopover({ entry, at, side, tz, narrow, onClose, onRemove }: {
  entry: CalEntry; at: DOMRect; side: "left" | "right"; tz: string; narrow: boolean; onClose: () => void; onRemove: (eventId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; arrow: number; side: "left" | "right" } | null>(null);

  useLayoutEffect(() => {
    if (narrow || !ref.current) return;
    const gap = 12, margin = 12, vw = window.innerWidth, vh = window.innerHeight;
    const h = ref.current.offsetHeight;
    // The preferred side, unless there's no room there.
    let s = side;
    if (s === "right" && at.right + gap + POP_W > vw - margin) s = "left";
    if (s === "left" && at.left - gap - POP_W < margin) s = "right";
    const left = s === "right" ? at.right + gap : at.left - gap - POP_W;
    const mid = at.top + Math.min(at.height, 120) / 2; // point at the top part of tall events
    const top = Math.min(Math.max(margin, mid - h / 2), vh - h - margin);
    setPos({ left, top, arrow: Math.min(Math.max(22, mid - top), h - 22), side: s });
  }, [at, side, narrow, entry]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const scroll = () => onClose();
    document.addEventListener("keydown", key);
    // Wait a tick so the click that opened it doesn't close it.
    const t = setTimeout(() => document.addEventListener("pointerdown", down), 0);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", scroll);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", scroll);
    };
  }, [onClose]);

  const ev = entry.event;
  const url = ev ? entry.signup?.actionUrl ?? ev.url : null;
  const day = entry.allDay
    ? fmt(parts(new Date(entry.start), tz).key, { weekday: "short", month: "short", day: "numeric", year: "numeric" })
    : new Date(entry.start).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: tz });
  const time = entry.allDay ? "All day" : `${timeLabel(entry.start, tz)} – ${timeLabel(entry.end, tz)}`;
  const style: React.CSSProperties = narrow ? {} : pos ? { left: pos.left, top: pos.top, width: POP_W } : { visibility: "hidden", width: POP_W, left: 0, top: 0 };

  // Rendered into <body>: the page fades in with a transform animation, and an ancestor with a transform makes
  // position: fixed relative to it instead of the window, which pushed the popover away from the event.
  return createPortal(
    <div ref={ref} className={`ev-pop ${narrow ? "sheet" : `side-${pos?.side ?? side}`} ${ev ? `plat-${ev.platform}` : "mine"}`}
         style={style} role="dialog" aria-label={entry.title}>
      {!narrow && pos && <span className="pop-arrow" style={{ top: pos.arrow }} aria-hidden="true" />}

      <section className="pop-box">
        <div className="pop-title-row">
          {url
            ? <a className="pop-title" href={url} target="_blank" rel="noreferrer" title={entry.signup?.status === "needs_action" ? "Finish your RSVP on the event's page" : "Open the event's page"}>{entry.title}</a>
            : <span className="pop-title">{entry.title}</span>}
          <span className="pop-dot" aria-hidden="true" />
        </div>
        {entry.location && <><hr /><div className="pop-line">{entry.location}</div></>}
      </section>

      <section className="pop-box">
        <div className="pop-line"><span>{day}</span><span className="pop-time">{time}</span></div>
        {entry.source === "plan" && (
          <div className="pop-line muted">
            {STATUS[entry.signup!.status]} · {PLATFORM[ev!.platform]}
          </div>
        )}
        {entry.source === "mine" && <div className="pop-line muted">Your calendar</div>}
      </section>

      {ev?.host && <section className="pop-box"><div className="pop-line">Hosted by {ev.host}</div></section>}

      {entry.source === "plan" && (
        <section className="pop-box pop-actions">
          <button className="danger-text" onClick={() => onRemove(ev!.id)}>Remove from my plans</button>
        </section>
      )}
    </div>,
    document.body,
  );
}
