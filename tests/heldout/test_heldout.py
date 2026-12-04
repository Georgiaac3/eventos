"""Held-out evaluation: 12 real events never used while building or tuning the app, labeled by a person.

Rules:
  - Don't change the app by looking at these cases. When one fails, fix the general problem using a different example,
    then re-run this set only to measure. If the set has been "used up" (code was tuned to it), pick a fresh one.
  - Empty label cells are skipped, not counted as wrong.

Run:
  npm test                                   (or: .venv/bin/pytest tests/heldout -v)
  HELDOUT_LIVE=1 npm test                    re-tags the events with the AI first (needs ANTHROPIC_API_KEY; costs a few
                                             cents and fetches the event pages), to measure today's tagging instead of
                                             the tags frozen in events.json.

Files: events.json (frozen events), labels.csv (the person's answers), LABELING.md (how to label),
profile.local.json (the labeler's interests for the relevance checks; kept out of git, relevance is skipped without it).
"""
from __future__ import annotations

import copy
import csv
import json
import os
import time
from datetime import datetime, timezone
from itertools import combinations
from pathlib import Path

import pytest

from backend.audience import PROGRAMS, restricted_to
from backend.categorize import CATEGORIES
from backend.pipeline import NOT_FOR_STUDENTS
from backend.rank import category, event_categories, heuristic

HERE = Path(__file__).parent
EVENTS = {e["case"]: e for e in json.loads((HERE / "events.json").read_text())["events"]}
with open(HERE / "labels.csv", newline="") as f:
    LABELS = {r["case"]: {k: (v or "").strip() for k, v in r.items()} for r in csv.DictReader(f)}
PROFILE_FILE = HERE / "profile.local.json"
# Relevance scoring counts days until the event; judge it as of when the set was frozen, so results don't drift.
FROZEN_AT = datetime(2026, 12, 3, 23, 0, tzinfo=timezone.utc).timestamp()
CASES = sorted(EVENTS)
RANK = {"low": 0, "medium": 1, "high": 2}
ALLOWED = {"type": {"professional", "personal"}, "food": {"yes", "no"}, "hide": {"yes", "no"}, "relevance": set(RANK)}


def _split(cell: str) -> set[str]:
    return {x.strip() for x in cell.replace(",", ";").split(";") if x.strip()}


def _category_names() -> dict[str, str]:
    """Every way to write a category -> its code: the code ("arts"), the name the app shows ("Arts & Music"), and each
    part of that name ("Community" from "Cultural & Community", "Talk" from "Talk / Panel")."""
    names: dict[str, str] = {}
    for code, shown in CATEGORIES.items():
        names[code] = code
        names[shown.lower()] = code
        for part in shown.replace("/", "&").split("&"):
            names.setdefault(part.strip().lower(), code)
    return names


CATEGORY_NAMES = _category_names()


def _categories(cell: str) -> set[str]:
    """Labeled categories as codes; unknown names are kept as written (test_labels_are_valid flags them)."""
    return {CATEGORY_NAMES.get(x.lower(), x.lower()) for x in _split(cell)}


def label(case: str, column: str) -> str:
    v = LABELS.get(case, {}).get(column, "")
    if not v:
        pytest.skip(f"{case} {column}: not labeled yet")
    return v.lower() if column in ALLOWED or column == "categories" else v


@pytest.fixture(scope="session")
def events() -> dict[str, dict]:
    """The events as the app sees them: frozen tags, or freshly re-tagged with HELDOUT_LIVE=1."""
    evs = copy.deepcopy(EVENTS)
    if os.environ.get("HELDOUT_LIVE") != "1":
        return evs
    from backend import config, store
    from backend.categorize import categorize_events
    if not config.agent_available():
        pytest.skip("HELDOUT_LIVE=1 needs ANTHROPIC_API_KEY")
    s = store.default_state()
    for e in evs.values():
        s["events"][e["id"]] = {k: v for k, v in e.items()
                                if k not in ("categories", "categoriesBy", "categoriesV", "audience", "audienceV")}
    categorize_events(s)
    return {case: s["events"][e["id"]] for case, e in evs.items()}


# ── the labels themselves ─────────────────────────────────────

def test_labels_cover_every_case():
    assert sorted(LABELS) == CASES, "labels.csv must have one row per case (H01–H12)"


