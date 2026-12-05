import os
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="portal-test-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_tmp / 'test.db').as_posix()}"
os.environ["STORAGE_LOCAL_PATH"] = str(_tmp / "uploads")
os.environ["ENVIRONMENT"] = "test"
os.environ["BCRYPT_ROUNDS"] = "4"
os.environ["SMTP_HOST"] = ""  # tests never send real email, whatever .env says
os.environ["SECRET_KEY"] = "test-secret-key-that-is-long-enough-for-hs256-signing"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Company, Membership, Role, User  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services.bootstrap import COMPANIES, seed_company_defaults  # noqa: E402

PASSWORD = "Str0ngPassw0rd!"


@pytest.fixture()
def db():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as s:
        yield s


@pytest.fixture()
def world(db):
    """Two companies with a realistic set of members."""
    companies = {}
    for spec in COMPANIES:
        c = Company(**spec)
        db.add(c)
        db.flush()
        seed_company_defaults(db, c)
        companies[c.slug] = c

    def mk(email, name, company=None, role=None, super_admin=False):
        u = User(email=email, full_name=name, password_hash=hash_password(PASSWORD), is_super_admin=super_admin)
        db.add(u)
        db.flush()
        if company:
            db.add(Membership(user_id=u.id, company_id=companies[company].id, role=role))
        return u

    users = {
        "super": mk("root@example.com", "Root Admin", super_admin=True),
        "z_admin": mk("zadmin@zirka.example.com", "Zara Admin", "zirka", Role.company_admin),
        "z_manager": mk("zman@zirka.example.com", "Mo Manager", "zirka", Role.manager),
        "z_editor": mk("zedit@zirka.example.com", "Ed Editor", "zirka", Role.video_editor),
        "z_smm": mk("zsmm@zirka.example.com", "Sam Social", "zirka", Role.social_media_manager),
        "z_dev": mk("zdev@zirka.example.com", "Dee Dev", "zirka", Role.web_developer),
        "b_manager": mk("bman@bovic.example.com", "Bo Manager", "bovic", Role.manager),
        "b_va": mk("bva@bovic.example.com", "Val Assistant", "bovic", Role.virtual_assistant),
    }
    db.commit()
    return {"companies": companies, "users": users}


@pytest.fixture()
def client():
    return TestClient(app)


def login(client, email, password=PASSWORD):
    r = client.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture()
def auth(client, world):
    cache = {}

    def _auth(key):
        if key not in cache:
            cache[key] = login(client, world["users"][key].email)
        return cache[key]

    return _auth
