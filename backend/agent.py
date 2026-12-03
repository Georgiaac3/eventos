"""The Eventos agent: Claude decides what to do with the synced events.

Scheduled scans are one request (run_scan): the steps are always the same (look at the events, rate them, act on hot
ones), so Claude gets everything up front and answers with JSON that the app carries out through the same tools and
limits. Digests and "Ask" use the tool loop (run_agent), since what they need to look up isn't known in advance.

A manual tool loop (rather than the SDK's beta tool runner) keeps the request shape plain,
so it works through Anthropic-compatible gateways such as Parley (ANTHROPIC_BASE_URL).
The prompt lives in prompt.py; the tools and their hard limits live in tools.py.
"""
from __future__ import annotations

import json
from typing import Any

import anthropic

from . import config
from .prompt import system_prompt, user_message
from .tools import ToolRunner, tools_for
from .util import now_iso, uid

MAX_TURNS = 20


def client() -> anthropic.Anthropic:
    return anthropic.Anthropic(
        api_key=config.ANTHROPIC_API_KEY,
        base_url=config.ANTHROPIC_BASE_URL or None,
        timeout=120,
    )


def _array(props: dict[str, Any]) -> dict[str, Any]:
    return {"type": "array", "items": {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}}


_STR = {"type": "string"}
SCAN_SCHEMA = {
    "type": "object",
    "properties": {
        "ratings": _array({"event_id": _STR, "score": {"type": "integer"}, "reason": _STR}),
        "sign_ups": _array({"event_id": _STR, "why": _STR}),
        "alerts": _array({"title": _STR, "message": _STR, "event_ids": {"type": "array", "items": _STR}}),
        "remember": {"type": "array", "items": _STR},
        "summary": _STR,
    },
    "required": ["ratings", "sign_ups", "alerts", "remember", "summary"],
    "additionalProperties": False,
}


def _errors(record: dict[str, Any], fn) -> None:
    """Runs fn(), turning API failures into record["error"] (the caller then falls back to the rules)."""
    try:
        fn()
    except anthropic.AuthenticationError:
        record["error"] = "API key rejected. Check ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL."
    except anthropic.RateLimitError:
        record["error"] = "Rate-limited by the Claude API; try again shortly."
    except anthropic.APIStatusError as e:
        record["error"] = f"Claude API error {e.status_code}: {e.message}"
    except anthropic.APIConnectionError:
        record["error"] = f"Couldn't reach the Claude API at {config.ANTHROPIC_BASE_URL or 'api.anthropic.com'}."


def run_scan(state: dict[str, Any]) -> dict[str, Any] | None:
    """A scheduled scan in one request. Returns the run record, or None when there was nothing to review (no new or
    unrated events, no well-matched hot event left unhandled), in which case no model call is made."""
    run = ToolRunner(state, "scan")
    if not run.needs_review():
        return None
    listing = (f"Hot events:\n{run.t_list_events('hot', 30, about=True)}\n\n"
               f"New events:\n{run.t_list_events('unseen', 60, about=True)}")
    record = {"id": uid(), "at": now_iso(), "trigger": "scan", "request": None, "steps": run.steps, "summary": "", "error": None}

    def go() -> None:
        resp = client().messages.create(
            model=config.AGENT_FAST_MODEL,
            max_tokens=16000,
            system=system_prompt(state, one_call=True),
            messages=[{"role": "user", "content": f"{user_message(state, 'scan')}\n\n{listing}"}],
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCAN_SCHEMA}},
        )
        if resp.stop_reason == "refusal":
            record["error"] = "The model declined this request."
            return
        if resp.stop_reason != "end_turn":
            record["error"] = f"The scan answer was cut off ({resp.stop_reason})."
            return
        try:
            out = json.loads(next(b.text for b in resp.content if b.type == "text"))
        except (StopIteration, json.JSONDecodeError):
            record["error"] = "The scan answer wasn't valid JSON."
            return
        # Carried out through the same tools as the loop, so the same limits and refusals apply.
        if out["ratings"]:
            run.call("rate_events", {"ratings": out["ratings"]})
        for x in out["sign_ups"]:
            run.call("sign_up", x)
        for x in out["alerts"]:
            run.call("notify", x)
        for note in out["remember"]:
            run.call("remember", {"note": note})
        record["summary"] = out["summary"].strip()

    _errors(record, go)
    state["agentRuns"].insert(0, record)
    return record


def run_agent(state: dict[str, Any], trigger: str, request: str | None = None) -> dict[str, Any]:
    """trigger: 'scan' | 'digest' | 'ask'. Mutates state; returns the run record."""
    run = ToolRunner(state, trigger)
    # The event list goes in the first message, so the model doesn't spend a round trip calling list_events.
    if trigger == "ask":
        listing = f"Upcoming events (list_events scope=all):\n{run.t_list_events('all', 80)}"
    else:
        listing = (f"Hot events (list_events scope=hot):\n{run.t_list_events('hot', 30)}\n\n"
                   f"New events (list_events scope=unseen):\n{run.t_list_events('unseen', 60)}")
    messages: list[Any] = [{"role": "user", "content": [
        {"type": "text", "text": f"{user_message(state, trigger, request)}\n\n{listing}", "cache_control": {"type": "ephemeral"}}]}]
    tools = tools_for(trigger)
    # Scheduled scans and digests use the faster model at low effort; a person waiting on "Ask" gets the main model.
    model, effort = (config.ANTHROPIC_MODEL, "medium") if trigger == "ask" else (config.AGENT_FAST_MODEL, "low")
    # Tools + system prompt are the same on every turn: cache them.
    system = [{"type": "text", "text": system_prompt(state), "cache_control": {"type": "ephemeral"}}]
    extra: dict[str, Any] = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"} if config.ANTHROPIC_FALLBACKS else {}

    record = {"id": uid(), "at": now_iso(), "trigger": trigger, "request": request, "steps": run.steps, "summary": "", "error": None}
    def loop() -> None:
        c = client()
        for _ in range(MAX_TURNS):
            resp = c.beta.messages.create(
                model=model,
                max_tokens=16000,
                system=system,
                tools=tools,
                messages=messages,
                output_config={"effort": effort},
                **extra,
            )
            messages.append({"role": "assistant", "content": resp.content})
            if resp.stop_reason == "pause_turn":
                continue
            if resp.stop_reason == "refusal":
                record["error"] = "The model declined this request."
                return
            uses = [b for b in resp.content if b.type == "tool_use"]
            if resp.stop_reason != "tool_use" or not uses:
                record["summary"] = "\n".join(b.text for b in resp.content if b.type == "text").strip()
                return
            results = [{"type": "tool_result", "tool_use_id": u.id, "content": run.call(u.name, dict(u.input))} for u in uses]
            # Cache the conversation so far, so the next turn only processes what's new. Only the latest turn keeps a
            # marker (the API allows 4: tools+system, the first message, this one).
            for m in messages[1:]:
                if m["role"] == "user":
                    for b in m["content"]:
                        b.pop("cache_control", None)
            results[-1]["cache_control"] = {"type": "ephemeral"}
            messages.append({"role": "user", "content": results})
        else:
            record["summary"] = "Stopped after the maximum number of steps."

    _errors(record, loop)
    state["agentRuns"].insert(0, record)
    return record
