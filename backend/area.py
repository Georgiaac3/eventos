"""The area events are limited to: Boston and its neighborhoods, Cambridge, Somerville and Brookline.

Applied to what Luma, Eventbrite and Partiful find on their city pages (sources the user adds themselves, such as
followed calendars or pasted invite links, are kept wherever they are). Online events are kept; events with no
location at all are not, since they can't be shown to be in the area.
"""
from __future__ import annotations

import re

BOSTON = {
    "boston", "allston", "back bay", "bay village", "beacon hill", "brighton", "charlestown", "chinatown", "dorchester",
    "downtown", "east boston", "fenway", "kenmore", "hyde park", "jamaica plain", "leather district", "longwood",
    "mattapan", "mission hill", "north end", "readville", "roslindale", "roxbury", "seaport", "south boston",
    "south end", "west end", "west roxbury",
}
CAMBRIDGE = {"cambridge", "cambridgeport", "east cambridge", "north cambridge", "kendall square", "central square",
             "harvard square", "inman square", "porter square"}
NEARBY = {"somerville", "brookline"}
TOWNS = BOSTON | CAMBRIDGE | NEARBY

# Any other US state named in an address means it's outside the area ("Portsmouth, NH 03801").
_STATES = ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK "
           "OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split()
_OTHER_STATE = re.compile(r",\s*(?:%s)\b(?:\s+\d{5})?\s*(?:,|$)" % "|".join(_STATES))
_OTHER_STATE_NAME = re.compile(r"\b(new hampshire|rhode island|connecticut|new york|vermont|maine)\b", re.I)
_MA = re.compile(r"([^,]+),\s*(?:MA|Mass\.?|Massachusetts)\b", re.I)


def _is_town(name: str) -> bool:
    n = re.sub(r"\s+", " ", name.strip().lower())
    # "Dorchester Center", "Brookline Village": a known name followed by more words still counts.
    return n in TOWNS or any(n.startswith(t + " ") for t in TOWNS)


def in_area(location: str | None) -> bool:
    """True when the location is online or in one of the allowed towns."""
    loc = (location or "").strip()
    if not loc:
        return False
    if loc.lower() == "online":
        return True
    if _OTHER_STATE.search(loc) or _OTHER_STATE_NAME.search(loc):
        return False
    towns = [m.group(1) for m in _MA.finditer(loc)]  # "114 Western Ave, Boston, MA" → "Boston"
    if towns:
        return _is_town(towns[-1])
    # No state given (Eventbrite: "Venue, Boston"): the town is the last part.
    return _is_town(re.sub(r"\s*\d{5}(-\d{4})?$", "", loc.split(",")[-1]))
