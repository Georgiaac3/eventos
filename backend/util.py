from __future__ import annotations

import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Callable, Iterable, TypeVar
from zoneinfo import ZoneInfo

T = TypeVar("T")
R = TypeVar("R")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def ts(s: str) -> float:
    return parse_iso(s).timestamp()


def uid() -> str:
    return secrets.token_hex(4)


def fmt_local(iso: str, tz: str) -> str:
    """'Thu Dec 3, 6:00 PM'. Built by hand: strftime's %-d / %-I (no leading zero) don't exist on Windows."""
    d = parse_iso(iso).astimezone(ZoneInfo(tz))
    return f"{d:%a %b} {d.day}, {d.hour % 12 or 12}:{d:%M %p}"


def words(s: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", s.lower())


def strip_html(s: str) -> str:
    s = re.sub(r"<[^>]+>", " ", s)
    s = s.replace("&nbsp;", " ").replace("&amp;", "&")
    return re.sub(r"\s+", " ", s).strip()


def pmap(fn: Callable[[T], R], items: Iterable[T], workers: int = 8) -> list[R]:
    """map() over network calls, run in parallel; results keep the input order. Exceptions propagate."""
    items = list(items)
    if len(items) <= 1:
        return [fn(x) for x in items]
    with ThreadPoolExecutor(max_workers=min(workers, len(items))) as pool:
        return list(pool.map(fn, items))
