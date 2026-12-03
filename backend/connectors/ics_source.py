"""Feed-based sources. MIT Sloan Groups (CampusGroups) and Harvard calendars publish iCal feeds.
Sloan's school-wide feed is public, so it works with no setup; pasted club feeds narrow it.
Browsing needs no login, but RSVPs on both sit behind university SSO, so sign-up is a link.
Sloan's feed has no pictures or RSVP counts; both come from the site's own logged-out endpoints (best effort)."""
from __future__ import annotations

import base64
import re
import time
from typing import Any, Callable

import httpx

from ..ics import fetch_ics
from ..util import pmap, strip_html
from .base import UA, RegisterResult, needs_action


BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"


def _event_id(url: str) -> str:
    """https://sloangroups.mit.edu/rsvp?id=1935997 → "1935997" ("" if there's none)."""
    m = re.search(r"[?&]id=(\d+)", url or "")
    return m.group(1) if m else ""


SLOAN_PUBLIC_FEED = "https://sloangroups.mit.edu/ical/mitsloan/ical_mitsloan.ics"
# The Harvard Gazette's university-wide calendar (Trumba): talks, museums, film, arts across all schools.
HARVARD_PUBLIC_FEED = "https://www.trumba.com/calendars/gazette.ics"


def sloan_pictures() -> dict[str, str]:
    """{Sloan Groups event id: photo URL} from the list the public Events page (sloangroups.mit.edu/events) loads for
    logged-out visitors; the iCal feed has no pictures. One request, best effort: {} if it fails or changes shape.

    Each row names its columns in "fields" and gives the values as p0, p1, … in that order."""
    try:
        r = httpx.get("https://sloangroups.mit.edu/mobile_ws/v17/mobile_events_list", params={"range": 0, "limit": 400},
                      headers={"User-Agent": BROWSER_UA, "X-Requested-With": "XMLHttpRequest",
                               "Referer": "https://sloangroups.mit.edu/events"}, timeout=15)
        r.raise_for_status()
        rows = r.json()
    except (httpx.HTTPError, ValueError):
        return {}
    out = {}
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        f = {name: row.get(f"p{i}") for i, name in enumerate((row.get("fields") or "").split(",")) if name}
        pic = f.get("eventPicture")
        if f.get("eventId") and isinstance(pic, str) and pic.startswith("/upload/"):
            out[str(f["eventId"])] = "https://sloangroups.mit.edu" + pic
    return out


SLOAN_API = "https://sloangroups.mit.edu/api/v2/graphql"
# Trimmed from the "Events" and "Event" queries the Sloan Groups web app runs; both answer logged-out visitors too.
SLOAN_COUNT_FIELDS = "id attendeeCount registration { isSoldOut hasWaitlist capacityMode slotsRemaining }"
SLOAN_EVENTS_QUERY = ("query Events($after: String) { events(first: 50, after: $after) { "
                      "pageInfo { endCursor hasNextPage } edges { node { " + SLOAN_COUNT_FIELDS + " } } } }")


def _graphql_id(event_id: str) -> str:
    """'1937530' → its ID in the Sloan Groups API: base64 of 'mitsloan:Event:1937530'."""
    return base64.b64encode(f"mitsloan:Event:{event_id}".encode()).decode()


def _graphql_event_id(gid: Any) -> str:
    """'bWl0c2xvYW46RXZlbnQ6MTkzNzUzMA==' (base64 of 'mitsloan:Event:1937530') → '1937530' ("" if it isn't one)."""
    try:
        kind, _, num = base64.b64decode(gid).decode().rpartition(":")
    except (TypeError, ValueError):
        return ""
    return num if kind.endswith(":Event") and num.isdigit() else ""


def _sloan_event_counts(node: dict[str, Any]) -> dict[str, Any]:
    """One Sloan Groups event's RSVP numbers, as the fields hotness.py reads (the same ones Luma's connector fills)."""
    reg = node.get("registration") or {}
    going = node.get("attendeeCount")
    spots = reg.get("slotsRemaining") if reg.get("capacityMode") == "LIMITED" else None  # UNLIMITED: no cap
    capacity = going + spots if going is not None and spots is not None else None
    sold_out = bool(reg.get("isSoldOut"))
    return {
        "registered": going,
        "spotsRemaining": spots,
        "capacity": capacity,
        "soldOut": sold_out,
        # Sloan Groups has no "almost full" flag of its own (Luma and Eventbrite do): 10% or 3 spots left counts.
        "nearCapacity": not sold_out and capacity is not None and 0 < spots <= max(3, capacity * 0.1),
        # hasWaitlist only says the event takes a waitlist; that matters once it's full.
        "waitlist": sold_out and bool(reg.get("hasWaitlist")),
    }


def _sloan_graphql(query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
    """The "data" of one request to the Sloan Groups API; {} if it fails. Fields that failed on their own are None."""
    try:
        r = httpx.post(SLOAN_API, json={"query": query, "variables": variables or {}},
                       headers={"User-Agent": UA}, timeout=15)
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError):
        return {}
    data = body.get("data") if isinstance(body, dict) else None
    return data if isinstance(data, dict) else {}


