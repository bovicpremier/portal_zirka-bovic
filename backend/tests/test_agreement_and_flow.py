import io

from sqlalchemy import select

from app.models import EmailOutbox


def _agreement(client, headers, cid, **kw):
    body = {"enabled": True, "title": "Work agreement", "body": "Keep client work confidential and deliver on time.", **kw}
    return client.put(f"/api/companies/{cid}/agreement", headers=headers, json=body)


def _pending(client, headers, cid):
    me = client.get("/api/auth/me", headers=headers).json()
    return next(w for w in me["workspaces"] if w["company"]["id"] == cid)["agreement_pending"]


def test_agreement_must_be_signed_before_working(client, world, auth):
    zid = world["companies"]["zirka"].id
    editor = world["users"]["z_editor"]
    assert _agreement(client, auth("z_editor"), zid).status_code == 403  # staff cannot edit it
    assert _agreement(client, auth("z_admin"), zid).status_code == 200

    assert _pending(client, auth("z_editor"), zid)["title"] == "Work agreement"
    assert client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_editor")).status_code == 403
    assert client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_manager")).status_code == 403  # managers sign too
    assert client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_admin")).status_code == 200  # the author is exempt
    assert client.get(f"/api/companies/{zid}/overview", headers=auth("super")).status_code == 200  # super admin is exempt

    sign = f"/api/companies/{zid}/agreement/accept"
    assert client.post(sign, headers=auth("z_editor"), json={"signature": "Someone Else"}).status_code == 422
    assert client.post(sign, headers=auth("z_editor"), json={"signature": f"  {editor.full_name.lower()} "}).status_code == 200
    assert _pending(client, auth("z_editor"), zid) is None
    assert client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_editor")).status_code == 200

    sigs = client.get(f"/api/companies/{zid}/agreement/signatures", headers=auth("z_manager")).json()
    by_user = {r["user"]["id"]: r for r in sigs["rows"]}
    assert by_user[editor.id]["signed"] and not by_user[world["users"]["z_manager"].id]["signed"]
    assert world["users"]["z_admin"].id not in by_user

    # Changing the wording is a new version: everyone signs again. Toggling alone is not.
    _agreement(client, auth("z_admin"), zid, body="New terms: keep client work confidential and deliver on time.")
    assert _pending(client, auth("z_editor"), zid)["version"] == 2
    _agreement(client, auth("z_admin"), zid, enabled=False, body="New terms: keep client work confidential and deliver on time.")
    assert client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_editor")).status_code == 200


def test_other_company_unaffected_by_agreement(client, world, auth):
    zid, bid = world["companies"]["zirka"].id, world["companies"]["bovic"].id
    _agreement(client, auth("z_admin"), zid)
    assert client.get(f"/api/companies/{bid}/dashboard/me", headers=auth("b_va")).status_code == 200


def test_worker_upload_feedback_and_email(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    dev = world["users"]["z_dev"]
    job = client.post(f"/api/companies/{zid}/jobs", headers=auth("z_manager"),
                      json={"title": "Landing page", "job_type": "web_development", "assignee_ids": [dev.id]}).json()

    cards = client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_dev")).json()["my_jobs"]
    card = next(c for c in cards if c["id"] == job["id"])
    assert card["latest_submission"] is None and card["acknowledged"] is False

    r = client.post(f"/api/companies/{zid}/jobs/{job['id']}/submissions", headers=auth("z_dev"),
                    data={"description": "Ready", "stage": "final", "links": "[]"},
                    files=[("files", ("site.zip", io.BytesIO(b"PK\x03\x04"), "application/zip"))])
    assert r.status_code == 201, r.text
    sub_id = r.json()["id"]
    r = client.post(f"/api/companies/{zid}/submissions/{sub_id}/review", headers=auth("z_manager"),
                    json={"decision": "approve", "note": "Clean build, nice work", "rating": 4})
    assert r.status_code == 200, r.text

    dash = client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_dev")).json()
    card = next(c for c in dash["my_jobs"] if c["id"] == job["id"])
    assert card["status"] == "approved"
    assert card["latest_submission"]["rating"] == 4 and card["latest_submission"]["review_note"] == "Clean build, nice work"

    db.expire_all()
    mail = db.scalars(select(EmailOutbox).where(EmailOutbox.to_email == dev.email).order_by(EmailOutbox.id.desc())).first()
    assert mail and "Approved" in mail.subject
    assert "★★★★☆ (4/5)" in mail.html and "Clean build, nice work" in mail.html