@pytest.mark.parametrize("case", CASES)
def test_labels_are_valid(case):
    """Catches typos in labels.csv (a typo would otherwise count as the app being wrong)."""
    row = LABELS.get(case, {})
    problems = [f"{col}={row[col]!r}" for col, ok in ALLOWED.items() if row.get(col) and row[col].lower() not in ok]
    problems += [f"category {c!r}" for c in _categories(row.get("categories", "")) if c not in CATEGORIES]
    progs = _split(row.get("programs", ""))
    if progs and progs != {"open"}:
        problems += [f"program {p!r}" for p in progs if p not in PROGRAMS]
    assert not problems, f"{case}: invalid labels: {', '.join(problems)}"


# ── one check per event ───────────────────────────────────────

@pytest.mark.parametrize("case", CASES)
def test_type(events, case):
    """Professional vs personal (decides the work/play mix and which events count as career)."""
    want = label(case, "type")
    got = category(events[case])
    assert got == want, f"{case} {EVENTS[case]['title']!r}: app says {got}, label says {want}"


@pytest.mark.parametrize("case", CASES)
def test_food(events, case):
    """The 'Food provided' filter."""
    want = label(case, "food") == "yes"
    got = "food" in event_categories(events[case])
    assert got == want, f"{case} {EVENTS[case]['title']!r}: app says food={got}, label says {want}"


@pytest.mark.parametrize("case", CASES)
def test_categories(events, case):
    """Category tags overlap the labeled ones well enough (Jaccard >= 0.5: e.g. 2 of 3 right, nothing wild)."""
    want = _categories(label(case, "categories"))
    got = event_categories(events[case])
    overlap = len(want & got) / len(want | got) if want | got else 1.0
    assert overlap >= 0.5, (f"{case} {EVENTS[case]['title']!r}: overlap {overlap:.2f}; app {sorted(got)}, "
                            f"label {sorted(want)} (missing {sorted(want - got)}, extra {sorted(got - want)})")


@pytest.mark.parametrize("case", CASES)
def test_programs(events, case):
    """Which Sloan programs may attend ('open' = everyone): decides who sees it."""
    cell = _split(label(case, "programs"))
    want = set() if cell == {"open"} else cell
    got = set(restricted_to(events[case]))
    assert got == want, f"{case} {EVENTS[case]['title']!r}: app says {sorted(got) or 'open'}, label says {sorted(want) or 'open'}"


@pytest.mark.parametrize("case", CASES)
def test_hide(events, case):
    """Listings that aren't for students (sponsor/vendor registration) are hidden."""
    want = label(case, "hide") == "yes"
    got = bool(NOT_FOR_STUDENTS.search(EVENTS[case]["title"]))
    assert got == want, f"{case} {EVENTS[case]['title']!r}: app hides={got}, label says {want}"


# ── relevance (needs the labeler's profile) ───────────────────

def _scores(events, monkeypatch) -> dict[str, int]:
    if not PROFILE_FILE.exists():
        pytest.skip("relevance needs tests/heldout/profile.local.json (the labeler's interests; not in git)")
    profile = {"interests": [], "about": "", "professionalMix": 50, "sloanProgram": None, "resumeProfile": None,
               **{k: v for k, v in json.loads(PROFILE_FILE.read_text()).items() if not k.startswith("_")}}
    monkeypatch.setattr(time, "time", lambda: FROZEN_AT)
    return {case: heuristic(events[case], profile)[0] for case in CASES}


_REL = {c: LABELS.get(c, {}).get("relevance", "").lower() for c in CASES}
HIGH_LOW = [(h, lo) for h in CASES for lo in CASES if _REL[h] == "high" and _REL[lo] == "low"]


@pytest.mark.parametrize("hi,lo", HIGH_LOW, ids=[f"{h}>{lo}" for h, lo in HIGH_LOW])
def test_relevance_high_beats_low(events, monkeypatch, hi, lo):
    """An event labeled high scores above one labeled low (baseline score, before the AI rates anything)."""
    s = _scores(events, monkeypatch)
    assert s[hi] > s[lo], f"{hi} {EVENTS[hi]['title']!r} (high) scored {s[hi]}, not above {lo} {EVENTS[lo]['title']!r} (low) at {s[lo]}"


def test_relevance_pairwise_order(events, monkeypatch):
    """Across every pair with different labels (high > medium > low), at least 70% are ordered the right way."""
    rel = _REL
    pairs = [(a, b) for a, b in combinations(CASES, 2) if rel[a] in RANK and rel[b] in RANK and rel[a] != rel[b]]
    if not pairs:
        pytest.skip("relevance not labeled yet")
    s = _scores(events, monkeypatch)
    right = sum((s[a] > s[b]) == (RANK[rel[a]] > RANK[rel[b]]) for a, b in pairs)
    assert right / len(pairs) >= 0.7, f"only {right}/{len(pairs)} pairs ordered right; scores {s}"
