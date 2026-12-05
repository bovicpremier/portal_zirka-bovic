"""AI helper for the Prospects page, using Claude and/or Gemini.

Two jobs:
  * find_prospects: search the web for businesses that need marketing help, then pull the
    results into a clean list. Gemini by default (Google Maps + Google Search grounding).
  * draft_outreach: write a call script, walk-in pitch, email or DM for one prospect.
    Claude by default.

Turned on by ANTHROPIC_API_KEY and/or GEMINI_API_KEY in backend/.env. AI_FIND_PROVIDER and
AI_WRITE_PROVIDER pick who does each job; if that one is missing or fails, the other is used.
Every failure becomes an AIError whose message is safe to show to the person using the portal.
"""
from __future__ import annotations

import json
import logging

import anthropic

from ..config import get_settings
from . import gemini, integrations

log = logging.getLogger(__name__)

# If Claude's safety checks decline a request, the API re-runs it on Anthropic's
# recommended fallback model instead of failing.
BETAS = ["server-side-fallback-2026-07-01"]
SERVICES = ("websites, Google Business Profile setup, social media accounts, content and day-to-day management, "
            "and paid ad campaigns (Google, Facebook and Instagram)")


class AIError(Exception):
    """A problem with the AI helper, worded for the end user."""


NAMES = {"claude": "Claude", "gemini": "Gemini"}


def claude_enabled() -> bool:
    return bool(integrations.get("anthropic_api_key"))


def enabled() -> bool:
    return claude_enabled() or gemini.enabled()


def providers(job: str) -> list[str]:
    """Who does this job ("find" or "write"), in order: the chosen one first, the other as fallback."""
    st = get_settings()
    first = (st.ai_find_provider if job == "find" else st.ai_write_provider).lower()
    order = [first, "gemini" if first == "claude" else "claude"]
    on = {"claude": claude_enabled(), "gemini": gemini.enabled()}
    return [p for p in order if on.get(p)]


def names() -> dict:
    """Display names of the AI doing each job right now, e.g. {"find": "Gemini", "write": "Claude"}."""
    return {job: (NAMES[providers(job)[0]] if providers(job) else None) for job in ("find", "write")}


def _fallback(job: str, run):
    """Try each provider for a job in turn; raise the last error if they all fail."""
    order = providers(job)
    if not order:
        raise AIError("The AI helper is off. Add ANTHROPIC_API_KEY or GEMINI_API_KEY to backend/.env and restart the server.")
    last = None
    for prov in order:
        try:
            return run(prov)
        except AIError as e:
            last = e
            if prov != order[-1]:
                log.warning("%s failed for %s (%s); trying %s", NAMES[prov], job, e, NAMES[order[-1]])
    raise last


def ping(prov: str) -> None:
    """A tiny request to check a key works (used by Admin → System)."""
    if prov == "gemini":
        if not gemini.enabled():
            raise AIError("No Gemini key saved yet.")
        gemini._create(input="Reply with the word OK.")
    else:
        if not claude_enabled():
            raise AIError("No Claude key saved yet.")
        _call(max_tokens=16, messages=[{"role": "user", "content": "Reply with the word OK."}])


def _client() -> anthropic.Anthropic:
    if not claude_enabled():
        raise AIError("The AI helper is off. Add ANTHROPIC_API_KEY to backend/.env and restart the server.")
    return anthropic.Anthropic(api_key=integrations.get("anthropic_api_key"), timeout=240.0, max_retries=2)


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
                    "area": {"type": "string", "description": "City and state, e.g. Dallas, TX"},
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


NEEDS = {
    "website": ("have NO website of their own. Weak or missing social media is a plus",
                "Check listings on Google Maps, Yelp, BBB, Nextdoor and similar"),
    "social": ("have no Instagram, Facebook or TikTok account, or accounts that look abandoned (no posts in months). "
               "Having no website too is a plus",
               "Check listings on Google Maps, Yelp and BBB, then look for their social media accounts"),
    "hiring": ("are hiring right now for a social media manager, social media marketer, digital marketer or account "
               "manager (job posts from the last 30 days). Small and mid-sized businesses only: they could hand this "
               "work to an agency instead of a full-time hire",
               "Check job posts on Indeed, LinkedIn Jobs, ZipRecruiter, Glassdoor and Craigslist; use the job post as the listing URL"),
}

