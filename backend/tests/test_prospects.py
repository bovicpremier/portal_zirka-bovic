"""Prospects: the pipeline, activity log, follow-ups, targets and the Claude helper."""
import pytest
from sqlalchemy import select as _select

from app.models import Membership, utcnow
from app.services import ai

SALES = ["sales.ai", "sales.email", "sales.report", "sales.use"]


@pytest.fixture(autouse=True)
def sales_access(world, db):
    """Most tests here are about the features, so give the people using them access (as an admin would)."""
    for key in ("z_manager", "z_smm", "z_dev", "b_manager"):
        m = db.scalar(_select(Membership).where(Membership.user_id == world["users"][key].id))
        m.features = SALES
    db.commit()


def test_prospect_pipeline_follow_ups_and_targets(client, world, auth):
    zid = world["companies"]["zirka"].id
    mgr, smm, dev = auth("z_manager"), auth("z_smm"), auth("z_dev")
    smm_user = world["users"]["z_smm"]
    base = f"/api/companies/{zid}/prospects"
    t = utcnow().date()

    # anyone can add a prospect; it's theirs by default and flagged as having no website
    r = client.post(base, headers=smm, json={"name": " Peach State Roofing ", "category": "Roofing", "area": "Marietta",
                                              "phone": "(404) 555-0101", "instagram": "instagram.com/peachroof", "rating": 4.8, "reviews": 212})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["name"] == "Peach State Roofing" and p["owner"]["id"] == smm_user.id
    assert p["has_website"] is False and p["has_social"] is True and p["instagram"] == "https://instagram.com/peachroof"
    # the same business twice (by name or by phone number) is refused
    assert client.post(base, headers=dev, json={"name": "peach state roofing"}).status_code == 409
    assert client.post(base, headers=dev, json={"name": "Other name", "phone": "404-555-0101"}).status_code == 409
    # staff can't hand a prospect to someone else
    assert client.post(base, headers=smm, json={"name": "Buford Hwy Tacos", "owner_id": world["users"]["z_dev"].id}).status_code == 403

    # a first call moves it to Contacted and sets the next follow-up
    r = client.post(f"{base}/{p['id']}/activity", headers=smm, json={"kind": "call", "note": "Spoke to the owner, call back Friday",
                                                                      "next_follow_up": t.isoformat()})
    d = r.json()
    assert d["stage"] == "contacted" and d["follow_up_due"] is True and d["activities"][0]["kind"] == "stage"
    assert client.get(base, headers=smm, params={"due": True}).json()[0]["id"] == p["id"]

    # it shows on the owner's "My day"
    today = client.get(f"/api/companies/{zid}/growth/today", headers=smm, params={"day": t.isoformat()}).json()
    assert [f["name"] for f in today["follow_ups"]] == ["Peach State Roofing"]

    # meeting booked, then won
    client.post(f"{base}/{p['id']}/activity", headers=smm, json={"kind": "visit", "stage": "meeting", "clear_follow_up": True})
    won = client.post(f"{base}/{p['id']}/stage", headers=smm, json={"stage": "won"}).json()
    assert won["stage"] == "won" and won["next_follow_up"] is None

    s = client.get(f"{base}/summary", headers=mgr).json()
    assert s["stages"]["won"] == 1 and s["week"]["contacts"] == 2 and s["week"]["meetings"] == 1 and s["ai"] in (True, False)

    # targets count outreach from the Prospects page
    g = f"/api/companies/{zid}/growth/goals"
    contacts = client.post(g, headers=mgr, json={"title": "Outreach", "metric": "contacts", "target": 50, "period": "week", "user_id": smm_user.id}).json()
    clients_ = client.post(g, headers=mgr, json={"title": "New clients", "metric": "clients", "target": 3, "period": "month"}).json()
    meetings = client.post(g, headers=mgr, json={"title": "Meetings", "metric": "meetings", "target": 10, "period": "month"}).json()
    assert contacts["value"] == 2 and clients_["value"] == 1 and meetings["value"] == 1

    # only managers delete; other companies can't see it
    assert client.delete(f"{base}/{p['id']}", headers=smm).status_code == 403
    bid = world["companies"]["bovic"].id
    assert client.get(f"/api/companies/{bid}/prospects/{p['id']}", headers=auth("b_manager")).status_code == 404
    assert client.delete(f"{base}/{p['id']}", headers=mgr).status_code == 204


