"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SIGNUPS_CHANGED, api } from "@/lib/api";

/**
 * "Did you finish your RSVP?" When you click "RSVP ↗" on an event we can't sign you up for, the platform opens in a
 * new tab and we can't see whether you actually registered. So we remember the event here, and when you come back to
 * Eventos (the tab is visible again, or on your next visit) we ask. "Yes" marks it Going; "Not yet" keeps it as
 * interested (followers see "is interested"), and the card keeps an "I RSVP'd" button for later.
 */

const KEY = "rsvpCheck";
/** Wait this long after leaving before asking, so a quick glance back doesn't pop it up mid-registration. */
const MIN_AWAY_MS = 5_000;
/** Forget checks older than this. */
const MAX_AGE_MS = 14 * 86400_000;

type Check = { id: string; title: string; at: number };

function read(): Check[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((c) => Date.now() - c.at < MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function write(list: Check[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch { /* private mode: just don't ask */ }
}

/** Called when the RSVP page opens in a new tab. */
export function askAboutRsvp(id: string, title: string) {
  write([...read().filter((c) => c.id !== id), { id, title, at: Date.now() }]);
}

export function RsvpCheck() {
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const look = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    const due = read().filter((c) => Date.now() - c.at >= MIN_AWAY_MS);
    if (due.length) setCheck((cur) => cur ?? due[0]);
  }, []);

  useEffect(() => {
    look(); // a check left from an earlier visit
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [look]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (check && !d.open) d.showModal();
    if (!check && d.open) d.close();
  }, [check]);

  async function answer(action: "done" | "release" | null) {
    if (!check) return;
    setErr(null);
    if (action) {
      setBusy(true);
      try {
        await api("signup", { eventId: check.id, action });
        window.dispatchEvent(new Event(SIGNUPS_CHANGED));
      } catch (e) {
        // The event or the sign-up is gone (removed meanwhile): nothing left to ask about.
        const msg = e instanceof Error ? e.message : String(e);
        if (!/unknown event|no sign-up/i.test(msg)) {
          setErr(msg);
          setBusy(false);
          return;
        }
      }
      setBusy(false);
    }
    write(read().filter((c) => c.id !== check.id));
    setCheck(null);
    setTimeout(look, 0); // the next one, if you opened several
  }

  return (
    <dialog ref={ref} className="confirm" aria-labelledby={titleId}
            onCancel={(e) => { e.preventDefault(); answer(null); }}>
      {check && (
        <div className="confirm-body">
          <h2 id={titleId} className="confirm-title">Did you RSVP?</h2>
          <p className="confirm-event">{check.title}</p>
          <p className="confirm-note">
            Until you do, people who follow you see you as interested, not going.
          </p>
          {err && <p className="err small">{err}</p>}
          <div className="confirm-actions">
            <button className="text" disabled={busy} onClick={() => answer("release")}>Not going</button>
            <button className="text" disabled={busy} onClick={() => answer(null)}>Not yet</button>
            <button className="pill sm" autoFocus disabled={busy} onClick={() => answer("done")}>Yes, I RSVP&apos;d</button>
          </div>
        </div>
      )}
    </dialog>
  );
}
