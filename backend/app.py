"""Eventos API (FastAPI). Served at /api/* — by uvicorn locally, by Vercel's Python runtime in production."""
from __future__ import annotations

import json
import queue
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Annotated, Any, Callable, Literal
from urllib.parse import unquote

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import ProgrammingError

from . import config, resume, social, store
from .auth import User, current_user
from .agent import run_agent, run_scan
from .pipeline import digest_by_rules, push_notification, ranked, run_rules, sign_up, sync_all, tag_events
from .connectors import LABEL
from .ics import build_ics, check_calendar
from .calibrate import USER_BOOST, pick_uncertain
from .rank import profile_hash, score_events
from .util import now_iso, ts

app = FastAPI(title="Eventos API", docs_url="/api/docs", openapi_url="/api/openapi.json")


@app.exception_handler(ProgrammingError)
def _missing_table(request: Request, exc: ProgrammingError) -> JSONResponse:
    """A table the code expects isn't in the database yet: say how to fix it instead of a bare 500."""
    if "does not exist" in str(exc.orig):
        return JSONResponse({"detail": "The database is missing tables this version needs. Run `npm run db:migrate`."}, status_code=503)
    raise exc


def _scan(s: dict[str, Any]) -> dict[str, Any]:
    return _decide(s, sync_all(s))


def _decide(s: dict[str, Any], sync: dict[str, Any] | None) -> dict[str, Any]:
    """Everything a scan does after syncing: score, then let the agent (or the rules) act."""
    score_events(s)
    if s["profile"]["onboarded"] and config.agent_available():
        run = run_scan(s)
        if run is None:  # nothing new to review: no model call
            return {"mode": "agent", "sync": sync, "run": None, "skipped": True}
        if not run["error"]:
            return {"mode": "agent", "sync": sync, "run": run}
        return {"mode": "rules", "sync": sync, "run": run, "actions": run_rules(s)}
    return {"mode": "rules", "sync": sync, "actions": run_rules(s)}


def _digest(s: dict[str, Any]) -> dict[str, Any]:
    if s["profile"]["onboarded"] and config.agent_available():
        before = len(s["digests"])
        run = run_agent(s, "digest")
        if not run["error"]:
            return {"mode": "agent", "run": run, "digest": s["digests"][0] if len(s["digests"]) > before else None}
    return {"mode": "rules", "digest": digest_by_rules(s)}


PLAN_STATUSES = {"confirmed": "Going", "needs_action": "RSVP pending"}


def _plans(s: dict[str, Any]) -> list[dict[str, Any]]:
    """Events you're going to (or have a spot or pending RSVP for), soonest first."""
    out = []
    for eid, su in s["signups"].items():
        ev = s["events"].get(eid)
        if ev and su["status"] in PLAN_STATUSES:
            out.append({"event": ev, "signup": su})
    out.sort(key=lambda p: p["event"]["start"])
    return out


# The event fields the pages show (EventItem in lib/api.ts). Descriptions, tags and platform extras stay on the server:
# they were most of the /api/state response, and only the agent reads them.
PAGE_FIELDS = ("id", "platform", "title", "url", "imageUrl", "logoUrl", "start", "end", "location", "host", "price", "category", "categories",
               "soldOut")


def _slim(ev: dict[str, Any]) -> dict[str, Any]:
    return {k: ev[k] for k in PAGE_FIELDS if k in ev}


def _slim_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{**r, "event": _slim(r["event"])} for r in rows]