def _add_counts(out: dict[str, dict[str, Any]], node: Any) -> None:
    if isinstance(node, dict) and (eid := _graphql_event_id(node.get("id"))):
        out[eid] = _sloan_event_counts(node)


def _sloan_listed_counts() -> dict[str, dict[str, Any]]:
    """RSVP numbers for every event in the site's upcoming-events list (about 115 at a time), 50 a page."""
    out, after = {}, None
    for _ in range(10):
        page = _sloan_graphql(SLOAN_EVENTS_QUERY, {"after": after}).get("events")
        if not isinstance(page, dict):
            break
        for edge in page.get("edges") or []:
            _add_counts(out, (edge or {}).get("node"))
        info = page.get("pageInfo") or {}
        if not info.get("hasNextPage") or not info.get("endCursor"):
            break
        after = info["endCursor"]
    return out


def _sloan_looked_up_counts(ids: list[str]) -> dict[str, dict[str, Any]]:
    """RSVP numbers for these events, one request: an aliased single-event lookup each (e0: event(id: …) { … }).
    The ids are digits from the feed's links, so they're safe to write into the query."""
    query = "{ " + " ".join(f'e{n}: event(id: "{_graphql_id(i)}") {{ {SLOAN_COUNT_FIELDS} }}' for n, i in enumerate(ids)) + " }"
    out: dict[str, dict[str, Any]] = {}
    for node in _sloan_graphql(query).values():
        _add_counts(out, node)
    return out


def sloan_counts(ids: list[str]) -> dict[str, dict[str, Any]]:
    """{Sloan Groups event id: RSVP numbers} for these events, from the GraphQL API behind the Sloan Groups web app,
    which needs no login (the iCal feed has no counts). The upcoming-events list covers most of them; the ones it
    leaves out (often months away) are looked up one by one, 20 to a request. Best effort: what fails is left out."""
    out = _sloan_listed_counts()
    missing = [i for i in dict.fromkeys(ids) if i and i not in out][:100]
    for found in pmap(_sloan_looked_up_counts, [missing[i:i + 20] for i in range(0, len(missing), 20)]):
        out.update(found)
    return out


class IcsSource:
    def __init__(self, id: str, name: str, sso_note: str, default_urls: tuple[str, ...] = (),
                 pictures: Callable[[], dict[str, str]] | None = None,
                 counts: Callable[[list[str]], dict[str, dict[str, Any]]] | None = None):
        """pictures: optional {event id (from the event's ?id= link): photo URL}, fetched alongside the feeds.
        counts: optional, given the feed's event ids → {event id: RSVP fields for hotness}."""
        self.id, self.name, self.sso_note, self.default_urls = id, name, sso_note, default_urls
        self.pictures, self.counts = pictures, counts

    def can_auto_register(self, ev):
        return False

    def fetch_events(self, state):
        out, seen, titles = [], set(), set()
        urls = [u for u in state["connections"][self.id].get("icsUrls", []) if u] or list(self.default_urls)
        # All feeds (and the photo list, if any) at once; feeds are processed in the configured order.
        jobs = [lambda u=u: fetch_ics(u) for u in urls] + ([self.pictures] if self.pictures else [])
        results = pmap(lambda job: job(), jobs)
        feeds, pictures = results[:len(urls)], (results[len(urls)] if self.pictures else {})
        for url, feed in zip(urls, feeds):
            for e in sorted(feed, key=lambda e: e.start):
                if e.start.timestamp() < time.time() or e.uid in seen:
                    continue
                seen.add(e.uid)
                # Recurring items (daily museum tours) would flood the feed: keep the next one only.
                key = e.summary.lower()
                if key in titles:
                    continue
                titles.add(key)
                # Logged-out feeds replace the location with "Sign in to download the location".
                location = None if "sign in" in (e.location or "").lower() else (e.location or None)
                out.append({
                    "platform": self.id,
                    "externalId": e.uid,
                    "title": e.summary,
                    "description": strip_html(e.description)[:1200],
                    "url": e.url or url.replace("webcal:", "https:"),
                    "start": e.start.isoformat(),
                    "end": e.end.isoformat() if e.end else None,
                    "location": location,
                    "host": e.organizer or None,
                    "tags": [self.id, *e.categories],
                    "imageUrl": e.image or pictures.get(_event_id(e.url)) or None,
                    "hostPage": e.contact or None,  # Sloan Groups: the host club's page, where its logo comes from
                })
        if self.counts:  # needs the feeds' event ids (to look up what the site's list leaves out), so it runs after them
            counts = self.counts([_event_id(ev["url"]) for ev in out])
            for ev in out:
                ev.update(counts.get(_event_id(ev["url"]), {}))
        return out

    def register(self, ev, profile) -> RegisterResult:
        return needs_action(ev, self.sso_note)


sloan = IcsSource("sloan", "MIT Sloan Groups", "Sloan Groups RSVPs require MIT Touchstone login — RSVP on CampusGroups.",
              default_urls=(SLOAN_PUBLIC_FEED,), pictures=sloan_pictures, counts=sloan_counts)
harvard = IcsSource("harvard", "Harvard", "Register on the event page (some Harvard events need HarvardKey).",
                    default_urls=(HARVARD_PUBLIC_FEED,))
