"""Pictures for event cards that arrive without one.

Most sources give a picture with the event: Luma, Eventbrite, Partiful, the Harvard feed's IMAGE field, and Sloan
Groups' public events list (connectors/ics_source.py). For the rest, in the background step after a sync:
  - Sloan Groups events missing from that list: the host club's logo, from the club's public page. It's shown on the
    colored cover, not stretched over it, so it's stored as `logoUrl`.
  - Anything else: the picture the event page shares with link previews (og:image / twitter:image).
Each event is tried once (`imageTried`); the results are kept across syncs.
"""
from __future__ import annotations

import html
import re
import time
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from .util import pmap, ts

BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"
MAX_PER_RUN = 80  # event pages looked at per run; the rest wait for the next one

_META = re.compile(r'<meta[^>]+(?:property|name)=["\'](?:og:image(?::secure_url)?|twitter:image)["\'][^>]*>', re.I)
_CONTENT = re.compile(r'content=["\']([^"\']+)["\']', re.I)
# CampusGroups club pages show the club's logo as <img class="media-object…" src="/upload/…">, attributes in any
# order (the site's own logo in the top bar has a different class).
_IMG = re.compile(r"<img\b[^>]*>", re.I)
_CLASS = re.compile(r'class="([^"]*)"', re.I)
_SRC = re.compile(r'src="([^"]+)"', re.I)
_logo_cache: dict[str, str | None] = {}  # club page → logo URL, for the life of the server process


def _get(url: str) -> httpx.Response | None:
    try:
        r = httpx.get(url, headers={"User-Agent": BROWSER_UA}, timeout=5, follow_redirects=True)
        return r if r.status_code == 200 and "html" in r.headers.get("content-type", "") else None
    except httpx.HTTPError:
        return None


def page_image(url: str | None) -> str | None:
    """The picture an event page shares in link previews, or None."""
    if not url or not url.startswith("http"):
        return None
    r = _get(url)
    if not r:
        return None
    for tag in _META.findall(r.text):
        m = _CONTENT.search(tag)
        if m and m.group(1).strip():
            return urljoin(str(r.url), html.unescape(m.group(1).strip()))
    return None


def club_page(host_page: str | None) -> str | None:
    """https://sloangroups.mit.edu/<club>/rsvp_boot?id=… → https://sloangroups.mit.edu/<club>/club_signup"""
    if not host_page:
        return None
    u = urlsplit(host_page)
    club = u.path.strip("/").split("/")[0]
    return f"{u.scheme}://{u.netloc}/{club}/club_signup" if club else None


def club_logo(page_url: str) -> str | None:
    if page_url in _logo_cache:
        return _logo_cache[page_url]
    logo = None
    r = _get(page_url)
    if r:
        for tag in _IMG.findall(r.text):
            cls, src = _CLASS.search(tag), _SRC.search(tag)
            if cls and src and "media-object" in cls.group(1) and "/upload/" in src.group(1):
                logo = urljoin(str(r.url), html.unescape(src.group(1)))
                break
    _logo_cache[page_url] = logo
    return logo


def find_images(state: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Pictures for upcoming events that have none: {event id: fields to set}. Reads the state but doesn't change it,
    so it can run alongside the categorizer; the caller applies the result."""
    now, dismissed = time.time(), set(state["dismissed"])
    todo = [ev for ev in list(state["events"].values())
            if not ev.get("imageUrl") and not ev.get("logoUrl") and not ev.get("imageTried")
            and ts(ev["start"]) > now and ev["id"] not in dismissed]
    todo.sort(key=lambda e: ts(e["start"]))
    todo = todo[:MAX_PER_RUN]
    if not todo:
        return {}

    # One request per club (many events share a host), one per other event page; all at once.
    clubs = sorted({c for c in (club_page(ev.get("hostPage")) for ev in todo if ev["platform"] == "sloan") if c})
    logos = dict(zip(clubs, pmap(club_logo, clubs, workers=10)))
    others = [ev for ev in todo if ev["platform"] != "sloan"]
    pictures = dict(zip((ev["id"] for ev in others), pmap(lambda ev: page_image(ev.get("url")), others, workers=10)))

    return {ev["id"]: ({"logoUrl": logos.get(club_page(ev.get("hostPage")) or ""), "imageTried": True}
                       if ev["platform"] == "sloan" else {"imageUrl": pictures.get(ev["id"]), "imageTried": True})
            for ev in todo}
