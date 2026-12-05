"""Claude helper for the Prospects page.

Two jobs:
  * find_prospects: search the web for local businesses with no website (Claude's
    web search tool), then pull the results into a clean list.
  * draft_outreach: write a call script, walk-in pitch, email or DM for one prospect.

Turned on by ANTHROPIC_API_KEY in backend/.env. Every failure becomes an AIError whose
message is safe to show to the person using the portal.
"""
from __future__ import annotations

import json
import logging

import anthropic

from ..config import get_settings

log = logging.getLogger(__name__)

# If Claude's safety checks decline a request, the API re-runs it on Anthropic's
# recommended fallback model instead of failing.
BETAS = ["server-side-fallback-2026-07-01"]
SERVICES = ("websites, Google Business Profile setup, social media accounts and content, "
            "and paid ad campaigns (Google, Facebook and Instagram)")


class AIError(Exception):
    """A problem with the AI helper, worded for the end user."""


def enabled() -> bool:
    return bool(get_settings().anthropic_api_key)


def _client() -> anthropic.Anthropic:
    if not enabled():
        raise AIError("The AI helper is off. Add ANTHROPIC_API_KEY to backend/.env and restart the server.")
    return anthropic.Anthropic(api_key=get_settings().anthropic_api_key, timeout=240.0, max_retries=2)


def _call(**kw):
    try:
        resp = _client().beta.messages.create(model=get_settings().ai_model, betas=BETAS, fallbacks="default", **kw)
    except anthropic.AuthenticationError:
        raise AIError("The Claude API key was rejected. Check ANTHROPIC_API_KEY in backend/.env.")
    except anthropic.PermissionDeniedError:
        raise AIError("This Claude API key isn't allowed to use that model or feature.")
    except anthropic.RateLimitError:
        raise AIError("Claude is busy right now. Try again in a minute.")
    except anthropic.BadRequestError as e:
        log.warning("Claude rejected a request: %s", e.message)
        if "credit" in (e.message or "").lower():
            raise AIError("The Claude account is out of credit. Add credit at platform.claude.com.")
        raise AIError("Claude couldn't process that request.")
    except anthropic.APIStatusError as e:
        log.warning("Claude API error %s: %s", e.status_code, e.message)
        raise AIError("Claude had a problem. Try again shortly.")
    except anthropic.APIConnectionError:
        raise AIError("Couldn't reach Claude. Check the internet connection.")
    if resp.stop_reason == "refusal":
        raise AIError("Claude declined this request.")
    return resp


def _text(resp) -> str:
    return "".join(b.text for b in resp.content if b.type == "text").strip()


def _json(system: str, user: str, schema: dict, effort: str = "low", max_tokens: int = 8000) -> dict:
    resp = _call(max_tokens=max_tokens, system=system, messages=[{"role": "user", "content": user}],
                 output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}})
    if resp.stop_reason == "max_tokens":
        raise AIError("Claude's answer was too long. Try asking for fewer results.")
    try:
        return json.loads(_text(resp))
    except json.JSONDecodeError:
        raise AIError("Claude's answer couldn't be read. Try again.")


