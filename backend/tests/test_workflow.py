"""End-to-end job lifecycle, video approval workflow, notifications, worker and reports."""
import io
from datetime import datetime, timedelta

from sqlalchemy import func, select

from app.models import EmailOutbox, Job, JobStatus, Notification, utcnow
from app.worker import run_once


def _video(name="draft.mp4"):
    return ("files", (name, io.BytesIO(b"\x00\x00\x00\x18ftypmp42" + b"0" * 2048), "video/mp4"))


def test_video_workflow_end_to_end(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    editor = world["users"]["z_editor"]
    mgr = auth("z_manager")

    r = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={
        "title": "Product teaser 30s", "description": "Cut a teaser", "job_type": "video", "priority": "high",
        "assignee_ids": [editor.id], "deadline": (datetime.utcnow() + timedelta(days=3)).isoformat()})
    assert r.status_code == 201
    job = r.json()
    jid = job["id"]
    assert job["status"] == "assigned" and job["requires_publish_authorization"]
    assert job["reference"].startswith("ZIR-")

    # assignment produced an in-app notification and a branded email for the editor
    assert db.scalar(select(func.count(Notification.id)).where(Notification.user_id == editor.id, Notification.event == "job_assigned")) == 1
    mail = db.scalar(select(EmailOutbox).where(EmailOutbox.to_email == editor.email))
    assert "Product teaser 30s" in mail.subject and "ZIRKA Digital Solutions" in mail.html and f"/jobs/{jid}" in mail.html

    eh = auth("z_editor")
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/acknowledge", headers=eh).json()["status"] == "acknowledged"
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/start", headers=eh, json={}).json()["status"] == "in_progress"

    # a link alone is not enough: videos must be uploaded to the portal
    r = client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=eh, data={"links": '["https://drive.example.com/x"]'})
    assert r.status_code == 422

    r = client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=eh, data={"description": "First cut", "stage": "draft"}, files=[_video()])
    assert r.status_code == 201, r.text
    draft = r.json()
    assert draft["version"] == 1 and draft["stage"] == "draft"
    assert db.scalar(select(func.count(Notification.id)).where(Notification.event == "submission_received")) == 1

    # an employee cannot review, and nobody can publish an unapproved job
    assert client.post(f"/api/companies/{zid}/submissions/{draft['id']}/review", headers=eh, json={"decision": "approve"}).status_code == 403
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/authorize-publish", headers=mgr, json={}).status_code == 409

    # approving a draft does NOT approve the job
    r = client.post(f"/api/companies/{zid}/submissions/{draft['id']}/review", headers=mgr, json={"decision": "approve", "note": "Looks good, finalise"})
    assert r.status_code == 200
    assert client.get(f"/api/companies/{zid}/jobs/{jid}", headers=mgr).json()["status"] == "in_progress"

    # final v2 -> revisions requested (a note is mandatory)
    v2 = client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=eh, data={"stage": "final"}, files=[_video("final.mp4")]).json()
    assert client.post(f"/api/companies/{zid}/submissions/{v2['id']}/review", headers=mgr, json={"decision": "revise"}).status_code == 422
    client.post(f"/api/companies/{zid}/submissions/{v2['id']}/review", headers=mgr, json={"decision": "revise", "note": "Fix the end card"})
    detail = client.get(f"/api/companies/{zid}/jobs/{jid}", headers=eh).json()
    assert detail["status"] == "revision_required"
    assert any(c for c in client.get(f"/api/companies/{zid}/jobs/{jid}/comments", headers=eh).json() if c["kind"] == "revision_feedback")

    # final v3 approved -> job approved, then publishing authorised -> completed
    v3 = client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=eh, data={"stage": "final"}, files=[_video("final2.mp4")]).json()
    assert v3["version"] == 3
    client.post(f"/api/companies/{zid}/submissions/{v3['id']}/review", headers=mgr, json={"decision": "approve", "rating": 5})
    assert client.get(f"/api/companies/{zid}/jobs/{jid}", headers=mgr).json()["status"] == "approved"
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/authorize-publish", headers=eh, json={}).status_code == 403
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/authorize-publish", headers=mgr, json={"note": "Go live Monday"}).status_code == 200
    final = client.get(f"/api/companies/{zid}/jobs/{jid}", headers=eh).json()
    assert final["status"] == "completed" and final["publish_authorized_at"]
    assert [s["version"] for s in final["submissions"]] == [3, 2, 1]
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/published-url", headers=eh, json={"published_url": "https://youtube.com/watch?v=1"}).status_code == 200

    # performance reflects the history
    perf = client.get(f"/api/companies/{zid}/performance/users/{editor.id}", headers=eh).json()
    assert perf["completed"] == 1 and perf["first_pass_approval_rate"] == 0.0 and perf["on_time_rate"] == 100.0
    assert perf["revision_frequency"] == 1.0 and perf["score"] is not None
    assert sum(b["effective_weight"] for b in perf["breakdown"]) == 100.0
    # an employee cannot view a colleague's performance
    assert client.get(f"/api/companies/{zid}/performance/users/{world['users']['z_dev'].id}", headers=eh).status_code == 403


def test_web_job_with_link_and_complete(client, world, auth):
    zid = world["companies"]["zirka"].id
    dev = world["users"]["z_dev"]
    mgr = auth("z_manager")
    jid = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Checkout bug", "job_type": "web_development", "assignee_ids": [dev.id]}).json()["id"]
    dh = auth("z_dev")
    r = client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=dh, data={"description": "Fixed", "links": '["https://staging.example.com"]'})
    assert r.status_code == 201
    assert r.json()["stage"] == "final"
    sid = r.json()["id"]
    # a manager can't review their own work; here the manager isn't the submitter, so OK
    client.post(f"/api/companies/{zid}/submissions/{sid}/review", headers=mgr, json={"decision": "approve"})
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/complete", headers=mgr, json={}).status_code == 200
    # closed jobs can't take more work
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/submissions", headers=dh, data={"links": '["https://x.example.com"]'}).status_code == 409


