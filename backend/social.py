"""People: follow other Eventos users and see which events they're going to.

Following works like a private account: a request stays "pending" until the other person accepts it, and it's one way
(if I follow you, you don't see my events unless you follow me too and I accept). Accepted followers see the events
you're going to or have RSVP'd to ("confirmed" and "needs_action" sign-ups), upcoming only, minus the ones you hid with
"Hide me from this event". Spots the agent saved for you ("held") stay private until you keep them.

People are found by the name in their preferences; emails are never shown. These are direct queries, outside the
per-user state that store.load/save handle, because they read other users' rows.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import and_, delete, func, insert, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import ProgrammingError

from . import db
from .db import events, follows, hidden_attendance, notifications, profiles, signups
from .util import uid

SHARED_STATUSES = ("confirmed", "needs_action")
SEARCH_LIMIT = 20


def _name(settings: dict[str, Any] | None) -> str:
    return ((settings or {}).get("name") or "").strip()


def _person(row: Any) -> dict[str, Any]:
    return {"id": row["user_id"], "name": _name(row["settings"]), "program": (row["settings"] or {}).get("sloanProgram") or ""}


def _notify(c: Any, user_id: str, kind: str, title: str, body: str = "") -> None:
    c.execute(insert(notifications).values(user_id=user_id, id=uid(), at=datetime.now(timezone.utc), kind=kind,
                                           title=title, body=body, event_ids=[], read=False))


# ── reading ────────────────────────────────────────────────────

def search(me: str, q: str) -> list[dict[str, Any]]:
    """Onboarded people whose name contains q (any word, case ignored), with how they relate to me."""
    q = q.strip()
    if len(q) < 2:
        return []
    name = profiles.c.settings["name"].astext
    pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    with db.engine().connect() as c:
        rows = c.execute(select(profiles.c.user_id, profiles.c.settings)
                         .where(profiles.c.onboarded, profiles.c.user_id != me, name.ilike(pattern, escape="\\"))
                         .order_by(func.lower(name)).limit(SEARCH_LIMIT)).mappings().all()
        rel = _relations(c, me, [r["user_id"] for r in rows])
    return [{**_person(r), **rel.get(r["user_id"], {"following": None, "followsMe": None})} for r in rows]


def _relations(c: Any, me: str, ids: list[str]) -> dict[str, dict[str, Any]]:
    """For each id: following = my request's status to them (None / pending / accepted); followsMe = theirs to me."""
    out = {i: {"following": None, "followsMe": None} for i in ids}
    if not ids:
        return out
    for r in c.execute(select(follows).where(or_(and_(follows.c.follower_id == me, follows.c.followee_id.in_(ids)),
                                                 and_(follows.c.followee_id == me, follows.c.follower_id.in_(ids))))).mappings():
        if r["follower_id"] == me:
            out[r["followee_id"]]["following"] = r["status"]
        else:
            out[r["follower_id"]]["followsMe"] = r["status"]
    return out


def _going(c: Any, user_ids: list[str]) -> dict[str, list[dict[str, Any]]]:
    """Upcoming events each of these people is going to and hasn't hidden: {user id: [event data]} soonest first."""
    if not user_ids:
        return {}
    hidden = select(hidden_attendance.c.event_id).where(hidden_attendance.c.user_id == signups.c.user_id).scalar_subquery()
    rows = c.execute(
        select(signups.c.user_id, signups.c.status, events.c.data)
        .join(events, and_(events.c.user_id == signups.c.user_id, events.c.id == signups.c.event_id))
        .where(signups.c.user_id.in_(user_ids), signups.c.status.in_(SHARED_STATUSES),
               events.c.starts_at > func.now(), signups.c.event_id.not_in(hidden))
        .order_by(events.c.starts_at)).mappings()
    out: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        # rsvp: "confirmed" (registered) or "needs_action" (interested, hasn't finished the RSVP on the platform yet).
        out.setdefault(r["user_id"], []).append({**r["data"], "rsvp": r["status"]})
    return out


def _following_ids(c: Any, me: str) -> list[str]:
    return list(c.execute(select(follows.c.followee_id).where(follows.c.follower_id == me, follows.c.status == "accepted")).scalars())


