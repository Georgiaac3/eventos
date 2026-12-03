"""Sync platforms, rank events, sign-ups, and the rule-based fallback for when the agent is off."""
from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from .area import in_area
from .audience import eligible, restricted_to
from .categorize import categorize_events, ordered
from .connectors import CONNECTORS, LABEL, connector_for
from .hotness import hotness
from .images import find_images
from datetime import datetime, timedelta, timezone

from .ics import default_end, expand, fetch_ics
from .notify import notify_external
from .rank import BusyIndex, category, conflicts, event_categories
from .util import now_iso, ts, uid


def push_notification(state: dict[str, Any], kind: str, title: str, body: str, event_ids: list[str] | None = None) -> dict:
    n = {"id": uid(), "at": now_iso(), "kind": kind, "title": title, "body": body, "eventIds": event_ids or [], "read": False}
    state["notifications"].insert(0, n)
    return n


AREA_LIMITED = ("luma", "eventbrite", "partiful")


def drop_out_of_area(state: dict[str, Any], platform: str, returned: set[str]) -> None:
    """Forget this platform's saved events that are outside the area and no longer found, e.g. from a city the user
    used to search. Events still being returned (a followed calendar, a pasted invite) and sign-ups are kept."""
    for eid, ev in list(state["events"].items()):
        if ev["platform"] == platform and eid not in returned and eid not in state["signups"] and not in_area(ev.get("location")):
            for k in ("events", "snapshots", "scores"):
                state[k].pop(eid, None)


def sync_all(state: dict[str, Any], tag: bool = True) -> dict[str, Any]:
    """Pull events from every enabled platform, plus busy times from calendar feeds.

    tag=False leaves new events untagged (the feed shows keyword guesses meanwhile) so the caller can answer sooner;
    call tag_events() afterwards, e.g. in the background step that follows."""
    log = {"at": now_iso(), "results": []}
    seen = log["at"]
    enabled = [pid for pid in CONNECTORS if state["connections"].get(pid, {}).get("enabled")]

    feeds = [u for u in state["connections"]["calendars"]["icsUrls"] if u]

    def fetch(pid: str):
        try:
            return pid, CONNECTORS[pid].fetch_events(state), None
        except Exception as e:  # one broken source must not stop the others
            return pid, [], str(e)

    def fetch_feed(url: str):
        try:
            return fetch_ics(url), None
        except Exception as e:
            return [], str(e)

    # Event sources and your own calendar feeds are all fetched at the same time.
    with ThreadPoolExecutor(max_workers=12) as pool:
        feed_jobs = [pool.submit(fetch_feed, u) for u in feeds]
        for pid, raws, err in pool.map(fetch, enabled):
            for raw in raws:
                eid = f"{raw['platform']}:{raw['externalId']}"
                prev = state["events"].get(eid)
                state["events"][eid] = {**raw, "id": eid, "firstSeen": prev["firstSeen"] if prev else seen, "lastSeen": seen}
                if prev and prev.get("categoriesBy"):  # inferred once per event; keep across syncs
                    state["events"][eid].update(categories=prev.get("categories", []), categoriesBy=prev["categoriesBy"],
                                                categoriesV=prev.get("categoriesV"))
                if prev and "audienceV" in prev:
                    state["events"][eid].update(audience=prev.get("audience", []), audienceV=prev["audienceV"])
                if prev and prev.get("imageTried") and not raw.get("imageUrl"):  # picture found later (images.py); keep it
                    state["events"][eid].update(imageUrl=prev.get("imageUrl"), logoUrl=prev.get("logoUrl"), imageTried=True)
                if raw.get("registered") is not None or raw.get("spotsRemaining") is not None or raw.get("soldOut"):
                    state["snapshots"].setdefault(eid, []).append(
                        {"at": seen, "registered": raw.get("registered"), "spotsRemaining": raw.get("spotsRemaining"), "soldOut": raw.get("soldOut")})
            log["results"].append({"platform": pid, "ok": err is None, "count": len(raws), "error": err})
            if err is None and pid in AREA_LIMITED:
                drop_out_of_area(state, pid, {f"{r['platform']}:{r['externalId']}" for r in raws})

        feed_results = [j.result() for j in feed_jobs]

    if feeds:
        # Your own calendar: every occurrence from 2 weeks back to 2 months ahead, for the Calendar page
        # and for clash checks. All-day and "free" (transparent) entries don't block anything.
        mine, err = [], None
        lo, hi = datetime.now(timezone.utc) - timedelta(days=14), datetime.now(timezone.utc) + timedelta(days=60)
        for parsed, fetch_err in feed_results:
            err = fetch_err or err
            try:
                for e in expand(parsed, lo, hi):
                    end = default_end(e)
                    if end < lo or e.start > hi:
                        continue
                    mine.append({"title": e.summary, "start": e.start.isoformat(), "end": end.isoformat(),
                                 "allDay": e.all_day, "location": e.location or None, "free": e.transparent})
            except Exception as ex:
                err = str(ex)
        mine.sort(key=lambda x: x["start"])
        state["myCalendar"] = mine
        state["busy"] = [{"start": m["start"], "end": m["end"]} for m in mine if not m["allDay"] and not m["free"]]
        log["results"].append({"platform": "calendar", "ok": err is None, "count": len(mine), "error": err})
    else:
        state["myCalendar"], state["busy"] = [], []
    state["lastSync"] = log
    if tag:
        tag_events(state)
    return log


