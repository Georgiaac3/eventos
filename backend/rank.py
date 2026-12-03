"""Baseline relevance (keyword heuristics). The agent overwrites these with its own ratings."""
from __future__ import annotations

import json
import time
from bisect import bisect_left
from itertools import accumulate
from typing import Any

from .categorize import CATEGORIES_VERSION, PRO_CATEGORIES, by_keywords
from .util import ts, words

PRO = {"career", "recruit", "recruiting", "network", "networking", "founder", "founders", "startup", "startups", "vc", "venture",
       "investor", "panel", "conference", "workshop", "case", "talk", "lecture", "industry", "consulting", "pm", "product",
       "fintech", "ai", "tech", "biotech", "summit", "hackathon", "pitch", "symposium", "finance", "financial", "investing",
       "investment", "banking", "equity", "consultant", "strategy", "healthcare", "pharma", "recruiter", "interview",
       "mba", "alumni", "leadership", "entrepreneurship", "marketing"}
# Words for the event's format, not its purpose: a pottery workshop or a book talk isn't professional.
FORMAT_WORDS = {"workshop", "talk", "lecture", "panel", "case"}
PERSONAL = {"party", "dinner", "potluck", "music", "jazz", "concert", "run", "yoga", "fitness", "art", "comedy", "wine",
            "food", "social", "friends", "game", "hike", "dance", "pottery", "movie", "reading", "book",
            "pilates", "pickleball", "sport", "sports", "tournament", "workout", "gym", "barre", "boxing", "ski", "skiing",
            "soccer", "basketball", "tennis", "volleyball", "climbing", "trivia", "karaoke", "brunch", "tango", "salsa",
            "museum", "film", "screening", "theater", "theatre", "gallery", "exhibition", "celebration", "holiday"}
# Categories that make an event personal when nothing marks it professional.
PERSONAL_CATEGORIES = {"food", "party", "arts", "sports", "culture"}


def profile_hash(p: dict[str, Any]) -> str:
    parts: list[Any] = [sorted(p["interests"]), p["about"], p["professionalMix"]]
    rp = p.get("resumeProfile")
    if rp:  # only when there is one, so users without a resume keep their existing scores
        parts.append([rp.get("summary"), sorted(rp.get("keywords") or [])])
    return json.dumps(parts)


# Interests that stand for a feed category: "Matches <interest>" is only said when the event has one of these
# categories too, so the reason line and the category filter always agree (and "Boston Food Bank" doesn't match "food").
INTEREST_CATEGORIES: dict[str, set[str]] = {
    "food": {"food"},
    "parties": {"party"}, "party": {"party"},
    "music": {"arts"}, "comedy": {"arts"}, "art": {"arts"}, "arts": {"arts"}, "film": {"arts"}, "theater": {"arts"},
    "running": {"sports"}, "fitness": {"sports"}, "outdoors": {"sports"}, "sports": {"sports"}, "yoga": {"sports"},
    "hiking": {"sports"},
    "ai": {"tech"}, "startups": {"tech"}, "tech": {"tech"}, "product management": {"tech"}, "hackathons": {"tech", "workshop"},
    "venture capital": {"tech", "finance"}, "fintech": {"tech", "finance"},
    "finance": {"finance"}, "investing": {"finance"}, "banking": {"finance"}, "private equity": {"finance"},
    "consulting": {"consulting"}, "strategy": {"consulting"},
    "healthcare": {"health"}, "biotech": {"health", "tech"},
    **{k: {"culture"} for k in (
        "cultural heritage", "international", "language exchange", "faith & spirituality", "jewish", "christian", "muslim",
        "hindu", "buddhist", "black community", "hispanic & latino", "asian", "south asian", "lgbtq+", "women in business",
        "first-gen", "veterans")},
}
# Interests that count as matched whenever the event has their category, even without the word itself
# (a "pizza provided" event matches the "food" interest).
CATEGORY_IS_ENOUGH = {"food"}
PRO_INTERESTS = {"ai", "startups", "venture capital", "product management", "consulting", "fintech", "climate", "biotech",
                 "healthcare", "policy", "hackathons", "design", "finance", "investing", "banking", "private equity",
                 "strategy", "women in business", "entrepreneurship", "marketing", "real estate"}


def event_categories(ev: dict[str, Any]) -> set[str]:
    """The event's feed categories; keyword guesses until it has been categorized."""
    return set(ev["categories"]) if ev.get("categoriesBy") else set(by_keywords(ev))


def is_pro_interest(interest: str) -> bool:
    i = interest.lower().strip()
    return i in PRO_INTERESTS or bool(INTEREST_CATEGORIES.get(i, set()) & PRO_CATEGORIES) or bool(set(words(i)) & PRO)