def people(me: str) -> dict[str, Any]:
    """The People page list: requests to me, who I follow (how many events they're going to, and the next one), my
    followers. The events themselves are on each person's profile (profile())."""
    with db.engine().connect() as c:
        mine = c.execute(select(follows).where(or_(follows.c.follower_id == me, follows.c.followee_id == me))
                         .order_by(follows.c.at.desc())).mappings().all()
        ids = {r["followee_id"] if r["follower_id"] == me else r["follower_id"] for r in mine}
        info = {r["user_id"]: _person(r) for r in c.execute(
            select(profiles.c.user_id, profiles.c.settings).where(profiles.c.user_id.in_(ids))).mappings()} if ids else {}
        going = _going(c, [r["followee_id"] for r in mine if r["follower_id"] == me and r["status"] == "accepted"])
        suggested = _suggested(c, me, mine)
    rel = {i: {"following": None, "followsMe": None} for i in ids}
    for r in mine:
        if r["follower_id"] == me:
            rel[r["followee_id"]]["following"] = r["status"]
        else:
            rel[r["follower_id"]]["followsMe"] = r["status"]

    def person(i: str) -> dict[str, Any]:
        return {**info.get(i, {"id": i, "name": "", "program": ""}), **rel[i]}
    return {
        "requests": [person(r["follower_id"]) for r in mine if r["followee_id"] == me and r["status"] == "pending"],
        "following": [{**person(r["followee_id"]), **_summary(going.get(r["followee_id"], []))}
                      for r in mine if r["follower_id"] == me],
        "followers": [person(r["follower_id"]) for r in mine if r["followee_id"] == me and r["status"] == "accepted"],
        "suggested": suggested,
    }


SUGGEST_LIMIT = 8


def _suggested(c: Any, me: str, mine: list[Any]) -> list[dict[str, Any]]:
    """People you might want to follow, best first, each with why: they follow you, people you follow follow them,
    or they're in your Sloan program; then everyone else, newest first. Never from events they go to (that would
    show where people are going before they've accepted you). Leaves out you, people you follow or asked to follow,
    and people waiting for your answer (they're under Requests), and people without a name."""
    skip = {me} | {r["followee_id"] for r in mine if r["follower_id"] == me} \
        | {r["follower_id"] for r in mine if r["followee_id"] == me and r["status"] == "pending"}
    follows_me = {r["follower_id"] for r in mine if r["followee_id"] == me and r["status"] == "accepted"}
    i_follow = [r["followee_id"] for r in mine if r["follower_id"] == me and r["status"] == "accepted"]
    my_program = (c.execute(select(profiles.c.settings).where(profiles.c.user_id == me)).scalar() or {}).get("sloanProgram") or ""

    # Who the people I follow follow: {candidate: [names of my people who follow them]}
    via: dict[str, list[str]] = {}
    if i_follow:
        f2 = follows.alias("f2")
        for r in c.execute(select(f2.c.followee_id, profiles.c.settings)
                           .join(profiles, profiles.c.user_id == f2.c.follower_id)
                           .where(f2.c.follower_id.in_(i_follow), f2.c.status == "accepted")).mappings():
            if _name(r["settings"]):
                via.setdefault(r["followee_id"], []).append(_name(r["settings"]))

    rows = c.execute(select(profiles.c.user_id, profiles.c.settings, profiles.c.created_at)
                     .where(profiles.c.onboarded).order_by(profiles.c.created_at.desc())).mappings().all()
    out = []
    for r in rows:
        if r["user_id"] in skip or not _name(r["settings"]):
            continue
        names = sorted(via.get(r["user_id"], []))
        program = (r["settings"] or {}).get("sloanProgram") or ""
        if r["user_id"] in follows_me:
            score, why = 1000, "Follows you"
        elif names:
            score = 100 + len(names)
            first = names[0].split()[0]
            why = f"Followed by {first}" + (f" and {len(names) - 1} other{'s' if len(names) > 2 else ''}" if len(names) > 1 else "")
        elif my_program and program == my_program:
            score, why = 10, f"Also in {program}"
        else:
            score, why = 0, "On Eventos"
        out.append((score, {**_person(r), "following": None, "followsMe": "accepted" if r["user_id"] in follows_me else None,
                            "why": why}))
    out.sort(key=lambda x: -x[0])  # stable: newest first within the same score
    return [p for _, p in out[:SUGGEST_LIMIT]]


def _summary(evs: list[dict[str, Any]]) -> dict[str, Any]:
    nxt = evs[0] if evs else None
    return {"eventCount": len(evs), "interestedCount": sum(e.get("rsvp") == "needs_action" for e in evs), "next": {"id": nxt["id"], "title": nxt["title"], "start": nxt["start"]} if nxt else None}


def _counts(c: Any, user_id: str) -> tuple[int, int]:
    """(followers, following), accepted only."""
    def n(col: Any) -> int:
        return c.execute(select(func.count()).select_from(follows).where(col == user_id, follows.c.status == "accepted")).scalar() or 0
    return n(follows.c.followee_id), n(follows.c.follower_id)