def tag_events(state: dict[str, Any]) -> None:
    """Categorize new events and find pictures for those without one (fetches pages and asks Claude, so it takes a
    few seconds). Both are nice-to-haves: a failure is noted in the sync log, never raised."""
    def note(what: str, e: Exception) -> None:
        if state.get("lastSync"):
            state["lastSync"]["results"].append({"platform": what, "ok": False, "count": 0, "error": str(e)})

    with ThreadPoolExecutor(max_workers=2) as pool:  # independent: run side by side
        jobs = {"categories": pool.submit(categorize_events, state), "images": pool.submit(find_images, state)}
    for what, job in jobs.items():
        if job.exception():
            note(what, job.exception())
    if not jobs["images"].exception():  # applied after both finish: the categorizer rewrites event records too
        for eid, fields in jobs["images"].result().items():
            if eid in state["events"]:
                state["events"][eid] = {**state["events"][eid], **fields}


# Feed order: Sloan, then Harvard, first. An event from another platform comes first only when it's clearly more
# relevant (by more than the boost) or hot and relevant. `score` (relevance) itself is unchanged; this only orders.
PLATFORM_BOOST = {"sloan": 15, "harvard": 8}
HOT_BOOST, HOT_MIN_SCORE = 10, 40  # hot counts only for events relevant enough, so a marginal one selling out doesn't jump

# Registration listings meant for companies, not students ("… Networking Night - Sponsor Registration").
NOT_FOR_STUDENTS = re.compile(
    r"\b(?:sponsors?|exhibitors?|vendors?)\s*(?:registration|sign[- ]?ups?|applications?|interest form)\b"
    r"|\bregistration\s+for\s+(?:sponsors|exhibitors|vendors)\b", re.I)


def priority(r: dict[str, Any]) -> int:
    """Ordering key for the feed: relevance + platform boost + hot boost."""
    hot = HOT_BOOST if r["hot"]["hot"] and r["score"] >= HOT_MIN_SCORE else 0
    return r["score"] + PLATFORM_BOOST.get(r["event"]["platform"], 0) + hot


def ranked(state: dict[str, Any], other_programs: bool = False) -> list[dict[str, Any]]:
    """Upcoming, non-dismissed events with relevance, hotness and conflicts — best first.

    Events limited to other Sloan programs (an EMBA-only reception for an MBAn student) are left out everywhere: feed,
    digests, alerts, the agent. With other_programs=True, returns only those events instead (for the page's
    "Show events for other programs" link). Sponsor/exhibitor registration listings are left out too (students only).
    Sorted by priority(): Sloan, then Harvard, first unless another event is clearly more relevant or hot.
    """
    now, dismissed, out = time.time(), set(state["dismissed"]), []
    mine = state["profile"].get("sloanProgram") or ""
    off = {pid for pid in CONNECTORS if not state["connections"].get(pid, {}).get("enabled")}
    busy = BusyIndex(state["busy"])
    for ev in state["events"].values():
        if ts(ev["start"]) <= now or ev["id"] in dismissed:
            continue
        if ev["platform"] in off and ev["id"] not in state["signups"]:
            continue  # source turned off: hide its events (kept stored, so turning it back on restores them); keep your sign-ups
        if NOT_FOR_STUDENTS.search(ev.get("title") or "") and ev["id"] not in state["signups"]:
            continue  # e.g. "Tech Summit Networking Night - Sponsor Registration": for companies, not students
        programs = restricted_to(ev)
        theirs = not eligible(programs, mine) and ev["id"] not in state["signups"]  # your sign-ups always show
        if theirs != other_programs:
            continue
        s = state["scores"].get(ev["id"]) or {}
        cats = event_categories(ev)
        conflict = conflicts(ev, busy)
        base = s.get("score", 0)
        reason = s.get("reason", "")
        out.append({
            # Until the AI has tagged an event, show the same keyword guesses the reason line uses, so "Matches food" and
            # the Food provided filter agree.
            "event": {**ev, "category": category(ev, cats), "categories": ordered(list(cats))},
            "score": round(base * 0.4) if conflict and state["profile"]["avoidConflicts"] else base,
            "reason": reason,
            "byAgent": s.get("source") == "claude",
            "hot": hotness(ev, state["snapshots"].get(ev["id"])),
            "conflict": conflict,
            "canAutoSignup": connector_for(ev).can_auto_register(ev),
            "programs": programs,  # Sloan programs it's limited to; [] = open to everyone
        })
    for r in out:
        r["priority"] = priority(r)
    out.sort(key=lambda r: (-r["priority"], ts(r["event"]["start"])))
    return out