def test_claude_helper_find_import_and_draft(client, world, auth, monkeypatch):
    zid = world["companies"]["zirka"].id
    smm = auth("z_smm")
    base = f"/api/companies/{zid}/prospects"
    client.post(base, headers=smm, json={"name": "Already Here Auto", "phone": "770-555-0199"})

    # with no API key the helper explains how to turn it on
    monkeypatch.setattr(ai, "enabled", lambda: False)
    r = client.post(f"{base}/find", headers=smm, json={"category": "Auto repair", "area": "Smyrna"})
    assert r.status_code == 424 and "ANTHROPIC_API_KEY" in r.json()["detail"]

    seen = {}

    def fake_find(category, area, count, skip_names, need="website"):
        seen["skip"] = skip_names
        return [
            {"name": "Smyrna Brake & Tire", "category": category, "area": area, "address": "1 Main St", "phone": "770 555 0123",
             "website": "", "instagram": "", "facebook": "", "rating": 4.6, "reviews": 180, "maps_url": "https://maps.google.com/?cid=1", "why": "Busy, no site"},
            {"name": "Already Here Auto", "category": category, "area": area, "address": "", "phone": "", "website": "", "instagram": "",
             "facebook": "", "rating": None, "reviews": None, "maps_url": "", "why": ""},
        ]

    monkeypatch.setattr(ai, "find_prospects", fake_find)
    res = client.post(f"{base}/find", headers=smm, json={"category": "Auto repair", "area": "Smyrna", "count": 5}).json()["results"]
    assert "Already Here Auto" in seen["skip"]
    assert [x["duplicate"] for x in res] == [False, True]

    imp = client.post(f"{base}/import", headers=smm, json={"items": [{k: v for k, v in x.items() if k != "duplicate"} for x in res]}).json()
    assert [p["name"] for p in imp["added"]] == ["Smyrna Brake & Tire"] and imp["skipped"] == ["Already Here Auto"]
    new = imp["added"][0]
    assert new["source"] == "ai" and new["has_website"] is False and new["notes"] == "Busy, no site"

    def fake_draft(agency, sender, prospect, history, channel):
        assert prospect["name"] == "Smyrna Brake & Tire" and prospect["has_website"] is False and channel == "email"
        return {"subject": "Quick idea", "message": f"Hi from {agency}", "talking_points": ["180 reviews"], "next_step": "Call Tuesday"}

    monkeypatch.setattr(ai, "draft_outreach", fake_draft)
    d = client.post(f"{base}/{new['id']}/draft", headers=smm, json={"channel": "email"}).json()
    assert d["subject"] == "Quick idea" and d["message"].startswith("Hi from")
    assert client.post(f"{base}/{new['id']}/draft", headers=smm, json={"channel": "fax"}).status_code == 422

    def failing(*a, **k):
        raise ai.AIError("Claude is busy right now. Try again in a minute.")

    monkeypatch.setattr(ai, "draft_outreach", failing)
    r = client.post(f"{base}/{new['id']}/draft", headers=smm, json={"channel": "call"})
    assert r.status_code == 424 and "busy" in r.json()["detail"]


def test_adding_straight_into_a_later_stage_counts_for_targets(client, world, auth):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    client.post(f"/api/companies/{zid}/prospects", headers=mgr, json={"name": "Signed Already LLC", "stage": "won"})
    g = client.post(f"/api/companies/{zid}/growth/goals", headers=mgr, json={"title": "New clients", "metric": "clients", "target": 3, "period": "month"}).json()
    assert g["value"] == 1


