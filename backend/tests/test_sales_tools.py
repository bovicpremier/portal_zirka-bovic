"""Sales tools: admin-entered keys, the morning email queue, website previews, won → client,
packages and proposals, and the weekly sales report."""
from datetime import datetime

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.models import AppSetting, EmailOutbox, Job, Membership, Notification, OutreachDraft, Project, Prospect
from app.services import ai, integrations, sales

SALES = ["sales.ai", "sales.email", "sales.report", "sales.use"]


@pytest.fixture(autouse=True)
def setup(world, db, monkeypatch):
    for key in ("z_manager", "z_smm"):
        m = db.scalar(select(Membership).where(Membership.user_id == world["users"][key].id))
        m.features = SALES
    db.commit()
    integrations.clear_cache()
    monkeypatch.setattr(get_settings(), "outreach_postal_address", "123 Peachtree St, Atlanta, GA 30303")
    monkeypatch.setattr(ai, "enabled", lambda: True)
    monkeypatch.setattr(ai, "names", lambda: {"find": "Gemini", "write": "Claude"})
    yield
    integrations.clear_cache()


def _base(world):
    return f"/api/companies/{world['companies']['zirka'].id}/prospects"


def test_admin_saves_keys_without_ever_showing_them(client, world, auth, db):
    sup = auth("super")
    assert client.get("/api/admin/integrations", headers=auth("z_admin")).status_code == 403
    r = client.put("/api/admin/integrations", headers=sup, json={"gemini_api_key": "AIza-test-key-123456", "outreach_postal_address": "PO Box 5, Atlanta"})
    assert r.status_code == 200
    f = r.json()["fields"]
    assert f["gemini_api_key"]["set"] and f["gemini_api_key"]["source"] == "portal" and f["gemini_api_key"]["hint"] == "…3456"
    assert "AIza-test-key-123456" not in r.text and f["outreach_postal_address"]["value"] == "PO Box 5, Atlanta"
    # stored encrypted, used by the app, and the audit log names the field but not the value
    raw = db.get(AppSetting, "integrations").value
    assert raw["gemini_api_key"] != "AIza-test-key-123456"
    assert integrations.get("gemini_api_key") == "AIza-test-key-123456"
    assert client.put("/api/admin/integrations", headers=sup, json={"public_url": "portal.example.com"}).status_code == 400
    # clearing falls back to backend/.env (empty in tests)
    client.put("/api/admin/integrations", headers=sup, json={"gemini_api_key": ""})
    assert integrations.get("gemini_api_key") == ""


def test_morning_queue_write_send_and_skip(client, world, auth, db, monkeypatch):
    base, smm = _base(world), auth("z_smm")
    calls = []

    def fake_draft(agency, sender, prospect, history, channel):
        calls.append((sender, prospect["name"], channel))
        return {"subject": f"Idea for {prospect['name']}", "message": f"Hi {prospect['name']}, a quick idea for you. Sam", "talking_points": [], "next_step": ""}
    monkeypatch.setattr(ai, "draft_outreach", fake_draft)
    a = client.post(base, headers=smm, json={"name": "Midtown Bakery", "email": "hi@midtownbakery.com"}).json()
    client.post(base, headers=smm, json={"name": "No Email Tacos"})  # no address: never in the queue

    q = client.get(f"{base}/queue", headers=smm).json()
    assert [i["prospect"]["name"] for i in q["items"]] == ["Midtown Bakery"] and q["items"][0]["draft"] is None
    # write now, then the worker's morning run skips it (already drafted)
    d = client.post(f"{base}/{a['id']}/queue/write", headers=smm).json()
    assert d["subject"] == "Idea for Midtown Bakery" and d["kind"] == "first"
    monkeypatch.setattr(get_settings(), "drafts_start_hour_utc", 0)
    assert sales.run_morning_drafts(db) == 0
    b = client.post(base, headers=smm, json={"name": "Grant Park Florist", "email": "hi@gpflorist.com"}).json()
    assert sales.run_morning_drafts(db) == 1 and calls[-1] == ("Sam Social", "Grant Park Florist", "email")

    # sending removes the draft; skipping moves the follow-up and drops it from today's queue
    r = client.post(f"{base}/{a['id']}/email", headers=smm, json={"subject": d["subject"], "body": d["body"], "follow_up_days": 3})
    assert r.status_code == 200, r.text
    assert db.scalar(select(OutreachDraft).where(OutreachDraft.prospect_id == a["id"])) is None
    assert client.post(f"{base}/{b['id']}/queue/skip", headers=smm, json={"days": 2}).json()["ok"]
    assert client.get(f"{base}/queue", headers=smm).json()["items"] == []
    # without the email feature: no queue
    assert client.get(f"{base}/queue", headers=auth("z_editor")).status_code == 403