@app.get("/api/state")
def get_state(user: User = Depends(current_user)) -> dict[str, Any]:
    s = store.load(user.id, read_only=True)
    return {
        **social.for_state(user.id),  # friendsGoing, followRequests, hiddenFromFollowers
        "user": {"id": user.id, "email": user.email},
        "profile": s["profile"],
        "resume": s["resume"],
        "connections": s["connections"],
        "feed": _slim_rows(ranked(s)),
        "otherPrograms": _slim_rows(ranked(s, other_programs=True)),  # limited to other Sloan programs; hidden unless asked for
        "signups": s["signups"],
        "notifications": s["notifications"][:30],
        "agentRuns": s["agentRuns"][:8],
        "agentNotes": s["agentNotes"],
        "lastSync": s["lastSync"],
        "busyCount": len(s["busy"]),
        "busy": s["busy"][:300],
        "myCalendar": s.get("myCalendar", [])[:1500],
        "plans": _slim_rows(_plans(s)),
        "agentAvailable": config.agent_available(),
    }


SloanProgram = Literal["MBA", "Executive MBA", "MFin", "MBAn", "LGO", "MSMS"]  # keep in sync with SLOAN_PROGRAMS in lib/api.ts


class ProfileIn(BaseModel):
    onboarded: bool | None = None
    name: str | None = None
    email: str | None = None
    sloanProgram: SloanProgram | None = None
    interests: list[str] | None = None
    about: str | None = None
    professionalMix: int | None = None
    digestMax: int | None = None
    hotThreshold: int | None = None
    avoidConflicts: bool | None = None


@app.post("/api/profile")
def post_profile(body: ProfileIn, user: User = Depends(current_user)) -> dict[str, Any]:
    with store.transaction(user.id) as s:
        s["profile"].update(body.model_dump(exclude_none=True))
        s["profile"]["digestMax"] = max(1, min(20, int(s["profile"]["digestMax"])))
        return s["profile"]


# ── resume ──
# The browser sends the file as the raw request body (no multipart parser needed) with its name in X-Filename.
# 4 MB keeps uploads under Vercel's 4.5 MB request limit.
RESUME_MAX_BYTES = 4 * 1024 * 1024
RESUME_TYPES = {  # extension → (stored content type, magic bytes the file must start with)
    ".pdf": ("application/pdf", b"%PDF"),
    ".docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", b"PK\x03\x04"),
    # Old .doc (Word 97-2003) isn't accepted: it can't be read reliably. Users save it as PDF instead.
}


def _read_resume(user_id: str, filename: str, content_type: str, data: bytes) -> dict[str, Any]:
    """Build the background profile from the file and store it; {"profile", "profileError"} for the page."""
    try:
        rp, err = resume.build_profile(filename, content_type, data), None
    except resume.ResumeError as e:
        rp, err = None, str(e)
    with store.transaction(user_id) as s:
        s["profile"]["resumeProfile"] = rp
    return {"profile": rp, "profileError": err}


@app.post("/api/resume")
async def post_resume(request: Request, x_filename: str = Header(default="resume"),
                      user: User = Depends(current_user)) -> dict[str, Any]:
    filename = unquote(x_filename).replace("/", "_").replace("\\", "_").strip()[:200] or "resume"
    kind = RESUME_TYPES.get(Path(filename).suffix.lower())
    if not kind:
        raise HTTPException(415, "Upload a PDF or Word (.docx) file. For an older .doc file, save it as PDF first.")
    if int(request.headers.get("content-length") or 0) > RESUME_MAX_BYTES:
        raise HTTPException(413, "That file is over 4 MB. Try exporting a smaller PDF.")
    data = await request.body()
    if len(data) > RESUME_MAX_BYTES:
        raise HTTPException(413, "That file is over 4 MB. Try exporting a smaller PDF.")
    content_type, magic = kind
    if not data.startswith(magic):
        raise HTTPException(415, "That file doesn't look like a real PDF or Word document.")
    info = await run_in_threadpool(store.save_resume, user.id, filename, content_type, data)
    # Read it right away (one AI call); the file is kept even if reading fails, and can be retried.
    return {**info, **await run_in_threadpool(_read_resume, user.id, filename, content_type, data)}


@app.post("/api/resume/analyze")
def analyze_resume(user: User = Depends(current_user)) -> dict[str, Any]:
    """Read the stored resume again (e.g. one uploaded before resume reading existed, or after a failure)."""
    f = store.resume_file(user.id)
    if not f:
        raise HTTPException(404, "No resume uploaded.")
    return _read_resume(user.id, *f)