def test_invalid_transitions(client, world, auth):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    jid = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Unassigned job"}).json()["id"]
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/complete", headers=mgr, json={}).status_code == 409
    assert client.post(f"/api/companies/{zid}/jobs/{jid}/cancel", headers=mgr, json={"note": "Not needed"}).status_code == 200
    assert client.patch(f"/api/companies/{zid}/jobs/{jid}", headers=mgr, json={"title": "Edit after cancel"}).status_code == 409


def test_reassignment_notifies_new_assignee(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    dev, smm = world["users"]["z_dev"], world["users"]["z_smm"]
    jid = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Research competitors", "assignee_ids": [dev.id]}).json()["id"]
    r = client.patch(f"/api/companies/{zid}/jobs/{jid}", headers=mgr, json={"assignee_ids": [smm.id]})
    assert r.status_code == 200 and [a["id"] for a in r.json()["assignees"]] == [smm.id]
    assert db.scalar(select(Notification).where(Notification.user_id == smm.id, Notification.event == "job_reassigned"))


def test_worker_reminders_overdue_and_mail(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    dev = world["users"]["z_dev"]
    soon = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Due soon", "assignee_ids": [dev.id],
                                                                       "deadline": (datetime.utcnow() + timedelta(hours=5)).isoformat()}).json()["id"]
    late = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Already late", "assignee_ids": [dev.id],
                                                                       "deadline": (datetime.utcnow() + timedelta(hours=1)).isoformat()}).json()["id"]
    j = db.get(Job, late)
    j.deadline = utcnow() - timedelta(minutes=5)
    db.commit()
    stats = run_once()
    assert stats["overdue"] == 1 and stats["reminders"] >= 1 and stats["emails"] > 0
    db.expire_all()
    assert db.get(Job, late).status == JobStatus.overdue
    assert db.get(Job, soon).reminder_sent_at is not None
    # idempotent
    stats = run_once()
    assert stats["reminders"] == 0 and stats["overdue"] == 0
    assert db.scalar(select(func.count(EmailOutbox.id)).where(EmailOutbox.status == "pending")) == 0
    # extending the deadline clears overdue
    r = client.patch(f"/api/companies/{zid}/jobs/{late}", headers=mgr, json={"deadline": (datetime.utcnow() + timedelta(days=2)).isoformat()})
    assert r.json()["status"] == "assigned"


def test_dashboards_and_reports(client, world, auth):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    dev = world["users"]["z_dev"]
    client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Build contact form", "assignee_ids": [dev.id]})
    d = client.get(f"/api/companies/{zid}/dashboard/me", headers=auth("z_dev")).json()
    assert d["counts"]["new"] == 1 and len(d["new_assignments"]) == 1 and d["profile"]["role"] == "web_developer"
    o = client.get(f"/api/companies/{zid}/overview", headers=mgr).json()
    assert o["active_jobs"] == 1 and len(o["trend"]) == 12
    for path in ("overview.xlsx", "overview.pdf", "performance.xlsx", "performance.pdf"):
        r = client.get(f"/api/companies/{zid}/reports/{path}", headers=mgr)
        assert r.status_code == 200 and len(r.content) > 500, path
    assert client.get(f"/api/companies/{zid}/reports/overview.xlsx", headers=auth("z_dev")).status_code == 403


def test_messages_and_announcements(client, world, auth):
    zid = world["companies"]["zirka"].id
    dev = world["users"]["z_dev"]
    assert client.post(f"/api/companies/{zid}/messages", headers=auth("z_manager"), json={"recipient_id": dev.id, "body": "Can you check the staging site?"}).status_code == 201
    threads = client.get(f"/api/companies/{zid}/messages/threads", headers=auth("z_dev")).json()
    assert threads[0]["unread"] == 1
    # cannot message someone outside the workspace
    r = client.post(f"/api/companies/{zid}/messages", headers=auth("z_manager"), json={"recipient_id": world["users"]["b_va"].id, "body": "hi"})
    assert r.status_code == 404
    assert client.post(f"/api/companies/{zid}/announcements", headers=auth("z_dev"), json={"title": "Hi", "body": "x"}).status_code == 403
    assert client.post(f"/api/companies/{zid}/announcements", headers=auth("z_admin"), json={"title": "Office closed Friday", "body": "Enjoy"}).status_code == 201
    n = client.get("/api/notifications", headers=auth("z_dev")).json()
    assert n["unread"] >= 2


def test_email_template_customisation(client, world, auth):
    zid = world["companies"]["zirka"].id
    h = auth("z_admin")
    tpls = client.get(f"/api/companies/{zid}/email-templates", headers=h).json()
    assert any(t["event"] == "job_assigned" for t in tpls["templates"])
    bad = client.put(f"/api/companies/{zid}/email-templates/job_assigned", headers=h, json={"subject": "{{ oops", "body_html": "x"})
    assert bad.status_code == 422
    ok = client.post(f"/api/companies/{zid}/email-templates/job_assigned/preview", headers=h, json={"subject": "Hey {{ recipient_name }}", "body_html": "<p>{{ job_title }}</p>"})
    assert ok.json()["subject"] == "Hey Alex Morgan"
    assert client.get(f"/api/companies/{zid}/email-templates", headers=auth("z_manager")).status_code == 403
