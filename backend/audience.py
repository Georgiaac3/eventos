"""Which Sloan programs an event is limited to (e.g. an EMBA-only reception), and whether the user may attend.

Sloan Groups events rarely say "MBA only"; the program shows up in the data instead. Signals, strongest first
(the first that applies decides):
  1. audience tags from Sloan Groups ("MBA", "LGO", …). The first tag after "sloan" is the HOST club's code
     (e.g. "MBAN" for the Business Analytics program office), not an audience, so it's skipped: program offices also
     host events open to everyone (the MBAn-hosted Tech Summit networking night is for all MIT grad students).
  2. a title that starts with a program ("MBAn Potluck", "EMBA '27 Coffee Chat")
  3. Claude's reading of the event (stored as `audience` by the categorizer), which weighs the host together with the
     wording ("your fellow MFins" = limited; "the MIT graduate student body" = open)
Nothing found = open to everyone. Only Sloan Groups events are checked: elsewhere "MBA" usually means another school's.
"""
from __future__ import annotations

import re
from typing import Any

# Keep in sync with SloanProgram in app.py and SLOAN_PROGRAMS in lib/api.ts.
PROGRAMS = ["MBA", "Executive MBA", "MFin", "MBAn", "LGO", "MSMS"]
AUDIENCE_VERSION = 1  # bump to have Claude re-read stored Sloan events for audience

# Sloan Groups audience tags (compared upper-case) that name a program.
TAG_CODES = {"MBA": "MBA", "EMBA": "Executive MBA", "MFIN": "MFin", "MBAN": "MBAn", "LGO": "LGO", "MSMS": "MSMS"}
TITLE = re.compile(r"^[^A-Za-z0-9]*(EMBA|MBAN|MBA|MFIN|LGO|MSMS)(?:\s*['’]?\d{2})?\b", re.I)
TITLE_CODES = {"EMBA": "Executive MBA", "MBAN": "MBAn", "MBA": "MBA", "MFIN": "MFin", "LGO": "LGO", "MSMS": "MSMS"}


def _ordered(programs: set[str]) -> list[str]:
    return [p for p in PROGRAMS if p in programs]


def restricted_to(ev: dict[str, Any]) -> list[str]:
    """Programs the event is limited to; [] = open to everyone (or not a Sloan Groups event)."""
    if ev.get("platform") != "sloan":
        return []
    # tags = ["sloan", <host club code>, <labels…>]: only the labels can be an audience.
    tags = {TAG_CODES[t.strip().upper()] for t in (ev.get("tags") or [])[2:] if t.strip().upper() in TAG_CODES}
    if tags:
        return _ordered(tags)
    m = TITLE.match(ev.get("title") or "")
    if m:
        return [TITLE_CODES[m.group(1).upper()]]
    return _ordered({p for p in ev.get("audience") or [] if p in PROGRAMS})


def eligible(programs: list[str], mine: str) -> bool:
    """Can a student in `mine` attend? LGO students are MBA students too; Executive MBA is a separate program."""
    if not programs or not mine:
        return True
    return mine in programs or (mine == "LGO" and "MBA" in programs)


def label(programs: list[str]) -> str:
    """'MBAn only', 'MBA & LGO only'."""
    return f"{' & '.join(programs)} only" if programs else ""