class ResumeProfileIn(BaseModel):
    summary: str = Field(max_length=400)
    keywords: list[Annotated[str, Field(max_length=60)]] = Field(max_length=30)


@app.post("/api/resume/profile")
def edit_resume_profile(body: ResumeProfileIn, user: User = Depends(current_user)) -> dict[str, Any]:
    """The user's corrections to what was read from their resume."""
    with store.transaction(user.id) as s:
        if not s["profile"].get("resumeProfile"):
            raise HTTPException(404, "No resume profile to edit.")
        s["profile"]["resumeProfile"] = resume.apply_edit(s["profile"]["resumeProfile"], body.summary, body.keywords)
        return {"profile": s["profile"]["resumeProfile"]}


@app.post("/api/resume/delete")
def delete_resume(user: User = Depends(current_user)) -> dict[str, bool]:
    store.delete_resume(user.id)
    with store.transaction(user.id) as s:
        s["profile"]["resumeProfile"] = None  # the background read from it goes too
    return {"ok": True}


def _check_calendar_links(body: dict[str, dict[str, Any]], saved: dict[str, Any]) -> None:
    """Every newly added calendar link (your calendar, club calendars) must be a working iCalendar feed: a random
    link is refused with the reason, before anything is saved. Links already saved aren't fetched again."""
    new: list[str] = []
    for key, val in body.items():
        urls = val.get("icsUrls") if isinstance(val, dict) else None
        if not isinstance(urls, list) or key not in saved:
            continue
        before = set(saved[key].get("icsUrls") or [])
        new += [u.strip() for u in urls if isinstance(u, str) and u.strip() and u.strip() not in before]
    new = list(dict.fromkeys(new))
    if not new:
        return
    with ThreadPoolExecutor(max_workers=min(8, len(new))) as pool:
        for url, why in zip(new, pool.map(check_calendar, new)):
            if why:
                short = url if len(url) <= 60 else url[:57] + "…"
                raise HTTPException(400, f"{why} ({short})" if len(new) > 1 else why)


@app.post("/api/connections")
def post_connections(body: dict[str, dict[str, Any]], user: User = Depends(current_user)) -> dict[str, bool]:
    _check_calendar_links(body, store.load(user.id, read_only=True)["connections"])
    with store.transaction(user.id) as s:
        for key, val in body.items():
            if key in s["connections"]:
                s["connections"][key].update({k: v for k, v in val.items() if k in s["connections"][key]})
    return {"ok": True}


def _agent_later(s: dict[str, Any]) -> bool:
    """Will the page follow this request with /api/agent/scan (which tags new events, then lets the agent act)?"""
    return s["profile"]["onboarded"] and config.agent_available()


def _agent_pending(s: dict[str, Any]) -> bool:
    """After a sync: will the page follow up with /api/agent/scan? Without the agent, the rules act right away."""
    if _agent_later(s):
        return True
    run_rules(s)
    return False


@app.post("/api/scan")
def post_scan(user: User = Depends(current_user)) -> dict[str, Any]:
    """Refresh: sync and re-score, then answer at once so the feed updates. The page then calls /api/agent/scan
    (a separate request, so it can take its time) when agentPending is true."""
    with store.transaction(user.id) as s:
        later = _agent_later(s)
        sync = sync_all(s, tag=not later)  # with the agent, tagging moves to /api/agent/scan too
        score_events(s)
        return {"sync": sync, "agentPending": _agent_pending(s)}


@app.post("/api/agent/scan")
def post_agent_scan(user: User = Depends(current_user)) -> dict[str, Any]:
    """The slow half of a scan, on events already synced: tag new events, then let the agent rate, alert, grab spots."""
    with store.transaction(user.id) as s:
        tag_events(s)
        return _decide(s, None)


