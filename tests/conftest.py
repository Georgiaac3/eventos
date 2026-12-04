"""Shared pytest setup: make `backend` importable, and print a per-check score at the end of a run."""
from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def pytest_terminal_summary(terminalreporter, exitstatus, config):
    """'Held-out score' table: passed / judged for each check (skipped = not labeled yet)."""
    passed, judged = Counter(), Counter()
    for outcome in ("passed", "failed"):
        for rep in terminalreporter.stats.get(outcome, []):
            if "heldout" not in rep.nodeid or rep.when != "call":
                continue
            check = rep.nodeid.split("::")[-1].split("[")[0]
            judged[check] += 1
            passed[check] += outcome == "passed"
    if not judged:
        return
    terminalreporter.section("Held-out score")
    for check in sorted(judged):
        terminalreporter.write_line(f"{check:<32} {passed[check]:>3} / {judged[check]}")
