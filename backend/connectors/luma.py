"""Luma via its public web API (api.lu.ma). Unofficial and rate-limited: one or two calls per source."""
from __future__ import annotations

import re
from typing import Any

import httpx

from .. import config
from ..area import in_area
from ..util import pmap
from .base import UA, RegisterResult, needs_action, price_label, simulated

API = "https://api.lu.ma"


def _get(path: str) -> Any:
    r = httpx.get(API + path, headers={"User-Agent": UA, "Accept": "application/json"}, timeout=20)
    if r.status_code >= 400:
        raise RuntimeError(f"Luma {r.status_code} on {path.split('?')[0]}")
    return r.json()


CITY = "boston"  # events are only searched in Greater Boston (lu.ma/boston covers the metro area)


def _slug(s: str) -> str:
    s = re.sub(r"^https?://", "", s.strip())
    s = re.sub(r"^(www\.)?(lu\.ma|luma\.com)/", "", s)
    return s.split("/")[0]


def _to_event(entry: dict[str, Any], source: str) -> dict[str, Any] | None:
    e = entry.get("event") or {}
    if not e.get("api_id") or not e.get("start_at"):
        return None
    t = entry.get("ticket_info") or {}
    registered = entry.get("guest_count", entry.get("ticket_count"))
    spots = t.get("spots_remaining")
    geo = e.get("geo_address_info") or {}
    location = None
    if geo.get("address"):
        location = geo["address"] + (f", {geo['city_state']}" if geo.get("city_state") else "")
    elif geo.get("city_state"):  # address hidden until you register; Luma still gives the neighborhood and city
        location = ", ".join(x for x in [geo.get("sublocality"), geo["city_state"]] if x)
    elif e.get("location_type") == "online":
        location = "Online"
    lo, hi = (t.get("price") or {}).get("cents"), (t.get("max_price") or {}).get("cents")
    price = "Free" if t.get("is_free") else price_label(lo / 100, hi / 100 if hi is not None else None) if lo is not None else None
    hosts = ", ".join(h.get("name", "") for h in (entry.get("hosts") or [])[:3] if h.get("name"))
    return {
        "platform": "luma",
        "externalId": e["api_id"],
        "title": e.get("name", "Untitled"),
        "description": (entry.get("calendar") or {}).get("description_short") or "",
        "url": f"https://lu.ma/{e.get('url')}",
        "start": e["start_at"],
        "end": e.get("end_at"),
        "location": location,
        "host": hosts or (entry.get("calendar") or {}).get("name"),
        "imageUrl": e.get("cover_url"),
        "tags": [source],
        "isFree": t.get("is_free"),
        "price": price,
        "requiresApproval": bool(t.get("require_approval")),
        "registered": registered,
        "spotsRemaining": spots,
        "capacity": registered + spots if registered is not None and spots is not None else None,
        "soldOut": bool(t.get("is_sold_out")) or entry.get("registration_availability") == "sold-out",
        "nearCapacity": bool(t.get("is_near_capacity")),
        "waitlist": bool(entry.get("waitlist_active")),
    }


class Luma:
    id = "luma"
    name = "Luma"

    def can_auto_register(self, ev):
        return bool(ev.get("isFree")) and not ev.get("requiresApproval") and not ev.get("soldOut")

    def fetch_events(self, state):
        cfg = state["connections"]["luma"]

        def place_events(place: str) -> list:
            r = _get(f"/url?url={place}")
            pid = ((r or {}).get("data") or {}).get("place", {}).get("api_id")
            if r.get("kind") != "discover-place" or not pid:
                raise RuntimeError(f'"{place}" is not a Luma city page')
            d = _get(f"/discover/get-paginated-events?discover_place_api_id={pid}&pagination_limit=50")
            return [x for x in (_to_event(en, f"luma:{place}") for en in d.get("entries", [])) if x and in_area(x["location"])]

        def calendar_events(cal: str) -> list:
            r = _get(f"/url?url={_slug(cal)}")
            calendar = ((r or {}).get("data") or {}).get("calendar") or {}
            if not calendar.get("api_id"):
                raise RuntimeError(f'"{cal}" is not a Luma calendar')
            d = _get(f"/calendar/get-items?calendar_api_id={calendar['api_id']}&period=future&pagination_limit=50")
            return [x for x in (_to_event({**en, "calendar": en.get("calendar") or calendar}, f"luma:{_slug(cal)}")
                                for en in d.get("entries", [])) if x]

        # The Boston page and every followed calendar at once; results keep this order.
        jobs = [(place_events, CITY)] + [(calendar_events, x) for x in filter(None, cfg.get("calendars", []))]
        return [ev for evs in pmap(lambda j: j[0](j[1]), jobs) for ev in evs]

    def register(self, ev, profile) -> RegisterResult:
        if not self.can_auto_register(ev):
            why = ("Paid ticket — needs checkout." if ev.get("isFree") is False
                   else "Host approval required — apply on Luma." if ev.get("requiresApproval")
                   else "Not open for automatic registration.")
            return needs_action(ev, why)
        if config.SIGNUP_MODE == "dry-run":
            return simulated(ev)
        if not profile.get("name") or not profile.get("email"):
            return needs_action(ev, "Add your name and email in Preferences so the agent can register for you.")
        # Same request Luma's public RSVP form makes for free, no-question events.
        r = httpx.post(f"{API}/event/register", headers={"User-Agent": UA}, timeout=20, json={
            "event_api_id": ev["externalId"], "name": profile["name"], "email": profile["email"],
            "registration_answers": [], "ticket_type_to_selection": {}, "timezone": profile.get("timezone"),
        })
        if r.status_code >= 400:
            return needs_action(ev, f"Luma rejected automatic registration ({r.status_code}) — it may have questions to answer.")
        return RegisterResult("registered", False, f"Registered on Luma as {profile['email']}.", ev.get("url"))
