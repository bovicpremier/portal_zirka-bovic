import io

from .conftest import PASSWORD, login


def _ws(client, headers, cid):
    me = client.get("/api/auth/me", headers=headers).json()
    return next(w for w in me["workspaces"] if w["company"]["id"] == cid)


def _protect(client, auth, cid, **settings):
    return client.put(f"/api/admin/companies/{cid}/protection", headers=auth("super"), json=settings)


def test_only_super_admin_can_change_protection(client, world, auth):
    zid = world["companies"]["zirka"].id
    for who in ("z_admin", "z_manager", "z_editor"):
        assert client.put(f"/api/admin/companies/{zid}/protection", headers=auth(who), json={"watermark": True}).status_code == 403
    r = _protect(client, auth, zid, watermark=True, anti_screenshot=True)
    assert r.status_code == 200 and r.json()["settings"]["watermark"] is True
    listed = {row["company"]["id"]: row for row in client.get("/api/admin/protection", headers=auth("super")).json()}
    assert listed[zid]["settings"]["anti_screenshot"] is True


def test_protection_reaches_staff_not_managers_unless_asked(client, world, auth):
    zid, bid = world["companies"]["zirka"].id, world["companies"]["bovic"].id
    assert _ws(client, auth("z_editor"), zid)["protection"] is None  # off by default
    _protect(client, auth, zid, watermark=True)
    assert _ws(client, auth("z_editor"), zid)["protection"]["watermark"] is True
    assert _ws(client, auth("z_manager"), zid)["protection"] is None
    assert _ws(client, auth("b_va"), bid)["protection"] is None  # other company untouched
    _protect(client, auth, zid, watermark=True, apply_to_managers=True)
    assert _ws(client, auth("z_manager"), zid)["protection"]["watermark"] is True
    assert "protection" not in _ws(client, auth("super"), zid)  # the super admin is never restricted


def test_block_downloads_is_enforced_server_side(client, world, auth):
    zid = world["companies"]["zirka"].id
    editor = world["users"]["z_editor"]
    job = client.post(f"/api/companies/{zid}/jobs", headers=auth("z_manager"),
                      json={"title": "Cut", "job_type": "video", "assignee_ids": [editor.id]}).json()
    files = client.post(f"/api/companies/{zid}/jobs/{job['id']}/resources", headers=auth("z_manager"),
                        files=[("files", ("brief.pdf", io.BytesIO(b"%PDF-1.4 brief"), "application/pdf")),
                               ("files", ("notes.txt", io.BytesIO(b"notes"), "text/plain"))]).json()
    pdf, txt = files[0]["id"], files[1]["id"]
    _protect(client, auth, zid, block_downloads=True)
    url = f"/api/companies/{zid}/files/{{}}/download"
    assert client.get(url.format(pdf), headers=auth("z_editor")).status_code == 403
    assert client.get(url.format(txt), headers=auth("z_editor"), params={"inline": True}).status_code == 403  # not previewable
    r = client.get(url.format(pdf), headers=auth("z_editor"), params={"inline": True})
    assert r.status_code == 200 and r.headers["content-disposition"].startswith("inline")
    assert client.get(url.format(pdf), headers=auth("z_manager")).status_code == 200


def test_protection_events_are_audited_and_debounced(client, world, auth):
    zid = world["companies"]["zirka"].id
    for _ in range(3):
        assert client.post(f"/api/companies/{zid}/protection/events", headers=auth("z_editor"), json={"kind": "screenshot_key"}).status_code == 202
    assert client.post(f"/api/companies/{zid}/protection/events", headers=auth("z_editor"), json={"kind": "rm -rf"}).status_code == 422
    rows = client.get("/api/admin/audit", headers=auth("super"), params={"action": "protection."}).json()
    assert len(rows) == 1 and rows[0]["actor"]["id"] == world["users"]["z_editor"].id


def test_ban_revokes_sessions_and_blocks_sign_in(client, world, auth):
    editor = world["users"]["z_editor"]
    h = auth("z_editor")
    assert client.get("/api/auth/me", headers=h).status_code == 200
    assert client.post(f"/api/admin/users/{editor.id}/ban", headers=auth("z_admin"), json={}).status_code == 403
    r = client.post(f"/api/admin/users/{editor.id}/ban", headers=auth("super"), json={"reason": "Leaked client footage"})
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=h).status_code == 401  # old token is dead
    r = client.post("/api/auth/login", json={"email": editor.email, "password": PASSWORD})
    assert r.status_code == 403 and "Leaked client footage" in r.json()["detail"]
    # a wrong password still gets the generic answer, so the ban isn't revealed to strangers
    assert client.post("/api/auth/login", json={"email": editor.email, "password": "nope"}).status_code == 401
    users = {u["id"]: u for u in client.get("/api/admin/users", headers=auth("super")).json()}
    assert users[editor.id]["is_banned"] is True

    assert client.post(f"/api/admin/users/{editor.id}/unban", headers=auth("super")).status_code == 200
    login(client, editor.email)


def test_super_admin_cannot_be_banned(client, world, auth):
    sup = world["users"]["super"]
    assert client.post(f"/api/admin/users/{sup.id}/ban", headers=auth("super"), json={}).status_code == 400