def category(ev: dict[str, Any], cats: set[str] | None = None) -> str:
    """professional / personal. Any professional side wins: a finance club dinner is professional. But an event needs
    some professional sign to count as one: a pilates class or a pickleball tournament is personal.
    Pass `cats` (event_categories(ev)) when you already have it, to skip recomputing it."""
    cats = event_categories(ev) if cats is None else cats
    if cats & PRO_CATEGORIES:
        return "professional"
    if set(words(f"{ev['title']} {' '.join(ev.get('tags') or [])}")) & (PRO - FORMAT_WORDS):
        return "professional"
    if ev.get("category"):  # the platform's own guess (Partiful: personal)
        return ev["category"]
    if cats & PERSONAL_CATEGORIES:
        return "personal"
    w = set(words(f"{ev['title']} {' '.join(ev.get('tags') or [])} {(ev.get('description') or '')[:300]}"))
    # Nothing known either way (not yet tagged by the AI) stays professional: research talks, pitch nights.
    return "personal" if len(w & PERSONAL) > len(w & PRO) else "professional"


def categories_key(ev: dict[str, Any]) -> str:
    """Changes whenever the event's categories do, so baseline scores and reasons get recomputed."""
    return f"{CATEGORIES_VERSION}:{','.join(sorted(event_categories(ev)))}"


class BusyIndex:
    """The user's busy blocks, parsed once and sorted, for fast clash checks.

    A busy block clashes with [s, e) when it starts before e and ends after s. Among the blocks starting before e
    (a prefix of the sorted list, found by binary search), one ends after s exactly when the latest end in that
    prefix does, so each check is O(log n) instead of re-parsing every block for every event.
    """

    def __init__(self, busy: list[dict[str, str]]):
        blocks = sorted((ts(b["start"]), ts(b["end"])) for b in busy)
        self.starts = [a for a, _ in blocks]
        self.max_end = list(accumulate((b for _, b in blocks), max))

    def overlaps(self, s: float, e: float) -> bool:
        i = bisect_left(self.starts, e)
        return i > 0 and self.max_end[i - 1] > s


def conflicts(ev: dict[str, Any], busy: BusyIndex) -> bool:
    s = ts(ev["start"])
    e = ts(ev["end"]) if ev.get("end") else s + 7200
    return busy.overlaps(s, e)


def heuristic(ev: dict[str, Any], p: dict[str, Any]) -> tuple[int, str]:
    title, tags = words(ev["title"]), [w for t in ev.get("tags", []) for w in words(t)]
    desc = set(words(ev.get("description", "")))
    cats = event_categories(ev)
    score, hits = 0, []
    for interest in p["interests"]:
        iw = words(interest)
        if not iw:
            continue
        linked = INTEREST_CATEGORIES.get(interest.lower().strip())
        if linked is not None and not (linked & cats):
            continue  # e.g. "food" on a food bank event: not tagged Food provided, so not a match
        if all(w in title or w in tags for w in iw):
            score, _ = score + 22, hits.append(interest)
        elif all(w in desc or w in title or w in tags for w in iw):
            score, _ = score + 12, hits.append(interest)
        elif interest.lower().strip() in CATEGORY_IS_ENOUGH:
            score, _ = score + 12, hits.append(interest)
    score = min(60, score)
    hits.sort(key=lambda i: not is_pro_interest(i))  # professional matches first: "Matches finance, food"
    about = {w for w in words(p["about"]) if len(w) > 3}
    score += min(12, 4 * len(about & (set(title) | set(tags) | desc)))
    # Background from the resume: its keywords ("fintech", "private equity") count like a lighter interest.
    taken = {i.lower().strip() for i in p["interests"]}
    background: list[str] = []
    bonus = 0
    # Matched as a phrase: "data science" must appear as those two words in a row, not "data" here and "science" there.
    head = f" {' '.join(title)} {' '.join(tags)} "
    body = f" {' '.join(words(ev.get('description', '')))} "
    for kw in ((p.get("resumeProfile") or {}).get("keywords") or []):
        kw_words = words(kw)
        if not kw_words or kw.lower() in taken:
            continue
        phrase = f" {' '.join(kw_words)} "
        if phrase in head:
            bonus, _ = bonus + 8, background.append(kw)
        elif phrase in body:
            bonus, _ = bonus + 4, background.append(kw)
    score += min(16, bonus)
    cat = category(ev, cats)
    pref = p["professionalMix"] / 100 if cat == "professional" else 1 - p["professionalMix"] / 100
    score += round(pref * 20)
    days = (ts(ev["start"]) - time.time()) / 86400
    score += round(8 * (1 - days / 14)) if days < 14 else 0
    reason = (f"Matches {', '.join(hits[:3])}" if hits
              else f"Fits your background: {', '.join(background[:3])}" if background
              else "Professional event near you" if cat == "professional" else "Social event near you")
    return max(0, min(100, score)), reason


def score_events(state: dict[str, Any]) -> None:
    p, h = state["profile"], profile_hash(state["profile"])
    for eid, ev in state["events"].items():
        cur = state["scores"].get(eid)
        if cur and cur.get("source") == "user":  # the user's own answer always wins
            continue
        # Baseline scores also depend on the event's categories, so their stored hash includes them (no extra column).
        hk = f"{h}#{categories_key(ev)}"
        if cur and cur.get("profileHash") == (hk if cur.get("source") == "heuristic" else h):
            continue
        s, r = heuristic(ev, p)
        state["scores"][eid] = {"score": s, "reason": r, "source": "heuristic", "profileHash": hk}