# For "anywhere in the US", searches rotate through these metro areas.
US_METROS = [
    "Atlanta, GA", "Houston, TX", "Dallas, TX", "Charlotte, NC", "Phoenix, AZ", "Chicago, IL", "Miami, FL", "Nashville, TN",
    "Los Angeles, CA", "San Antonio, TX", "Orlando, FL", "Tampa, FL", "Denver, CO", "Las Vegas, NV", "Austin, TX",
    "Columbus, OH", "Indianapolis, IN", "Jacksonville, FL", "Raleigh, NC", "Memphis, TN", "New York, NY", "Philadelphia, PA",
    "Detroit, MI", "St. Louis, MO", "Kansas City, MO", "Baltimore, MD", "Birmingham, AL", "New Orleans, LA", "Oklahoma City, OK",
    "Louisville, KY", "Richmond, VA", "Columbia, SC", "Seattle, WA", "Portland, OR", "Sacramento, CA", "San Diego, CA",
    "Salt Lake City, UT", "Minneapolis, MN", "Milwaukee, WI", "Pittsburgh, PA", "Cleveland, OH", "Cincinnati, OH",
    "Boston, MA", "Newark, NJ", "Washington, DC", "Albuquerque, NM", "Tucson, AZ", "El Paso, TX", "Fort Worth, TX", "Savannah, GA",
]


def find_prospects(category: str, area: str, count: int, skip_names: list[str], need: str = "website") -> list[dict]:
    """Search the web for US businesses that need marketing help: no website, no social media, or hiring for it."""
    return _fallback("find", lambda prov: _find(prov, category, area, count, skip_names, need))


def _find(prov: str, category: str, area: str, count: int, skip_names: list[str], need: str) -> list[dict]:
    region = get_settings().search_region
    where = area.strip() if area and area.strip() else f"cities across the {region} (spread them out, several different cities)"
    what, how = NEEDS.get(need, NEEDS["website"])
    skip = ", ".join(skip_names[-200:]) or "none"
    biz = category if category and category.lower() not in ("any", "any business", "any small business") else "small"
    prompt = (
        f"Find up to {count} real, currently operating {biz} businesses in {where} ({region}) that {what}. "
        "Prefer established, independent businesses with real customers (plenty of reviews, or several staff), since they "
        "have budget for marketing. Skip national chains and franchises.\n\n"
        f"{how}. For each business report: name, category, city and state, address, phone, any website/Instagram/Facebook "
        "you found, star rating and review count, the listing URL, and one sentence on why they are a good prospect for a "
        "marketing agency.\n\n"
        "Only include businesses you actually found in search results; never invent details. Leave anything you could "
        f"not find blank.\n\nWe already have these, so leave them out: {skip}"
    )
    if prov == "gemini":
        findings, sources = gemini.research(prompt, use_maps=need != "hiring")
        extract = gemini._json
    else:
        findings, sources, extract = _claude_research(prompt), [], _json
    if not findings:
        raise AIError(f"{NAMES[prov]} didn't find any businesses this time. Try another area or category.")

    data = extract(
        "You turn research notes about local businesses into a clean list. Copy facts exactly; leave unknown fields "
        "empty (or 0 for reviews). Do not add businesses that are not in the notes.",
        f"Research notes:\n\n{findings}",
        FOUND_SCHEMA,
    )
    places = {_key(c["name"]): c for c in sources if c["source"] == "Google Maps"}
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
            "why": b.get("why", "")[:500], "found_by": NAMES[prov],
        })
        place = places.get(_key(name))
        if place:  # Google Maps results must link back to their Google Maps place
            out[-1]["maps_url"], out[-1]["listing"] = place["url"][:800], "Google Maps"
    return out


def _key(name: str) -> str:
    return "".join(ch for ch in (name or "").lower() if ch.isalnum())


