"""Local development / demo data. Refuses to run in production.

    python -m app.dev_seed

Creates one manager and a few staff per workspace, a client, a project and
some jobs, all through the real models and workflow (no fake API responses).
Every demo account uses the password in DEV_SEED_PASSWORD (default below).
"""
import os
import sys
from datetime import timedelta

from sqlalchemy import func, select

from .bootstrap import ensure_companies
from .config import get_settings
from .db import SessionLocal
from .models import (Client, Job, JobAssignment, JobStatusChange, JobType, Membership, Priority, Project, ProjectMember,
                     ProjectStatus, Role, User, utcnow)
from .security import hash_password
from .services.workflow import next_reference, transition

DEFAULT_PASSWORD = "DemoPassw0rd!"

PEOPLE = {
    "zirka": [("Super Admin", "admin@portal.example.com", None), ("Amara Okafor", "amara@zirka.example.com", Role.manager),
              ("Tunde Bello", "tunde@zirka.example.com", Role.video_editor), ("Lena Park", "lena@zirka.example.com", Role.social_media_manager),
              ("Diego Ramos", "diego@zirka.example.com", Role.web_developer)],
    "bovic": [("Grace Mensah", "grace@bovic.example.com", Role.manager), ("Ivy Chen", "ivy@bovic.example.com", Role.virtual_assistant),
              ("Sam Adeyemi", "sam@bovic.example.com", Role.video_editor)],
}


def main() -> int:
    if get_settings().is_production:
        print("Refusing to seed demo data in production.")
        return 1
    pw = hash_password(os.environ.get("DEV_SEED_PASSWORD", DEFAULT_PASSWORD))
    with SessionLocal() as db:
        companies = {c.slug: c for c in ensure_companies(db)}
        users = {}
        for slug, people in PEOPLE.items():
            for name, email, role in people:
                u = db.scalar(select(User).where(func.lower(User.email) == email))
                if not u:
                    u = User(email=email, full_name=name, password_hash=pw, is_super_admin=role is None)
                    db.add(u)
                    db.flush()
                if role and not db.scalar(select(Membership).where(Membership.user_id == u.id, Membership.company_id == companies[slug].id)):
                    db.add(Membership(user_id=u.id, company_id=companies[slug].id, role=role))
                users[email] = u
        db.flush()

        z = companies["zirka"]
        if not db.scalar(select(Job).where(Job.company_id == z.id)):
            mgr = users["amara@zirka.example.com"]
            client = Client(company_id=z.id, name="Lumen Coffee Co.", contact_name="Ada Lumen", email="ada@lumen.example.com")
            db.add(client)
            db.flush()
            proj = Project(company_id=z.id, client_id=client.id, name="Lumen spring launch", status=ProjectStatus.active, manager_id=mgr.id,
                           budget=12000, start_date=utcnow().date(), end_date=(utcnow() + timedelta(days=45)).date(), created_by_id=mgr.id)
            db.add(proj)
            db.flush()
            for e in ("tunde@zirka.example.com", "lena@zirka.example.com", "diego@zirka.example.com"):
                db.add(ProjectMember(project_id=proj.id, user_id=users[e].id))
            specs = [
                ("Launch teaser video (30s)", JobType.video, Priority.high, "tunde@zirka.example.com", 3),
                ("Instagram carousel: new menu", JobType.social_media, Priority.medium, "lena@zirka.example.com", 5),
                ("Landing page for spring launch", JobType.web_development, Priority.urgent, "diego@zirka.example.com", 7),
                ("Content calendar — April", JobType.social_media, Priority.low, "lena@zirka.example.com", 12),
            ]
            for title, jt, prio, email, days in specs:
                j = Job(company_id=z.id, reference=next_reference(db, z.id, z.slug), project_id=proj.id, client_id=client.id, title=title,
                        description=f"{title} for Lumen Coffee's spring campaign.", job_type=jt, priority=prio,
                        deadline=utcnow() + timedelta(days=days), manager_id=mgr.id, created_by_id=mgr.id,
                        requires_publish_authorization=jt in (JobType.video, JobType.social_media))
                db.add(j)
                db.flush()
                db.add(JobStatusChange(job_id=j.id, to_status="new", actor_id=mgr.id, note="Job created"))
                db.add(JobAssignment(job_id=j.id, user_id=users[email].id, assigned_by_id=mgr.id))
                db.flush()
                transition(db, j, j.status.__class__("assigned"), mgr.id, "Assigned")
        db.commit()
    print("Demo data ready. Accounts are listed in app/dev_seed.py (password: DEV_SEED_PASSWORD or the default there).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
