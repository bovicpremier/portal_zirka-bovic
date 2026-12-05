"""Growth: big pages, daily tasks, streaks and targets."""
from datetime import date, timedelta

from app.models import Routine, TaskLog, utcnow


def _today():
    return utcnow().date()


def test_daily_tasks_streaks_and_targets(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    mgr, smm = auth("z_manager"), auth("z_smm")
    smm_user = world["users"]["z_smm"]
    base = f"/api/companies/{zid}/growth"

    # big pages: managers add, everyone sees; staff can't add
    r = client.post(f"{base}/pages", headers=mgr, json={"platform": "instagram", "name": "Big Brand", "handle": "@bigbrand", "url": "instagram.com/bigbrand", "followers": 2500000})
    assert r.status_code == 201 and r.json()["url"] == "https://instagram.com/bigbrand"
    page_id = r.json()["id"]
    assert client.post(f"{base}/pages", headers=smm, json={"platform": "x", "name": "Nope"}).status_code == 403
    assert [p["name"] for p in client.get(f"{base}/pages", headers=smm).json()] == ["Big Brand"]

    # daily tasks, every day
    engage = client.post(f"{base}/routines", headers=mgr, json={"title": "Engage with big pages", "kind": "engage", "platform": "instagram",
                                                                  "quantity": 10, "page_ids": [page_id], "assignee_ids": [smm_user.id]}).json()
    post = client.post(f"{base}/routines", headers=mgr, json={"title": "Publish a post", "kind": "post", "quantity": 2, "assignee_ids": [smm_user.id]}).json()
    assert engage["pages"][0]["name"] == "Big Brand"
    # can't assign someone from another company
    bad = client.post(f"{base}/routines", headers=mgr, json={"title": "x" * 5, "assignee_ids": [world["users"]["b_va"].id]})
    assert bad.status_code == 400

    t = _today()
    me = client.get(f"{base}/today", headers=smm, params={"day": t.isoformat()}).json()
    assert {x["title"] for x in me["tasks"]} == {"Engage with big pages", "Publish a post"} and me["streak"] == 0
    assert me["tasks"][0]["pages"] or me["tasks"][1]["pages"]

    # log progress: partial, then done
    assert client.put(f"{base}/logs", headers=smm, json={"routine_id": engage["id"], "day": t.isoformat(), "count": 4}).json()["done"] is False
    r = client.put(f"{base}/logs", headers=smm, json={"routine_id": engage["id"], "day": t.isoformat(), "count": 10, "links": ["https://instagram.com/p/1", " "]})
    assert r.json()["done"] is True and r.json()["links"] == ["https://instagram.com/p/1"]
    client.put(f"{base}/logs", headers=smm, json={"routine_id": post["id"], "day": t.isoformat(), "count": 2})
    # the manager isn't assigned, so can't log; nobody can log far in the past
    assert client.put(f"{base}/logs", headers=mgr, json={"routine_id": post["id"], "day": t.isoformat(), "count": 1}).status_code == 403
    assert client.put(f"{base}/logs", headers=smm, json={"routine_id": post["id"], "day": (t - timedelta(days=10)).isoformat(), "count": 1}).status_code == 400

    # streak: backdate the tasks and fill in two earlier days
    for r_ in db.query(Routine).filter(Routine.company_id == zid):
        r_.created_at = utcnow() - timedelta(days=5)
    for back in (1, 2):
        d = t - timedelta(days=back)
        db.add(TaskLog(company_id=zid, routine_id=engage["id"], user_id=smm_user.id, day=d, count=10))
        db.add(TaskLog(company_id=zid, routine_id=post["id"], user_id=smm_user.id, day=d, count=2))
    db.commit()
    me = client.get(f"{base}/today", headers=smm, params={"day": t.isoformat()}).json()
    assert me["streak"] == 3 and all(x["done"] for x in me["tasks"])
    assert me["days"][-1] == {"day": t.isoformat(), "done": 2, "due": 2}

    # team view for managers only
    assert client.get(f"{base}/team", headers=smm).status_code == 403
    team = client.get(f"{base}/team", headers=mgr, params={"day": t.isoformat()}).json()
    row = team["people"][0]
    assert row["user"]["id"] == smm_user.id and row["done"] == 2 and row["streak"] == 3 and team["complete_people"] == 1

    # targets: counted from logs, or updated by hand
    g = client.post(f"{base}/goals", headers=mgr, json={"title": "Posts this month", "metric": "posts", "target": 60, "period": "month", "user_id": smm_user.id}).json()
    month_logs = sum(1 for back in (0, 1, 2) if (t - timedelta(days=back)).month == t.month)
    assert g["value"] == 2 * month_logs
    eng = client.post(f"{base}/goals", headers=mgr, json={"title": "IG engagements", "metric": "engagements", "platform": "instagram", "target": 300, "period": "week"}).json()
    assert eng["user"] is None and eng["value"] >= 10
    custom = client.post(f"{base}/goals", headers=mgr, json={"title": "Followers gained", "metric": "custom", "target": 500, "user_id": smm_user.id}).json()
    assert client.post(f"{base}/goals/{custom['id']}/progress", headers=smm, json={"value": 120}).json()["value"] == 120
    assert client.post(f"{base}/goals/{g['id']}/progress", headers=smm, json={"value": 1}).status_code == 400
    mine = {x["title"] for x in client.get(f"{base}/goals", headers=smm).json()}
    assert mine == {"Posts this month", "IG engagements", "Followers gained"}
    # another staff member sees the team target but not someone else's
    others = {x["title"] for x in client.get(f"{base}/goals", headers=auth("z_dev")).json()}
    assert others == {"IG engagements"}

    # other companies can't see any of it
    bman = auth("b_manager")
    bid = world["companies"]["bovic"].id
    assert client.get(f"/api/companies/{bid}/growth/pages", headers=bman).json() == []
    assert client.patch(f"/api/companies/{bid}/growth/pages/{page_id}", headers=bman, json={"platform": "x", "name": "hijack"}).status_code == 404