def test_website_preview_is_sandboxed_and_tracks_the_first_view(client, world, auth, db, monkeypatch):
    base, smm = _base(world), auth("z_smm")
    page = "<!doctype html><html><head><style>h1{color:red}</style></head><body><h1 onclick=\"steal()\">Midtown Bakery</h1>" \
           "<script>alert(1)</script><a href=\"javascript:alert(2)\">x</a>" + "<p>Fresh bread daily.</p>" * 30 + "</body></html>"
    cleaned = ai.clean_html("```html\n" + page + "\n```")
    assert "<script" not in cleaned and "onclick" not in cleaned and "javascript:" not in cleaned and cleaned.startswith("<!doctype")
    monkeypatch.setattr(ai, "make_mockup", lambda agency, facts: (cleaned, "Claude"))
    p = client.post(base, headers=smm, json={"name": "Midtown Bakery"}).json()
    d = client.post(f"{base}/{p['id']}/mockup", headers=smm).json()
    token = d["mockup"]["url"].rsplit("/", 1)[1]
    assert d["mockup"]["views"] == 0
    r = client.get(f"/api/preview/{token}")
    assert r.status_code == 200 and "Midtown Bakery" in r.text
    assert r.headers["content-security-policy"].startswith("sandbox") and "script-src" not in r.headers["content-security-policy"]
    assert "noindex" in r.headers["x-robots-tag"]
    client.get(f"/api/preview/{token}")
    db.expire_all()
    assert db.get(Prospect, p["id"]).mockup_views == 2
    notes = db.scalars(select(Notification).where(Notification.event == "mockup_viewed")).all()
    assert len(notes) == 1  # only the first view
    assert client.get("/api/preview/not-a-real-token-at-all").status_code == 404
    # staff without the AI helper can look but not make one
    assert client.post(f"{base}/{p['id']}/mockup", headers=auth("z_admin")).status_code == 403  # admins need a grant too
    assert client.post(f"{base}/{p['id']}/mockup", headers=auth("super")).status_code == 200  # the owner has everything
    client.delete(f"{base}/{p['id']}/mockup", headers=smm)
    assert client.get(f"/api/preview/{token}").status_code == 404


def test_won_prospect_becomes_client_with_launch_jobs(client, world, auth, db):
    base, smm, mgr = _base(world), auth("z_smm"), auth("z_manager")
    p = client.post(base, headers=smm, json={"name": "Peach State Roofing", "phone": "404-555-0101", "value": 900}).json()
    client.post(f"{base}/{p['id']}/stage", headers=smm, json={"stage": "won"})
    # managers hear about it
    assert db.scalars(select(Notification).where(Notification.event == "prospect_won")).first() is not None
    # staff can't create clients/projects
    assert client.post(f"{base}/{p['id']}/convert", headers=smm, json={}).status_code == 403
    r = client.post(f"{base}/{p['id']}/convert", headers=mgr, json={"jobs": ["website", "google", "ads"]})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["client_id"] and d["project_id"] and d["project_link"].endswith(f"/projects/{d['project_id']}")
    jobs = db.scalars(select(Job).where(Job.project_id == d["project_id"])).all()
    assert sorted(j.title for j in jobs) == ["Build their website", "Launch a 30-day local ad campaign", "Set up their Google Business Profile"]
    assert db.get(Project, d["project_id"]).client_id == d["client_id"]
    assert client.post(f"{base}/{p['id']}/convert", headers=mgr, json={}).status_code == 409


def test_packages_and_proposal_pdf(client, world, auth):
    base, smm, mgr = _base(world), auth("z_smm"), auth("z_manager")
    pk = client.get(f"{base}/packages", headers=smm).json()
    assert len(pk["packages"]) == 4 and pk["can_edit"] is False and pk["packages"][0]["price"] is None
    new = [{"name": "Website", "price": 1200, "period": "one-time", "items": ["5 pages", " "]},
           {"name": "Social media", "price": 450, "period": "month", "items": ["12 posts"]}]
    assert client.put(f"{base}/packages", headers=smm, json={"packages": new}).status_code == 403
    saved = client.put(f"{base}/packages", headers=mgr, json={"packages": new}).json()
    assert saved["packages"][0]["items"] == ["5 pages"]
    p = client.post(base, headers=smm, json={"name": "Midtown Bakery", "rating": 4.7, "reviews": 90}).json()
    r = client.post(f"{base}/{p['id']}/proposal", headers=smm, json={"packages": [0, 1], "note": "Thanks for your time today."})
    assert r.status_code == 200 and r.content[:4] == b"%PDF" and "Proposal-Midtown-Bakery.pdf" in r.headers["content-disposition"]
    d = client.get(f"{base}/{p['id']}", headers=smm).json()
    assert d["stage"] == "proposal" and any("Proposal made: Website, Social media" == (a["note"] or "") for a in d["activities"])
    assert client.post(f"{base}/{p['id']}/proposal", headers=smm, json={"packages": [9]}).status_code == 400


def test_weekly_sales_report(client, world, auth, db, monkeypatch):
    base, smm = _base(world), auth("z_smm")
    p = client.post(base, headers=smm, json={"name": "Midtown Bakery"}).json()
    client.post(f"{base}/{p['id']}/activity", headers=smm, json={"kind": "call"})
    today = sales.utcnow().date()
    d = client.get(f"{base}/report", headers=smm, params={"week": today.isoformat()}).json()
    assert d["new"] == 1 and d["contacts"] == 1 and d["team"][0]["name"] == "Sam Social"
    assert sorted(d["recipients"]) == ["Mo Manager", "Sam Social"]  # only people given the report
    assert client.get(f"{base}/report", headers=auth("z_editor")).status_code == 403
    # the worker sends it once, on Monday
    monday = datetime(2026, 12, 7, 13, 0)
    monkeypatch.setattr(sales, "utcnow", lambda: monday)
    n = sales.run_weekly_reports(db)
    assert n == len(d["recipients"])
    assert sales.run_weekly_reports(db) == 0
    mail = db.scalars(select(EmailOutbox).where(EmailOutbox.subject.like("%sales: week of%"))).all()
    assert len(mail) == n and "Weekly sales report" in mail[0].html