@app.post("/api/calibration")
def post_calibration(user: User = Depends(current_user)) -> dict[str, Any]:
    """Sign-up step: load events (no agent yet) and return a few the user should mark interested or not.
    Events aren't tagged here (keyword guesses are enough to pick from); /api/agent/scan tags them afterwards."""
    with store.transaction(user.id) as s:
        sync_all(s, tag=not config.agent_available())
        score_events(s)
        return {"events": pick_uncertain(s)}


class CalibrationAnswer(BaseModel):
    eventId: str
    answer: Literal["yes", "no", "unsure"]


class CalibrationIn(BaseModel):
    answers: list[CalibrationAnswer] = []


@app.post("/api/calibration/answers")
def post_calibration_answers(body: CalibrationIn, user: User = Depends(current_user)) -> dict[str, Any]:
    """Save the sign-up answers, finish onboarding, and build the feed (events were just synced; no re-sync).
    The agent's review runs afterwards through /api/agent/scan when agentPending is true."""
    with store.transaction(user.id) as s:
        h = profile_hash(s["profile"])
        for a in body.answers:
            if a.eventId not in s["events"]:
                continue
            if a.answer == "no" and a.eventId not in s["dismissed"]:
                s["dismissed"].append(a.eventId)
            elif a.answer == "yes":
                s["scores"][a.eventId] = {"score": USER_BOOST, "reason": "You said you're interested", "source": "user", "profileHash": h}
        s["profile"]["onboarded"] = True
        score_events(s)
        return {"agentPending": _agent_pending(s)}


@app.post("/api/digest")
def post_digest(user: User = Depends(current_user)) -> dict[str, Any]:
    with store.transaction(user.id) as s:
        return _digest(s)


class AskTurn(BaseModel):
    """An earlier question and answer in the same chat session, so follow-ups have context."""
    q: str = Field(max_length=1000)
    a: str = Field(max_length=8000)


class AskIn(BaseModel):
    message: str
    history: list[AskTurn] = Field(default_factory=list, max_length=50)
    cards: list[Annotated[str, Field(max_length=300)]] = Field(default_factory=list, max_length=60)  # ids shown under the chat


HISTORY_TURNS = 10  # earlier turns the agent sees; older ones still show on the page