def profile(me: str, them: str) -> dict[str, Any] | None:
    """A person's profile page. Their events only if I follow them (accepted), or it's me (then: what my followers
    see, so hidden events are left out). None if there's no such person."""
    with db.engine().connect() as c:
        row = c.execute(select(profiles.c.user_id, profiles.c.settings, profiles.c.onboarded)
                        .where(profiles.c.user_id == them)).mappings().first()
        if not row or not row["onboarded"]:
            return None
        rel = _relations(c, me, [them])[them] if them != me else {"following": None, "followsMe": None}
        followers, following = _counts(c, them)
        visible = them == me or rel["following"] == "accepted"
        evs = _going(c, [them]).get(them, []) if visible else None
    return {**_person(row), **rel, "me": them == me, "followers": followers, "followingCount": following, "events": evs}


def _pending_count(c: Any, me: str) -> int:
    return c.execute(select(func.count()).select_from(follows)
                     .where(follows.c.followee_id == me, follows.c.status == "pending")).scalar() or 0


def pending_requests(me: str) -> int:
    with db.engine().connect() as c:
        return _pending_count(c, me)


def for_state(me: str) -> dict[str, Any]:
    """What the main pages need, on one connection: {event id: [{id, name}] of people I follow who are going} (for the
    "Alex and 2 others are going" line on cards), how many follow requests wait for me, and the events I hid.
    Empty if the People tables aren't there yet (migration not run), so the rest of the app keeps working."""
    try:
        return _for_state(me)
    except ProgrammingError:
        return {"friendsGoing": {}, "followRequests": 0, "hiddenFromFollowers": []}


def _for_state(me: str) -> dict[str, Any]:
    with db.engine().connect() as c:
        ids = _following_ids(c, me)
        names = {r["user_id"]: _name(r["settings"]) for r in c.execute(
            select(profiles.c.user_id, profiles.c.settings).where(profiles.c.user_id.in_(ids))).mappings()} if ids else {}
        going = _going(c, ids)
        requests = _pending_count(c, me)
        hidden = list(c.execute(select(hidden_attendance.c.event_id).where(hidden_attendance.c.user_id == me)).scalars())
    friends: dict[str, list[dict[str, str]]] = {}
    for user_id, evs in going.items():
        for ev in evs:
            if names.get(user_id):
                friends.setdefault(ev["id"], []).append({"id": user_id, "name": names[user_id],
                                                         "rsvpPending": ev["rsvp"] == "needs_action"})
    return {"friendsGoing": {k: sorted(v, key=lambda f: f["name"].lower()) for k, v in friends.items()},
            "followRequests": requests, "hiddenFromFollowers": hidden}


# ── changes ────────────────────────────────────────────────────

class PeopleError(ValueError):
    pass


def request(me: str, them: str) -> str:
    """Asks to follow them. Returns the status: "pending" (or "accepted" if it already was)."""
    if me == them:
        raise PeopleError("You can't follow yourself.")
    with db.engine().begin() as c:
        mine = c.execute(select(profiles.c.settings).where(profiles.c.user_id == me)).scalar()
        theirs = c.execute(select(profiles.c.onboarded).where(profiles.c.user_id == them)).scalar()
        if not _name(mine):
            raise PeopleError("Add your name in Settings → Preferences first, so they know who's asking.")
        if not theirs:
            raise PeopleError("That person isn't on Eventos.")
        r = c.execute(pg_insert(follows).values(follower_id=me, followee_id=them, status="pending")
                      .on_conflict_do_nothing().returning(follows.c.status)).scalar()
        if r is None:  # already asked (or already following)
            return c.execute(select(follows.c.status).where(follows.c.follower_id == me, follows.c.followee_id == them)).scalar()
        _notify(c, them, "follow", f"{_name(mine)} wants to follow you", "Accept or decline on the People page.")
        return "pending"


def respond(me: str, follower: str, accept: bool) -> None:
    with db.engine().begin() as c:
        where = and_(follows.c.follower_id == follower, follows.c.followee_id == me, follows.c.status == "pending")
        if accept:
            if c.execute(update(follows).where(where).values(status="accepted")).rowcount:
                name = _name(c.execute(select(profiles.c.settings).where(profiles.c.user_id == me)).scalar())
                _notify(c, follower, "follow", f"{name or 'Someone'} accepted your request",
                        "You can now see the events they're going to on the People page.")
        else:
            c.execute(delete(follows).where(where))


def unfollow(me: str, them: str) -> None:
    """Stops following them (or cancels my pending request)."""
    with db.engine().begin() as c:
        c.execute(delete(follows).where(follows.c.follower_id == me, follows.c.followee_id == them))


def remove_follower(me: str, them: str) -> None:
    with db.engine().begin() as c:
        c.execute(delete(follows).where(follows.c.follower_id == them, follows.c.followee_id == me))


def set_hidden(me: str, event_id: str, hidden: bool) -> None:
    with db.engine().begin() as c:
        if hidden:
            c.execute(pg_insert(hidden_attendance).values(user_id=me, event_id=event_id).on_conflict_do_nothing())
        else:
            c.execute(delete(hidden_attendance).where(hidden_attendance.c.user_id == me, hidden_attendance.c.event_id == event_id))