def test_automatic_searches_across_the_us(client, world, auth, db, monkeypatch):
    from app.models import LeadSearch, Notification, Prospect
    from app.services import leads

    zid = world["companies"]["zirka"].id
    mgr, smm = auth("z_manager"), auth("z_smm")
    smm_user = world["users"]["z_smm"]
    base = f"/api/companies/{zid}/prospects"

    # managers set them up; staff can't
    assert client.post(f"{base}/searches", headers=smm, json={"category": "Roofing"}).status_code == 403
    r = client.post(f"{base}/searches", headers=mgr, json={"need": "hiring", "category": "Any small business", "location": "",
                                                           "count": 5, "days": "0123456", "owner_id": smm_user.id})
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["location"] is None and s["next_location"] == "Atlanta, GA"  # anywhere in the US: rotates cities

    calls = []

    def fake_find(category, area, count, skip_names, need="website"):
        calls.append((category, area, need))
        return [{"name": f"Biz in {area}", "category": "Dental clinic", "area": area, "address": "", "phone": "", "website": "https://x.com",
                 "instagram": "", "facebook": "", "rating": None, "reviews": None, "maps_url": "https://indeed.com/job/1", "why": "Hiring a social media manager"}]

    monkeypatch.setattr(ai, "find_prospects", fake_find)
    monkeypatch.setattr(ai, "enabled", lambda: True)

    # run now: adds the lead for the owner, moves to the next city, tells the owner
    out = client.post(f"{base}/searches/{s['id']}/run", headers=mgr).json()
    assert out["added"] == 1 and out["location"] == "Atlanta, GA" and out["search"]["next_location"] == "Houston, TX"
    p = db.query(Prospect).filter_by(company_id=zid, name="Biz in Atlanta, GA").one()
    assert p.need == "hiring" and p.owner_id == smm_user.id and p.source == "ai"
    assert db.query(Notification).filter_by(user_id=smm_user.id, event="prospects_found").count() == 1
    assert calls[-1] == ("Any small business", "Atlanta, GA", "hiring")

    # the worker runs each saved search at most once a day
    db.query(LeadSearch).filter_by(id=s["id"]).update({"last_run_at": None})
    db.commit()
    assert leads.run_due(db) == 1 and calls[-1][1] == "Houston, TX"
    assert leads.run_due(db) == 0
    # with no API key, nothing runs
    monkeypatch.setattr(ai, "enabled", lambda: False)
    assert client.post(f"{base}/searches/{s['id']}/run", headers=mgr).status_code == 424

    # a manual search can be anywhere in the US and for a specific need
    monkeypatch.setattr(ai, "enabled", lambda: True)
    res = client.post(f"{base}/find", headers=smm, json={"category": "Restaurants", "area": "", "need": "social"}).json()["results"]
    assert calls[-1] == ("Restaurants", "", "social") and res[0]["duplicate"] is False
    imp = client.post(f"{base}/import", headers=smm, json={"need": "social", "items": [{k: v for k, v in res[0].items() if k != "duplicate"}]}).json()
    assert imp["added"][0]["need"] == "social"
    assert client.get(f"{base}/searches", headers=mgr).json()["searches"][0]["total_added"] == 2