@app.post("/api/ask")
def post_ask(body: AskIn, user: User = Depends(current_user)) -> StreamingResponse:
    """Answer a question, streamed as it's written: one JSON object per line (NDJSON).
      {"type": "status", "text": "…"}  what the agent is doing (fetching events, checking your calendar…)
      {"type": "text", "text": "…"}    the next words of the answer
      {"type": "clear"}                drop the words so far (the agent was thinking aloud before using tools)
      {"type": "done", "run": {…}}     the finished run record (its summary is the whole answer, or its error)
    The agent runs on its own thread and saves when it's done, even if the page stops listening."""
    if not config.agent_available():
        raise HTTPException(400, "Set ANTHROPIC_API_KEY (and ANTHROPIC_BASE_URL for Parley) to talk to the agent.")
    message = body.message.strip()[:1000]
    if not message:
        raise HTTPException(400, "Ask something first.")
    events: queue.Queue[dict[str, Any] | None] = queue.Queue()

    def work() -> None:
        try:
            with store.transaction(user.id) as s:
                last = (s.get("lastSync") or {}).get("at")
                if not last or time.time() - ts(last) > 3600:
                    events.put({"type": "status", "text": "Checking for new events…"})
                    sync_all(s, tag=False)  # tagging can wait for the next refresh; answer sooner
                    score_events(s)
                events.put({"type": "status", "text": "Thinking…"})
                history = [{"q": t.q.strip(), "a": t.a.strip()} for t in body.history[-HISTORY_TURNS:] if t.q.strip() and t.a.strip()]
                run = run_agent(s, "ask", message, on_event=events.put, history=history, cards=body.cards)
            events.put({"type": "done", "run": run})
        except Exception as e:  # e.g. the database is unreachable: tell the page instead of cutting the stream
            events.put({"type": "done", "run": {"summary": "", "error": f"Something went wrong: {e}", "steps": []}})
        finally:
            events.put(None)

    threading.Thread(target=work, daemon=True).start()

    def lines():
        while (e := events.get()) is not None:
            yield json.dumps(e, default=str) + "\n"

    # no-transform / X-Accel-Buffering: ask proxies not to hold the stream back to compress or buffer it.
    return StreamingResponse(lines(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


class SignupIn(BaseModel):
    eventId: str
    # signup: you're RSVPing on the event's page (we never register you). done: you finished that RSVP. release: drop it.
    # book: an old agent "held" spot (from before sign-ups were removed) that you'll RSVP to yourself.
    action: Literal["signup", "release", "done", "book"]


@app.post("/api/signup")
def post_signup(body: SignupIn, user: User = Depends(current_user)) -> dict[str, Any]:
    with store.transaction(user.id) as s:
        ev = s["events"].get(body.eventId)
        if not ev:
            raise HTTPException(404, "Unknown event")
        cur = s["signups"].get(body.eventId)
        if body.action == "signup":
            if cur and cur["status"] == "confirmed":  # already answered "Yes, I RSVP'd" (the popup can beat this request)
                return cur
            r = sign_up(s, body.eventId, "user")
            push_notification(s, "signup", f"Finish your RSVP: {ev['title']}", r["note"] or "", [body.eventId])
            return r
        if not cur:
            raise HTTPException(400, "No sign-up for this event")
        if body.action == "book":
            # An old agent hold (nothing was booked): you RSVP on the event's page, then we ask whether you did.
            if cur["status"] != "held":
                return cur
            cur.update(status="needs_action", simulated=False, note="Book your spot on the event's page.",
                       actionUrl=ev.get("url"), at=now_iso())
            return cur
        if body.action == "done":
            if cur["status"] != "needs_action":  # answered on another tab, or already removed: leave it as it is
                return cur
            cur["status"] = "confirmed"
            cur["note"] = None
            cur["at"] = now_iso()
            return cur
        rsvpd = cur["status"] == "confirmed" and not cur.get("simulated")  # you told us you RSVP'd on the platform
        cur["status"] = "declined"
        if rsvpd:
            cur["note"] = "Released. Cancel your RSVP on the platform so someone else can take the spot."
        cur["at"] = now_iso()
        return cur


class EventIn(BaseModel):
    eventId: str


@app.post("/api/dismiss")
def post_dismiss(body: EventIn, user: User = Depends(current_user)) -> dict[str, bool]:
    with store.transaction(user.id) as s:
        if body.eventId not in s["dismissed"]:
            s["dismissed"].append(body.eventId)
    return {"ok": True}


@app.post("/api/notifications/read")
def post_read(user: User = Depends(current_user)) -> dict[str, bool]:
    with store.transaction(user.id) as s:
        for n in s["notifications"]:
            n["read"] = True
    return {"ok": True}


# ── people ──

@app.get("/api/people")
def get_people(user: User = Depends(current_user)) -> dict[str, Any]:
    return social.people(user.id)


@app.get("/api/people/requests")
def get_people_requests(user: User = Depends(current_user)) -> dict[str, int]:
    """For the badge on the People link in the top bar."""
    return {"count": social.pending_requests(user.id)}


@app.get("/api/people/search")
def get_people_search(q: str = "", user: User = Depends(current_user)) -> list[dict[str, Any]]:
    return social.search(user.id, q)


@app.get("/api/people/{person_id}")
def get_person(person_id: str, user: User = Depends(current_user)) -> dict[str, Any]:
    """Someone's profile: who they are, how you're connected and, if you follow them, the events they're going to."""
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", person_id):
        raise HTTPException(404, "No such person")
    p = social.profile(user.id, person_id)
    if p is None:
        raise HTTPException(404, "No such person")
    if p["events"] is not None:
        p["events"] = [_slim(ev) for ev in p["events"]]
    return p


class PersonIn(BaseModel):
    userId: str = Field(pattern=r"^[0-9a-fA-F-]{36}$")  # a profile's user id (UUID)
    action: Literal["follow", "unfollow", "accept", "decline", "remove"]


@app.post("/api/people")
def post_people(body: PersonIn, user: User = Depends(current_user)) -> dict[str, bool]:
    try:
        if body.action == "follow":
            social.request(user.id, body.userId)
        elif body.action == "unfollow":
            social.unfollow(user.id, body.userId)
        elif body.action in ("accept", "decline"):
            social.respond(user.id, body.userId, body.action == "accept")
        else:
            social.remove_follower(user.id, body.userId)
    except social.PeopleError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


class HideIn(BaseModel):
    eventId: str
    hidden: bool


@app.post("/api/people/hide")
def post_hide(body: HideIn, user: User = Depends(current_user)) -> dict[str, bool]:
    """"Hide me from this event": people who follow you won't see you're going."""
    social.set_hidden(user.id, body.eventId, body.hidden)
    return {"ok": True}


@app.post("/api/reset")
def post_reset(user: User = Depends(current_user)) -> dict[str, bool]:
    store.reset(user.id, user.email)
    return {"ok": True}


@app.get("/api/calendar/{token}.ics")
def calendar_feed(token: str) -> Response:
    """Subscribable feed of your plans, for Apple / Google / Outlook calendar."""
    user_id = store.user_for_feed_token(token)
    if not user_id:
        raise HTTPException(404, "Not found")
    s = store.load(user_id)
    items = []
    for p in _plans(s):
        ev, su = p["event"], p["signup"]
        pending = su["status"] != "confirmed"
        lines = [
            f"Status: {PLAN_STATUSES[su['status']]}" + (" — finish your RSVP at the link below" if su["status"] == "needs_action" else ""),
            f"From: {LABEL.get(ev['platform'], ev['platform'])}" + (f" · hosted by {ev['host']}" if ev.get("host") else ""),
            ev.get("url") or "",
            "",
            (ev.get("description") or "")[:800],
        ]
        items.append({
            "uid": ev["id"], "title": ("(RSVP pending) " if su["status"] == "needs_action" else "") + ev["title"],
            "start": ev["start"], "end": ev.get("end"), "location": ev.get("location"), "url": ev.get("url"),
            "description": "\n".join(lines).strip(), "status": "TENTATIVE" if pending else "CONFIRMED", "updated": su.get("at"),
        })
    return Response(build_ics("Eventos", items), media_type="text/calendar; charset=utf-8",
                    headers={"Content-Disposition": 'inline; filename="eventos.ics"', "Cache-Control": "no-cache"})


def _check_cron(authorization: str | None) -> None:
    if config.CRON_SECRET and authorization == f"Bearer {config.CRON_SECRET}":
        return
    if not config.CRON_SECRET and not config.ON_VERCEL:
        return  # local dev
    raise HTTPException(401, "unauthorized")


@app.get("/api/cron/scan")
def cron_scan(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _check_cron(authorization)
    return _for_each_user(_scan)


@app.get("/api/cron/digest")
def cron_digest(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _check_cron(authorization)

    def run(s: dict[str, Any]) -> dict[str, Any]:
        sync_all(s)
        score_events(s)
        return _digest(s)
    return _for_each_user(run)


def _for_each_user(fn: Callable[[dict[str, Any]], dict[str, Any]]) -> dict[str, Any]:
    """Cron jobs run for every onboarded user; one user's failure doesn't stop the rest."""
    out: dict[str, Any] = {}
    for user_id in store.onboarded_users():
        try:
            with store.transaction(user_id) as s:
                r = fn(s)
            out[user_id] = {"ok": True, "mode": r.get("mode")}
        except Exception as e:
            out[user_id] = {"ok": False, "error": str(e)}
    return {"users": len(out), "results": out}
