"""Choosing between Claude and Gemini for the Prospects helper, and falling back when one fails."""
import json
from types import SimpleNamespace as NS

import pytest

from app.config import get_settings
from app.services import ai, gemini

BIZ = {"name": "Peach State Roofing", "category": "Roofing", "area": "Marietta, GA", "address": "1 Main St", "phone": "404-555-0101",
       "website": "", "instagram": "", "facebook": "", "rating": "4.8", "reviews": 120, "source_url": "", "why": "Busy, no website"}


@pytest.fixture
def keys(monkeypatch):
    st = get_settings()

    def set_keys(claude: bool, gem: bool, find="gemini", write="claude"):
        monkeypatch.setattr(st, "anthropic_api_key", "sk-test" if claude else "")
        monkeypatch.setattr(st, "gemini_api_key", "g-test" if gem else "")
        monkeypatch.setattr(st, "ai_find_provider", find)
        monkeypatch.setattr(st, "ai_write_provider", write)
    return set_keys


def _interaction(text, citations=()):
    block = NS(type="text", text=text, annotations=[NS(type="place_citation", name=n, url=u) for n, u in citations])
    return NS(status="completed", errors=None, output_text=text, steps=[NS(type="model_output", content=[block])])


def test_who_does_what(keys):
    keys(claude=False, gem=False)
    assert ai.enabled() is False and ai.names() == {"find": None, "write": None}
    with pytest.raises(ai.AIError, match="GEMINI_API_KEY"):
        ai.find_prospects("Roofing", "", 5, [])
    keys(claude=True, gem=True)
    assert ai.names() == {"find": "Gemini", "write": "Claude"}
    keys(claude=False, gem=True)  # only one key: it does both jobs
    assert ai.names() == {"find": "Gemini", "write": "Gemini"}
    keys(claude=True, gem=False)
    assert ai.names() == {"find": "Claude", "write": "Claude"}


def test_gemini_finds_with_google_maps_and_links_back(keys, monkeypatch):
    keys(claude=True, gem=True)
    calls = []

    def fake_create(**kw):
        calls.append(kw)
        if "tools" in kw:  # research step
            return _interaction("Peach State Roofing, Marietta GA, 4.8 stars, no website", [("Peach State Roofing", "https://maps.google.com/?cid=1")])
        return _interaction(json.dumps({"businesses": [BIZ]}))  # structured step
    monkeypatch.setattr(gemini, "_create", fake_create)

    out = ai.find_prospects("Roofing", "Marietta, GA", 5, [], "website")
    assert out[0]["name"] == "Peach State Roofing" and out[0]["found_by"] == "Gemini"
    assert out[0]["maps_url"] == "https://maps.google.com/?cid=1" and out[0]["listing"] == "Google Maps"
    assert [t["type"] for t in calls[0]["tools"]] == ["google_maps", "google_search"]
    assert "additionalProperties" not in json.dumps(calls[1]["response_format"]["schema"])
    # job ads aren't on Google Maps: hiring searches use Google Search only
    calls.clear()
    ai.find_prospects("Any small business", "", 5, [], "hiring")
    assert [t["type"] for t in calls[0]["tools"]] == ["google_search"]


def test_falls_back_to_the_other_ai(keys, monkeypatch):
    keys(claude=True, gem=True)

    def gemini_down(**kw):
        raise ai.AIError("Gemini's limit for now is used up (free tier or quota). Try again later.")
    monkeypatch.setattr(gemini, "_create", gemini_down)
    monkeypatch.setattr(ai, "_claude_research", lambda prompt: "Peach State Roofing in Marietta")
    monkeypatch.setattr(ai, "_json", lambda system, user, schema, **kw: (
        {"businesses": [BIZ]} if "businesses" in schema["properties"] else
        {"subject": "Hi", "message": "Hello from us", "talking_points": [], "next_step": "Call Friday"}))
    out = ai.find_prospects("Roofing", "Marietta, GA", 5, [])
    assert out[0]["found_by"] == "Claude"

    # writing: Claude first; if Claude fails, Gemini writes it
    assert ai.draft_outreach("ZIRKA", "Amara", {"name": "Peach State Roofing"}, [], "email")["message"] == "Hello from us"

    def claude_down(*a, **kw):
        raise ai.AIError("The Claude account is out of credit.")
    monkeypatch.setattr(ai, "_json", claude_down)
    monkeypatch.setattr(gemini, "_create", lambda **kw: _interaction(json.dumps(
        {"subject": "", "message": "Hi from Gemini", "talking_points": ["4.8 stars"], "next_step": "Visit"})))
    assert ai.draft_outreach("ZIRKA", "Amara", {"name": "Peach State Roofing"}, [], "call")["message"] == "Hi from Gemini"

    # both down: the last error is shown
    monkeypatch.setattr(gemini, "_create", gemini_down)
    with pytest.raises(ai.AIError, match="Gemini's limit"):
        ai.draft_outreach("ZIRKA", "Amara", {"name": "Peach State Roofing"}, [], "call")
