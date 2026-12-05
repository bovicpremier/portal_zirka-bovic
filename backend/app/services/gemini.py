"""Gemini (Google) for the Prospects helper: the same two jobs as Claude, through Google's Interactions API.

Finding businesses uses Gemini's Google Maps and Google Search grounding, which suits small local
businesses (they live on Google Maps). Turned on by GEMINI_API_KEY in backend/.env.
Every failure becomes ai.AIError, worded for the person using the portal.
"""
from __future__ import annotations

import json
import logging

from ..config import get_settings
from . import integrations

log = logging.getLogger(__name__)


def enabled() -> bool:
    return bool(integrations.get("gemini_api_key"))


def _error(msg: str) -> Exception:
    from .ai import AIError  # late import: ai imports this module
    return AIError(msg)


def _create(**kw):
    """One Interactions API call, with SDK and HTTP errors turned into friendly messages."""
    if not enabled():
        raise _error("Gemini is off. Add GEMINI_API_KEY to backend/.env and restart the server.")
    from google import genai
    import httpx

    client = genai.Client(api_key=integrations.get("gemini_api_key"))
    try:
        it = client.interactions.create(model=get_settings().gemini_model, timeout=240, **kw)
    except httpx.HTTPError:
        raise _error("Couldn't reach Gemini. Check the internet connection.")
    except Exception as e:  # SDK HTTP errors carry status_code
        code = getattr(e, "status_code", None)
        log.warning("Gemini error %s: %s", code, str(e)[:300])
        if code in (401, 403) or "API_KEY_INVALID" in str(e) or "API key not valid" in str(e):
            raise _error("The Gemini API key was rejected. Check GEMINI_API_KEY in backend/.env.")
        if code == 429:
            raise _error("Gemini's limit for now is used up (free tier or quota). Try again later.")
        if code == 400:
            raise _error("Gemini couldn't process that request.")
        if code is None:
            raise
        raise _error("Gemini had a problem. Try again shortly.")
    if it.status not in ("completed",):
        log.warning("Gemini interaction ended as %s: %s", it.status, it.errors)
        raise _error("Gemini didn't finish its answer. Try again." if it.status != "budget_exceeded"
                     else "The Gemini account's budget is used up.")
    return it


def _citations(it) -> list[dict]:
    """Google Maps places and web pages Gemini's answer was based on."""
    out, seen = [], set()
    for step in it.steps or []:
        for block in getattr(step, "content", None) or []:
            for a in getattr(block, "annotations", None) or []:
                kind = getattr(a, "type", "")
                url = getattr(a, "url", None)
                if kind in ("place_citation", "url_citation") and url and url not in seen:
                    seen.add(url)
                    out.append({"source": "Google Maps" if kind == "place_citation" else "Web",
                                "name": getattr(a, "name", None) or getattr(a, "title", None) or url, "url": url})
    return out


def _plain_schema(schema):
    """Gemini's JSON schema support is a subset: drop keys it may not accept."""
    if isinstance(schema, dict):
        return {k: _plain_schema(v) for k, v in schema.items() if k != "additionalProperties"}
    if isinstance(schema, list):
        return [_plain_schema(x) for x in schema]
    return schema


def _json(system: str, user: str, schema: dict) -> dict:
    it = _create(input=user, system_instruction=system,
                 response_format={"type": "text", "mime_type": "application/json", "schema": _plain_schema(schema)})
    try:
        return json.loads(it.output_text or "")
    except json.JSONDecodeError:
        raise _error("Gemini's answer couldn't be read. Try again.")


def research(prompt: str, use_maps: bool) -> tuple[str, list[dict]]:
    """Grounded search: Google Maps (for local businesses) plus Google Search. Returns notes and sources."""
    tools = [{"type": "google_search"}]
    if use_maps:
        tools.insert(0, {"type": "google_maps"})
    it = _create(input=prompt, tools=tools)
    return (it.output_text or "").strip(), _citations(it)
