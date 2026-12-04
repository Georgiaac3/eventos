"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SIGNUPS_CHANGED, api } from "@/lib/api";

/**
 * "Did you RSVP?" When you click "RSVP ↗" (Eventos never signs you up itself), the event's page opens in a new tab and
 * this asks right away, so the answer is waiting when you come back. "Yes" marks it Going; "Not yet" keeps it as
 * interested (followers see "is interested"), and the card keeps an "I RSVP'd" button for later. A question left
 * unanswered (the tab was closed) is asked again on your next visit.
 */

const KEY = "rsvpCheck";
const ASK = "eventos:rsvp-ask";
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
  } catch { /* private mode: it's still asked now, just not remembered */ }
}

/** Saving the RSVP click, per event: an answer waits for it, so "Yes" can't reach the server before the click does. */
const saving = new Map<string, Promise<unknown>>();

/** Called when the RSVP page opens in a new tab: asks right away. saved: the request recording the click, if any. */
export function askAboutRsvp(id: string, title: string, saved?: Promise<unknown>) {
  if (saved) {
    saving.set(id, saved);
    saved.finally(() => { if (saving.get(id) === saved) saving.delete(id); });
  }
  const c = { id, title, at: Date.now() };
  write([...read().filter((x) => x.id !== id), c]);
  window.dispatchEvent(new CustomEvent<Check>(ASK, { detail: c }));
}

export function RsvpCheck() {
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const queue = useRef<Check[]>([]);

  const next = useCallback(() => {
    const c = queue.current.shift();
    if (c) setCheck(c);
  }, []);

  useEffect(() => {
    queue.current = read(); // unanswered from an earlier visit
    next();
    function onAsk(e: Event) {
      const c = (e as CustomEvent<Check>).detail;
      setCheck((cur) => {
        if (!cur || cur.id === c.id) return c; // nothing open (or the same event): ask now
        queue.current = [...queue.current.filter((x) => x.id !== c.id), c];
        return cur;
      });
    }
    window.addEventListener(ASK, onAsk);
    return () => window.removeEventListener(ASK, onAsk);
  }, [next]);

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
        await saving.get(check.id)?.catch(() => {});
        await api("signup", { eventId: check.id, action });
        window.dispatchEvent(new Event(SIGNUPS_CHANGED));
      } catch (e) {
        // The event is gone (no longer listed): nothing left to ask about.
        const msg = e instanceof Error ? e.message : String(e);
        if (!/unknown event/i.test(msg)) {
          setErr(msg);
          setBusy(false);
          return;
        }
      }
      setBusy(false);
    }
    write(read().filter((c) => c.id !== check.id));
    setCheck(null);
    setTimeout(next, 0); // the next one waiting, if any
  }

  return (
    <dialog ref={ref} className="confirm" aria-labelledby={titleId}
            onCancel={(e) => { e.preventDefault(); answer(null); }}>
      {check && (
        <div className="confirm-body">
          <h2 id={titleId} className="confirm-title">Did you RSVP?</h2>
          <p className="confirm-event">{check.title}</p>
          <p className="confirm-note">
            Finish it on the page that just opened, then tell me here. Until then, people who follow you see you as
            interested, not going.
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
