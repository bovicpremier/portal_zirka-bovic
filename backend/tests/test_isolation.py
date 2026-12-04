"""Company-level data isolation and role-based access control."""
import io


def _job(client, h, cid, **kw):
    body = {"title": "Landing page refresh", "job_type": "web_development", **kw}
    r = client.post(f"/api/companies/{cid}/jobs", headers=h, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_cross_company_access_is_denied(client, world, auth):
    zid, bid = world["companies"]["zirka"].id, world["companies"]["bovic"].id
    bjob = _job(client, auth("b_manager"), bid, assignee_ids=[world["users"]["b_va"].id], job_type="administrative")

    # A ZIRKA manager cannot see the BOVIC workspace at all.
    for path in ("", "/jobs", "/members", "/overview", f"/jobs/{bjob['id']}", "/clients", "/projects"):
        assert client.get(f"/api/companies/{bid}{path}", headers=auth("z_manager")).status_code == 404, path
    # ...nor reach a BOVIC job through their own workspace id.
    assert client.get(f"/api/companies/{zid}/jobs/{bjob['id']}", headers=auth("z_manager")).status_code == 404
    # ...nor assign BOVIC staff to a ZIRKA job.
    r = client.post(f"/api/companies/{zid}/jobs", headers=auth("z_manager"), json={"title": "Sneaky", "assignee_ids": [world["users"]["b_va"].id]})
    assert r.status_code == 422


def test_super_admin_sees_both(client, world, auth):
    for c in world["companies"].values():
        assert client.get(f"/api/companies/{c.id}/overview", headers=auth("super")).status_code == 200
    ov = client.get("/api/admin/overview", headers=auth("super")).json()
    assert {c["company"]["slug"] for c in ov["companies"]} == {"zirka", "bovic"}
    assert client.get("/api/admin/overview", headers=auth("z_admin")).status_code == 403


def test_staff_permissions(client, world, auth):
    zid = world["companies"]["zirka"].id
    h = auth("z_editor")
    assert client.post(f"/api/companies/{zid}/jobs", headers=h, json={"title": "Not allowed"}).status_code == 403
    assert client.get(f"/api/companies/{zid}/overview", headers=h).status_code == 403
    assert client.get(f"/api/companies/{zid}/review-queue", headers=h).status_code == 403
    assert client.get(f"/api/companies/{zid}/performance/team", headers=h).status_code == 403
    assert client.get(f"/api/companies/{zid}/audit", headers=h).status_code == 403
    r = client.post(f"/api/companies/{zid}/invitations", headers=auth("z_manager"), json={"email": "boss@example.org", "role": "company_admin"})
    assert r.status_code == 403


def test_staff_only_see_their_jobs(client, world, auth):
    zid = world["companies"]["zirka"].id
    mine = _job(client, auth("z_manager"), zid, assignee_ids=[world["users"]["z_dev"].id])
    other = _job(client, auth("z_manager"), zid, title="Other person's job", assignee_ids=[world["users"]["z_smm"].id])
    listed = client.get(f"/api/companies/{zid}/jobs", headers=auth("z_dev")).json()
    assert [j["id"] for j in listed["items"]] == [mine["id"]]
    assert client.get(f"/api/companies/{zid}/jobs/{other['id']}", headers=auth("z_dev")).status_code == 404
    # managers see everything
    assert client.get(f"/api/companies/{zid}/jobs", headers=auth("z_manager")).json()["total"] == 2


def test_file_download_isolation(client, world, auth):
    zid, bid = world["companies"]["zirka"].id, world["companies"]["bovic"].id
    bjob = _job(client, auth("b_manager"), bid, job_type="administrative", assignee_ids=[world["users"]["b_va"].id])
    r = client.post(f"/api/companies/{bid}/jobs/{bjob['id']}/resources", headers=auth("b_manager"),
                    files=[("files", ("brief.pdf", io.BytesIO(b"%PDF-1.4 brief"), "application/pdf"))])
    fid = r.json()[0]["id"]
    assert client.get(f"/api/companies/{bid}/files/{fid}/download", headers=auth("b_va")).content == b"%PDF-1.4 brief"
    assert client.get(f"/api/companies/{zid}/files/{fid}/download", headers=auth("z_admin")).status_code == 404
    assert client.get(f"/api/companies/{bid}/files/{fid}/download", headers=auth("z_admin")).status_code == 404


def test_upload_rejects_dangerous_types(client, world, auth):
    zid = world["companies"]["zirka"].id
    job = _job(client, auth("z_manager"), zid)
    r = client.post(f"/api/companies/{zid}/jobs/{job['id']}/resources", headers=auth("z_manager"),
                    files=[("files", ("evil.exe", io.BytesIO(b"MZ"), "application/octet-stream"))])
    assert r.status_code == 400


def test_budget_restricted(client, world, auth):
    zid = world["companies"]["zirka"].id
    r = client.post(f"/api/companies/{zid}/projects", headers=auth("z_manager"), json={"name": "Brand refresh", "budget": 5000})
    assert r.status_code == 403
    r = client.post(f"/api/companies/{zid}/projects", headers=auth("z_admin"), json={"name": "Brand refresh", "budget": 5000,
                                                                                    "member_ids": [world["users"]["z_dev"].id]})
    pid = r.json()["id"]
    assert client.get(f"/api/companies/{zid}/projects/{pid}", headers=auth("z_admin")).json()["budget"] == 5000
    assert "budget" not in client.get(f"/api/companies/{zid}/projects/{pid}", headers=auth("z_dev")).json()
    assert "budget" not in client.get(f"/api/companies/{zid}/projects/{pid}", headers=auth("z_manager")).json()