def sign_up(state: dict[str, Any], event_id: str, by: str) -> dict[str, Any]:
    ev = state["events"].get(event_id)
    if not ev:
        raise ValueError("Unknown event")
    r = connector_for(ev).register(ev, state["profile"])
    status = "needs_action" if r.status == "needs_action" else ("held" if by == "agent" else "confirmed")
    state["signups"][event_id] = {"eventId": event_id, "status": status, "at": now_iso(), "by": by,
                                  "simulated": r.simulated, "note": r.note, "actionUrl": r.action_url}
    return state["signups"][event_id]


def run_rules(state: dict[str, Any]) -> list[str]:
    """Fallback without the agent: hot + relevant + free → hold a spot or alert."""
    p, actions = state["profile"], []
    if not p["onboarded"]:
        return actions
    for r in ranked(state):
        ev, hot = r["event"], r["hot"]
        if not hot["hot"] or r["score"] < p["hotThreshold"] or ev["id"] in state["signups"]:
            continue
        if r["conflict"] and p["avoidConflicts"]:
            continue
        if any(n["kind"] == "hot" and ev["id"] in n.get("eventIds", []) for n in state["notifications"]):
            continue
        if p["autoSignupHot"] and r["canAutoSignup"]:
            s = sign_up(state, ev["id"], "agent")
            if s["status"] == "held":
                n = push_notification(state, "hot", f"Grabbed a spot: {ev['title']}",
                                      f"{hot['label']}. I signed you up{' (dry-run)' if s['simulated'] else ''} — still want to go?", [ev["id"]])
                notify_external(state, n)
                actions.append(f"held {ev['title']}")
                continue
        n = push_notification(state, "hot", f"Filling fast: {ev['title']}",
                              f"{hot['label']}. Sign up on {LABEL[ev['platform']]}.", [ev["id"]])
        notify_external(state, n)
        actions.append(f"alerted {ev['title']}")
    return actions


def digest_by_rules(state: dict[str, Any]) -> dict[str, Any] | None:
    p = state["profile"]
    seen = {i for d in state["digests"] for i in d["eventIds"]}
    horizon = time.time() + 21 * 86400
    picks = [r for r in ranked(state)
             if not r["hot"]["hot"] and not r["event"].get("soldOut") and r["event"]["id"] not in state["signups"]
             and r["event"]["id"] not in seen and not (r["conflict"] and p["avoidConflicts"])
             and r["score"] >= 35 and ts(r["event"]["start"]) < horizon]
    # The digest stays ordered by relevance alone (the Sloan/Harvard priority is for the For you and Selling fast lists).
    picks = sorted(picks, key=lambda r: (-r["score"], ts(r["event"]["start"])))[: p["digestMax"]]
    if not picks:
        return None
    return make_digest(state, [r["event"]["id"] for r in picks], "Here's what's worth your time this week.")


def make_digest(state: dict[str, Any], ids: list[str], intro: str) -> dict[str, Any]:
    d = {"id": uid(), "at": now_iso(), "eventIds": ids, "intro": intro}
    state["digests"].insert(0, d)
    body = intro + "\n" + "\n".join(f"• {state['events'][i]['title']}" for i in ids)
    n = push_notification(state, "digest", f"Your digest: {len(ids)} event{'s' if len(ids) > 1 else ''}", body, ids)
    notify_external(state, n)
    return d