def _claude_research(prompt: str) -> str:
    tools = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 12,
              "user_location": {"type": "approximate", "country": "US"}}]
    messages = [{"role": "user", "content": prompt}]
    resp = None
    for _ in range(4):  # a long search can pause; send it back to let it finish
        resp = _call(max_tokens=16000, tools=tools, messages=messages, output_config={"effort": "medium"})
        if resp.stop_reason != "pause_turn":
            break
        messages = messages + [{"role": "assistant", "content": resp.content}]
    return _text(resp) if resp else ""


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
        f"You write sales outreach for {agency}, a digital marketing agency based in {get_settings().market_area} that works "
        f"with businesses anywhere in the {get_settings().search_region}. We help with {SERVICES}. "
        "Our best opener is a free, no-pressure offer: a quick audit of how the business shows up on Google, or a free "
        "one-page website mockup with their name on it.\n\n"
        "If the business is hiring a social media manager, marketer or account manager (need = hiring), the angle is: "
        "instead of recruiting, training and paying a full-time salary, they can have our whole team handle it for a "
        "monthly fee, starting this week. Mention the role they posted.\n\n"
        "Write like a friendly person, not a salesperson: plain American English, short sentences, no hype, no "
        "jargon, no emojis. Personalise using the facts about the business (for example: no website, strong reviews, "
        "no Instagram). Never invent facts, results or prices. "
        f"Sign off as {sender} from {agency}. Emails end with one line saying they can reply 'no thanks' and we won't "
        "email again."
    )
    user = (f"Write {CHANNELS[channel]}.\n\nThe business:\n{json.dumps(prospect, indent=1)}\n\n"
            + ("What has happened so far (newest first):\n" + "\n".join(f"- {h}" for h in history) if history else "We haven't contacted them yet."))
    out = _fallback("write", lambda prov: gemini._json(system, user, DRAFT_SCHEMA) if prov == "gemini"
                    else _json(system, user, DRAFT_SCHEMA, effort="low", max_tokens=6000))
    if channel != "email":
        out["subject"] = ""
    return out


# ------------------------------------------------------------------ free website mockup
MOCKUP_SYSTEM = (
    "You design a one-page website preview for a small business, as one self-contained HTML file. "
    "Rules: inline CSS in a <style> tag; no JavaScript at all; no external images (use CSS colour, gradients and simple "
    "shapes instead); you may load one or two Google Fonts with a <link> tag. Mobile-friendly. Modern, clean and warm, "
    "with colours that suit the trade. Sections: a hero with the business name and a short line about what they do and "
    "where; their main services (typical for this trade, worded generally); why choose them (use real facts given, like "
    "their star rating and number of reviews; otherwise general strengths); the area they serve; a contact section with "
    "their phone as a tel: link if given. Never invent facts: no made-up reviews, quotes, prices, awards, years in "
    "business, emails or addresses. Where something is unknown, write a short neutral line instead. "
    "At the very top, a slim banner: 'Free website preview made for {name} by {agency}. Not live yet.' "
    "Reply with only the HTML, starting with <!doctype html>."
)


def make_mockup(agency: str, prospect: dict) -> tuple[str, str]:
    """A one-page website preview for a prospect. Returns (html, who wrote it)."""
    system = MOCKUP_SYSTEM.replace("{name}", prospect.get("name", "this business")).replace("{agency}", agency)
    user = f"The business:\n{json.dumps(prospect, indent=1)}"

    def run(prov):
        if prov == "gemini":
            text = gemini._create(input=user, system_instruction=system).output_text or ""
        else:
            resp = _call(max_tokens=16000, system=system, messages=[{"role": "user", "content": user}],
                         output_config={"effort": "medium"})
            if resp.stop_reason == "max_tokens":
                raise AIError("The page came out too long. Try again.")
            text = _text(resp)
        html = clean_html(text)
        if len(html) < 400:
            raise AIError(f"{NAMES[prov]} didn't produce a usable page. Try again.")
        return html, NAMES[prov]
    return _fallback("write", run)


def clean_html(text: str) -> str:
    """Strip code fences and anything active. The page is also served with a sandbox policy that blocks scripts."""
    import re
    t = (text or "").strip()
    t = re.sub(r"^```[a-zA-Z]*\s*", "", t)
    t = re.sub(r"\s*```\s*$", "", t)
    start = t.lower().find("<!doctype")
    if start < 0:
        start = t.lower().find("<html")
    if start < 0:
        return ""
    t = t[start:]
    t = re.sub(r"<script\b[^>]*>.*?</script\s*>", "", t, flags=re.I | re.S)
    t = re.sub(r"<script\b[^>]*/?>", "", t, flags=re.I)
    t = re.sub(r"<(iframe|object|embed|form|base|meta\s+http-equiv)\b[^>]*>", "", t, flags=re.I)
    t = re.sub(r"\son[a-z]+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", t, flags=re.I)
    t = re.sub(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", r'\1="#"', t, flags=re.I)
    return t[:300_000]
