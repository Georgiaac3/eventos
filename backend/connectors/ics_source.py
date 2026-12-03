"""Feed-based sources. MIT Sloan Groups (CampusGroups) and Harvard calendars publish iCal feeds.
Sloan's school-wide feed is public, so it works with no setup; pasted club feeds narrow it.
Browsing needs no login, but RSVPs on both sit behind university SSO, so sign-up is a link."""
from __future__ import annotations

import re
import time
from typing import Callable

import httpx

from ..ics import fetch_ics
from ..util import pmap, strip_html
from .base import RegisterResult, needs_action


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


class IcsSource:
    def __init__(self, id: str, name: str, sso_note: str, default_urls: tuple[str, ...] = (),
                 pictures: Callable[[], dict[str, str]] | None = None):
        """pictures: optional {event id (from the event's ?id= link): photo URL}, fetched alongside the feeds."""
        self.id, self.name, self.sso_note, self.default_urls = id, name, sso_note, default_urls
        self.pictures = pictures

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
        return out

    def register(self, ev, profile) -> RegisterResult:
        return needs_action(ev, self.sso_note)


sloan = IcsSource("sloan", "MIT Sloan Groups", "Sloan Groups RSVPs require MIT Touchstone login — RSVP on CampusGroups.",
              default_urls=(SLOAN_PUBLIC_FEED,), pictures=sloan_pictures)
harvard = IcsSource("harvard", "Harvard", "Register on the event page (some Harvard events need HarvardKey).",
                    default_urls=(HARVARD_PUBLIC_FEED,))