# ------------------------------------------------------------------ finding prospects
FOUND_SCHEMA = {
    "type": "object",
    "properties": {
        "businesses": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "category": {"type": "string"},
                    "area": {"type": "string", "description": "City or neighbourhood, e.g. Marietta"},
                    "address": {"type": "string"},
                    "phone": {"type": "string"},
                    "website": {"type": "string", "description": "Empty if none was found"},
                    "instagram": {"type": "string", "description": "Profile URL, empty if none was found"},
                    "facebook": {"type": "string", "description": "Page URL, empty if none was found"},
                    "rating": {"type": "string", "description": "Google or Yelp star rating, e.g. 4.7, empty if unknown"},
                    "reviews": {"type": "integer", "description": "Number of reviews, 0 if unknown"},
                    "source_url": {"type": "string", "description": "The listing where it was found (Google Maps, Yelp, BBB...)"},
                    "why": {"type": "string", "description": "One sentence: why this is a good prospect"},
                },
                "required": ["name", "category", "area", "address", "phone", "website", "instagram", "facebook",
                             "rating", "reviews", "source_url", "why"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["businesses"],
    "additionalProperties": False,
}


def find_prospects(category: str, area: str, count: int, skip_names: list[str]) -> list[dict]:
    """Search the web for local businesses that look like they have no website."""
    market = get_settings().market_area
    city = market.split(",")[0].strip()
    skip = ", ".join(skip_names[:150]) or "none"
    prompt = (
        f"Find up to {count} real, currently operating {category} businesses in {area or city} ({market}) "
        "that appear to have NO website of their own. Weak or missing social media is a plus. "
        "Prefer established, independent businesses with plenty of Google reviews (they have customers and budget). "
        "Skip chains and franchises.\n\n"
        "Check listings on Google Maps, Yelp, BBB, Nextdoor and similar. For each business report: name, category, "
        "area, address, phone, any website/Instagram/Facebook you found, star rating and review count, the listing URL, "
        "and one sentence on why they are a good prospect for a marketing agency.\n\n"
        "Only include businesses you actually found in search results; never invent details. Leave anything you could "
        f"not find blank.\n\nWe already have these, so leave them out: {skip}"
    )
    tools = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 12,
              "user_location": {"type": "approximate", "city": city, "region": market.split(",")[-1].strip(),
                                "country": "US", "timezone": "America/New_York"}}]
    messages = [{"role": "user", "content": prompt}]
    resp = None
    for _ in range(4):  # a long search can pause; send it back to let it finish
        resp = _call(max_tokens=16000, tools=tools, messages=messages, output_config={"effort": "medium"})
        if resp.stop_reason != "pause_turn":
            break
        messages = messages + [{"role": "assistant", "content": resp.content}]
    findings = _text(resp) if resp else ""
    if not findings:
        raise AIError("Claude didn't find any businesses this time. Try another area or category.")

    data = _json(
        "You turn research notes about local businesses into a clean list. Copy facts exactly; leave unknown fields "
        "empty (or 0 for reviews). Do not add businesses that are not in the notes.",
        f"Research notes:\n\n{findings}",
        FOUND_SCHEMA,
    )
    out = []
    for b in data.get("businesses", [])[:count]:
        name = (b.get("name") or "").strip()
        if not name:
            continue
        try:
            rating = float(b.get("rating") or 0) or None
        except ValueError:
            rating = None
        out.append({
            "name": name[:200], "category": (b.get("category") or category)[:100], "area": (b.get("area") or area)[:100],
            "address": b.get("address", "")[:300], "phone": b.get("phone", "")[:50], "website": b.get("website", "")[:500],
            "instagram": b.get("instagram", "")[:300], "facebook": b.get("facebook", "")[:300],
            "rating": rating, "reviews": b.get("reviews") or None, "maps_url": b.get("source_url", "")[:800],
            "why": b.get("why", "")[:500],
        })
    return out


# ------------------------------------------------------------------ drafting outreach
CHANNELS = {
    "call": "a short phone call script (opening line, two or three questions, how to ask for a meeting, what to say if they're busy)",
    "visit": "a walk-in pitch for visiting the business in person (what to say at the counter, what to leave behind)",
    "email": "a short cold email with a subject line",
    "message": "a short Instagram/Facebook DM or text message (2 to 4 sentences)",
    "follow_up": "a short, friendly follow-up message after an earlier contact",
}

DRAFT_SCHEMA = {
    "type": "object",
    "properties": {
        "subject": {"type": "string", "description": "Email subject line; empty for other channels"},
        "message": {"type": "string", "description": "The script or message, ready to use"},
        "talking_points": {"type": "array", "items": {"type": "string"}, "description": "3 to 5 short points specific to this business"},
        "next_step": {"type": "string", "description": "One sentence: what to do after this contact"},
    },
    "required": ["subject", "message", "talking_points", "next_step"],
    "additionalProperties": False,
}


def draft_outreach(agency: str, sender: str, prospect: dict, history: list[str], channel: str) -> dict:
    system = (
        f"You write sales outreach for {agency}, a digital marketing agency in {get_settings().market_area}. "
        f"We help local businesses with {SERVICES}. "
        "Our best opener is a free, no-pressure offer: a quick audit of how the business shows up on Google, or a free "
        "one-page website mockup with their name on it.\n\n"
        "Write like a friendly local person, not a salesperson: plain American English, short sentences, no hype, no "
        "jargon, no emojis. Personalise using the facts about the business (for example: no website, strong reviews, "
        "no Instagram). Never invent facts, results or prices. "
        f"Sign off as {sender} from {agency}. Emails end with one line saying they can reply 'no thanks' and we won't "
        "email again."
    )
    user = (f"Write {CHANNELS[channel]}.\n\nThe business:\n{json.dumps(prospect, indent=1)}\n\n"
            + ("What has happened so far (newest first):\n" + "\n".join(f"- {h}" for h in history) if history else "We haven't contacted them yet."))
    out = _json(system, user, DRAFT_SCHEMA, effort="low", max_tokens=6000)
    if channel != "email":
        out["subject"] = ""
    return out
