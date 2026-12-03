from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Protocol

UA = "Mozilla/5.0 (compatible; Eventos/0.1; personal event assistant)"


def _money(amount: float) -> str:
    return f"${amount:.0f}" if float(amount).is_integer() else f"${amount:.2f}"


def price_label(lo: float | None, hi: float | None = None) -> str | None:
    """The price shown on an event, from its cheapest and dearest ticket in dollars:
    'Free', '$45', '$19.99' or '$0–$50'. None when unknown."""
    if lo is None:
        return None
    if hi is None or hi <= lo:
        return "Free" if lo == 0 else _money(lo)
    return f"{_money(lo)}–{_money(hi)}"


_DOLLARS = re.compile(r"\$\s?(\d[\d,]*(?:\.\d{1,2})?)")
# An amount counts as the price only with a cost word beside it ("$10 cover", "tickets are $5")…
_COST = re.compile(r"\b(cover|tickets?|entry|entrance|admission|fees?|costs?|door|advance|presale|online|box office|"
                   r"per person|venmo|cash|contribution|rsvps?|to attend|price)\b", re.I)
# …and not when it's a discount, a menu price, a prize or a value ("$5 off", "$3 drinks", "up to $24 in value").
_NOT_AFTER = re.compile(r"\s*(off|discount|in value|value|worth|drinks?|beers?|cocktails?|shots?|wine|apps?|prizes?|from each)\b", re.I)
_NOT_BEFORE = re.compile(r"\b(up to|save|win|donate|raise[sd]?|goal|worth)\s*$", re.I)


def price_from_text(text: str | None) -> str | None:
    """A price written in an event's description ('It's $40', '$10 at the door'), for platforms
    without a ticket price field. Amounts over $500 are left out: those are prizes or fundraising goals."""
    text = text or ""
    amounts = []
    for m in _DOLLARS.finditer(text):
        before, after = text[max(0, m.start() - 35):m.start()], text[m.end():m.end() + 35]
        if _NOT_AFTER.match(after) or _NOT_BEFORE.search(before):
            continue
        if _COST.search(before + " " + after) or re.match(r"\s*per\b", after):
            amount = float(m.group(1).replace(",", ""))
            if 0 < amount <= 500:
                amounts.append(amount)
    return price_label(min(amounts), max(amounts)) if amounts else None


@dataclass
class RegisterResult:
    status: str  # "registered" | "needs_action"
    simulated: bool
    note: str
    action_url: str | None = None


class Connector(Protocol):
    id: str
    name: str

    def can_auto_register(self, ev: dict[str, Any]) -> bool: ...
    def fetch_events(self, state: dict[str, Any]) -> list[dict[str, Any]]: ...
    def register(self, ev: dict[str, Any], profile: dict[str, Any]) -> RegisterResult: ...


def needs_action(ev: dict[str, Any], why: str) -> RegisterResult:
    return RegisterResult("needs_action", False, why, ev.get("url"))


def simulated(ev: dict[str, Any]) -> RegisterResult:
    return RegisterResult(
        "registered", True,
        "Dry-run: recorded without contacting the platform (set SIGNUP_MODE=live to register for real).",
        ev.get("url"),
    )