def test_sending_sales_emails_and_unsubscribe(client, world, auth, db, monkeypatch):
    from sqlalchemy import select
    from app.config import get_settings
    from app.models import EmailOutbox, Prospect
    from app.services import outreach

    zid = world["companies"]["zirka"].id
    smm = auth("z_smm")
    base = f"/api/companies/{zid}/prospects"
    p = client.post(base, headers=smm, json={"name": "Midtown Bakery", "category": "Bakery"}).json()
    mail = {"subject": "A free website mockup for Midtown Bakery", "body": "Hi there,\n\nWe make websites for local bakeries.\n\nLena", "follow_up_days": 3}

    # no address yet, then no business mailing address set: refused with a clear reason
    assert "email address" in client.post(f"{base}/{p['id']}/email", headers=smm, json=mail).json()["detail"]
    assert client.post(f"{base}/{p['id']}/email", headers=smm, json={**mail, "to": "not-an-email"}).status_code == 422
    r = client.post(f"{base}/{p['id']}/email", headers=smm, json={**mail, "to": "owner@midtownbakery.com"})
    assert r.status_code == 400 and "OUTREACH_POSTAL_ADDRESS" in r.json()["detail"]

    monkeypatch.setattr(get_settings(), "outreach_postal_address", "123 Peachtree St, Atlanta, GA 30303")
    r = client.post(f"{base}/{p['id']}/email", headers=smm, json={**mail, "to": "owner@midtownbakery.com"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["email"] == "owner@midtownbakery.com" and d["stage"] == "contacted" and d["next_follow_up"]
    assert d["activities"][0]["kind"] == "stage" and any(a["kind"] == "email" for a in d["activities"])
    row = db.scalars(select(EmailOutbox).where(EmailOutbox.to_email == "owner@midtownbakery.com")).one()
    smm_user = world["users"]["z_smm"]
    assert row.reply_to == smm_user.email and row.unsubscribe_url and "123 Peachtree St" in row.html and "Unsubscribe" in row.text
    assert "<script" not in row.html
    # once a day per business
    assert client.post(f"{base}/{p['id']}/email", headers=smm, json=mail).status_code == 409
    # with real sending switched on, a localhost unsubscribe link is refused
    st = get_settings()
    monkeypatch.setattr(st, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(st, "smtp_user", "")
    monkeypatch.setattr(st, "frontend_url", "http://localhost:5173")
    p2 = client.post(base, headers=smm, json={"name": "Grant Park Florist", "email": "hi@grantparkflorist.com"}).json()
    assert "FRONTEND_URL" in client.post(f"{base}/{p2['id']}/email", headers=smm, json=mail).json()["detail"]
    monkeypatch.setattr(st, "smtp_host", "")
    s = client.get(f"{base}/summary", headers=smm).json()
    assert s["email"]["sent_today"] == 1 and s["email"]["address"] is True

    # the unsubscribe link: a bad signature is refused; the page asks first, the button (or one-click POST) opts out
    assert client.get(f"/api/unsubscribe/{p['id']}/bad").status_code == 404
    url = outreach.unsubscribe_url(p["id"]).split("/api/", 1)[1]
    assert "Unsubscribe" in client.get(f"/api/{url}").text
    assert db.get(Prospect, p["id"]).email_opt_out is False
    assert "won't email you again" in client.post(f"/api/{url}", data={"List-Unsubscribe": "One-Click"}).text
    db.expire_all()
    assert db.get(Prospect, p["id"]).email_opt_out is True
    # and nobody can email them again
    r = client.post(f"{base}/{p['id']}/email", headers=smm, json=mail)
    assert r.status_code == 409 and "asked not to be emailed" in r.json()["detail"]
    assert client.get(f"{base}/{p['id']}", headers=smm).json()["email_opt_out"] is True


def test_only_the_owner_decides_who_gets_sales_features(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    base = f"/api/companies/{zid}/prospects"
    editor, admin, mgr, owner = auth("z_editor"), auth("z_admin"), auth("z_manager"), auth("super")
    # without a grant: no Prospects at all, and no follow-ups on My day
    r = client.get(base, headers=editor)
    assert r.status_code == 403 and "portal owner" in r.json()["detail"]
    assert client.get(f"/api/companies/{zid}/growth/today", headers=editor).json()["follow_ups"] == []
    # company admins need a grant too; the owner (super admin) has everything
    assert client.get(base, headers=admin).status_code == 403
    me = client.get("/api/auth/me", headers=admin).json()
    ws = next(w for w in me["workspaces"] if w["company"]["id"] == zid)
    assert not {"sales.use", "sales.ai", "sales.email"} & set(ws["permissions"]) and "users.manage" in ws["permissions"]
    assert client.get(base, headers=owner).status_code == 200

    members = client.get(f"/api/companies/{zid}/members", headers=owner).json()
    ed = next(m for m in members if m["user"]["id"] == world["users"]["z_editor"].id)
    url = f"/api/companies/{zid}/members/{ed['membership_id']}/features"
    # only the owner hands out features, not managers or company admins. Sending emails brings the Prospects page with it.
    assert client.put(url, headers=mgr, json={"features": ["sales.use"]}).status_code == 403
    r = client.put(url, headers=admin, json={"features": ["sales.use"]})
    assert r.status_code == 403 and "portal owner" in r.json()["detail"]
    r = client.put(url, headers=owner, json={"features": ["sales.email", "not.a.feature"]})
    assert r.json()["features"] == ["sales.email", "sales.use"]
    editor = auth("z_editor")
    p = client.post(base, headers=editor, json={"name": "Inman Park Pilates"})
    assert p.status_code == 201
    # but not the AI helper, which wasn't granted
    r = client.post(f"{base}/{p.json()['id']}/draft", headers=editor, json={"channel": "call"})
    assert r.status_code == 403 and "AI helper" in r.json()["detail"]
    # taking it away works straight away
    client.put(url, headers=owner, json={"features": []})
    assert client.get(base, headers=editor).status_code == 403
