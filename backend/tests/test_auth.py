import pyotp
from sqlalchemy import select

from app.models import EmailOutbox, Invitation, Membership, User
from app.security import new_opaque_token

from .conftest import PASSWORD, login


def test_login_and_me(client, world):
    h = login(client, "zedit@zirka.example.com")
    me = client.get("/api/auth/me", headers=h).json()
    assert me["user"]["email"] == "zedit@zirka.example.com"
    assert [w["company"]["slug"] for w in me["workspaces"]] == ["zirka"]
    assert "jobs.create" not in me["workspaces"][0]["permissions"]


def test_bad_password_and_lockout(client, world):
    for _ in range(5):
        assert client.post("/api/auth/login", json={"email": "zedit@zirka.example.com", "password": "wrong"}).status_code == 401
    r = client.post("/api/auth/login", json={"email": "zedit@zirka.example.com", "password": PASSWORD})
    assert r.status_code == 429


def test_unknown_user_is_generic(client, world):
    r = client.post("/api/auth/login", json={"email": "nobody@example.org", "password": "whatever"})
    assert r.status_code == 401 and r.json()["detail"] == "Invalid email or password"


def test_requires_token(client, world):
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/auth/me", headers={"Authorization": "Bearer garbage"}).status_code == 401


def test_two_factor_flow(client, world):
    h = login(client, "zdev@zirka.example.com")
    secret = client.post("/api/auth/2fa/setup", headers=h).json()["secret"]
    assert client.post("/api/auth/2fa/enable", headers=h, json={"code": "000000"}).status_code == 400
    assert client.post("/api/auth/2fa/enable", headers=h, json={"code": pyotp.TOTP(secret).now()}).status_code == 200

    r = client.post("/api/auth/login", json={"email": "zdev@zirka.example.com", "password": PASSWORD}).json()
    assert r["two_factor_required"] and "access_token" not in r
    bad = client.post("/api/auth/login/2fa", json={"challenge_token": r["challenge_token"], "code": "123456"})
    assert bad.status_code == 401
    ok = client.post("/api/auth/login/2fa", json={"challenge_token": r["challenge_token"], "code": pyotp.TOTP(secret).now()})
    assert ok.status_code == 200 and ok.json()["access_token"]


def test_password_change_revokes_old_tokens(client, world):
    h = login(client, "zsmm@zirka.example.com")
    r = client.post("/api/auth/change-password", headers=h, json={"current_password": PASSWORD, "new_password": "weak"})
    assert r.status_code == 422
    r = client.post("/api/auth/change-password", headers=h, json={"current_password": PASSWORD, "new_password": "An0therStrongOne"})
    assert r.status_code == 200
    assert client.get("/api/auth/me", headers=h).status_code == 401
    login(client, "zsmm@zirka.example.com", "An0therStrongOne")


def test_password_reset(client, world, db):
    assert client.post("/api/auth/forgot-password", json={"email": "nobody@example.org"}).status_code == 200
    assert client.post("/api/auth/forgot-password", json={"email": "zdev@zirka.example.com"}).status_code == 200
    assert db.scalar(select(EmailOutbox).where(EmailOutbox.to_email == "zdev@zirka.example.com"))
    # Simulate clicking the emailed link: create a known token directly.
    from datetime import timedelta

    from app.models import PasswordResetToken, utcnow

    raw, hashed = new_opaque_token()
    db.add(PasswordResetToken(user_id=world["users"]["z_dev"].id, token_hash=hashed, expires_at=utcnow() + timedelta(hours=1)))
    db.commit()
    assert client.post("/api/auth/reset-password", json={"token": raw, "new_password": "BrandNewPass9"}).status_code == 200
    assert client.post("/api/auth/reset-password", json={"token": raw, "new_password": "BrandNewPass9"}).status_code == 400
    login(client, "zdev@zirka.example.com", "BrandNewPass9")


def test_invitation_flow(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    # staff cannot invite
    r = client.post(f"/api/companies/{zid}/invitations", headers=auth("z_editor"), json={"email": "new@example.org", "role": "video_editor"})
    assert r.status_code == 403
    # managers cannot invite company admins
    r = client.post(f"/api/companies/{zid}/invitations", headers=auth("z_admin"), json={"email": "new@example.org", "full_name": "New Person", "role": "video_editor"})
    assert r.status_code == 201
    token = r.json()["dev_link"].split("token=")[1]
    info = client.get(f"/api/auth/invitations/{token}").json()
    assert info["company"]["slug"] == "zirka" and not info["existing_account"]
    r = client.post("/api/auth/invitations/accept", json={"token": token, "full_name": "New Person", "password": "GoodPassw0rd"})
    assert r.status_code == 200
    u = db.scalar(select(User).where(User.email == "new@example.org"))
    assert db.scalar(select(Membership).where(Membership.user_id == u.id, Membership.company_id == zid))
    assert client.post("/api/auth/invitations/accept", json={"token": token, "full_name": "Xavier", "password": "GoodPassw0rd"}).status_code == 400
