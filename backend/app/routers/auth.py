from datetime import timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import serializers as ser
from ..config import get_settings
from ..db import get_db
from ..deps import get_current_user
from ..models import Company, Invitation, Membership, PasswordResetToken, User, utcnow
from ..permissions import ROLE_LABELS, permissions_for
from ..schemas import (
    AcceptInviteIn,
    ForgotIn,
    LoginIn,
    PasswordChangeIn,
    ProfileUpdate,
    ResetIn,
    TotpVerifyIn,
    TwoFactorIn,
)
from ..security import (
    create_token,
    decode_token,
    hash_opaque,
    hash_password,
    new_opaque_token,
    new_totp_secret,
    totp_uri,
    validate_password_strength,
    verify_password,
    verify_totp,
)
from ..services import agreement, audit, avatar, integrations, protection, theme
from ..services.notify import enqueue_email

router = APIRouter(prefix="/api/auth", tags=["auth"])

MAX_FAILED = 5
LOCK_MINUTES = 15


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def _strong(pw: str) -> None:
    try:
        validate_password_strength(pw)
    except ValueError as e:
        raise HTTPException(422, str(e))


def session_payload(db: Session, user: User) -> dict:
    memberships = db.scalars(select(Membership).where(Membership.user_id == user.id, Membership.is_active.is_(True))).all()
    workspaces = []
    if user.is_super_admin:
        member_map = {m.company_id: m for m in memberships}
        for c in db.scalars(select(Company).order_by(Company.name)):
            m = member_map.get(c.id)
            workspaces.append({"company": ser.company(c), "role": m.role.value if m else "super_admin",
                               "role_label": ROLE_LABELS[m.role] if m else "Super Administrator",
                               "permissions": sorted(permissions_for(None, True))})
    else:
        for m in memberships:
            if not m.company.is_active:
                continue
            workspaces.append({"company": ser.company(m.company), "role": m.role.value, "role_label": ROLE_LABELS[m.role],
                               "department": {"id": m.department.id, "name": m.department.name} if m.department else None,
                               "permissions": sorted(permissions_for(m.role, False, m.features)),
                               "protection": protection.effective(user, m, m.company),
                               "agreement_pending": agreement.pending_for(db, m.company, user, m)})
    return {
        "user": {**ser.user_brief(user), "phone": user.phone, "bio": user.bio, "timezone": user.timezone,
                 "is_super_admin": user.is_super_admin, "totp_enabled": user.totp_enabled, "created_at": user.created_at},
        "workspaces": workspaces,
        "theme": theme.current(db),
    }


def ban_message(user: User) -> str:
    msg = "This account has been banned by the administrator."
    return f"{msg} Reason: {user.banned_reason}" if user.banned_reason else msg


def _reject_banned(db: Session, user: User, request: Request) -> None:
    """Only called after the password checked out, so the message reveals nothing to strangers."""
    if user.is_banned:
        audit.record(db, "auth.login_banned", actor_id=user.id, entity_type="user", entity_id=user.id, ip=_ip(request))
        db.commit()
        raise HTTPException(403, ban_message(user))


def _issue(db: Session, user: User, request: Request) -> dict:
    user.failed_logins = 0
    user.locked_until = None
    user.last_login_at = utcnow()
    audit.record(db, "auth.login", actor_id=user.id, entity_type="user", entity_id=user.id, ip=_ip(request))
    db.commit()
    return {"access_token": create_token(user.id, user.token_version), "token_type": "bearer", **session_payload(db, user)}


@router.post("/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    generic = HTTPException(401, "Invalid email or password")
    if not user or not user.is_active:
        verify_password(body.password, "$2b$12$" + "x" * 53)  # equalise timing
        raise generic
    if user.locked_until and user.locked_until > utcnow():
        raise HTTPException(429, "Too many failed attempts. Try again in a few minutes.")
    if not verify_password(body.password, user.password_hash):
        user.failed_logins += 1
        if user.failed_logins >= MAX_FAILED:
            user.locked_until = utcnow() + timedelta(minutes=LOCK_MINUTES)
            user.failed_logins = 0
        audit.record(db, "auth.login_failed", actor_id=user.id, entity_type="user", entity_id=user.id, ip=_ip(request))
        db.commit()
        raise generic
    _reject_banned(db, user, request)
    if user.totp_enabled:
        return {"two_factor_required": True, "challenge_token": create_token(user.id, user.token_version, "2fa", minutes=5)}
    return _issue(db, user, request)


@router.post("/login/2fa")
def login_2fa(body: TwoFactorIn, request: Request, db: Session = Depends(get_db)):
    data = decode_token(body.challenge_token, "2fa")
    user = db.get(User, int(data["sub"])) if data else None
    if not user or not user.is_active or user.token_version != data.get("tv"):
        raise HTTPException(401, "Your sign-in session expired. Please sign in again.")
    _reject_banned(db, user, request)
    if not verify_totp(user.totp_secret, body.code):
        audit.record(db, "auth.2fa_failed", actor_id=user.id, ip=_ip(request))
        db.commit()
        raise HTTPException(401, "Invalid authentication code")
    return _issue(db, user, request)


@router.get("/me")
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return session_payload(db, user)


@router.post("/me/avatar")
def upload_avatar(file: UploadFile = File(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    data = avatar.process(file)
    old = user.avatar_key
    user.avatar_key = avatar.save(data)
    audit.record(db, "user.avatar_updated", actor_id=user.id, entity_type="user", entity_id=user.id)
    db.commit()
    avatar.delete(old)
    return session_payload(db, user)


@router.delete("/me/avatar")
def remove_avatar(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    old = user.avatar_key
    user.avatar_key = None
    audit.record(db, "user.avatar_removed", actor_id=user.id, entity_type="user", entity_id=user.id)
    db.commit()
    avatar.delete(old)
    return session_payload(db, user)


@router.patch("/me")
def update_me(body: ProfileUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(user, k, v)
    audit.record(db, "user.profile_updated", actor_id=user.id, entity_type="user", entity_id=user.id)
    db.commit()
    return session_payload(db, user)


@router.post("/change-password")
def change_password(body: PasswordChangeIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(400, "Current password is incorrect")
    _strong(body.new_password)
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1  # sign out other sessions
    audit.record(db, "auth.password_changed", actor_id=user.id, entity_type="user", entity_id=user.id, ip=_ip(request))
    db.commit()
    return {"access_token": create_token(user.id, user.token_version), "token_type": "bearer"}


@router.post("/logout-all")
def logout_all(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    user.token_version += 1
    db.commit()
    return {"ok": True}


@router.post("/forgot-password")
def forgot_password(body: ForgotIn, request: Request, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(func.lower(User.email) == body.email.lower()))
    if user and user.is_active:
        raw, hashed = new_opaque_token()
        db.add(PasswordResetToken(user_id=user.id, token_hash=hashed, expires_at=utcnow() + timedelta(hours=1)))
        link = f"{integrations.public_url()}/reset-password?token={raw}"
        enqueue_email(db, None, user, "password_reset", {"link": link})
        audit.record(db, "auth.password_reset_requested", actor_id=user.id, ip=_ip(request))
        db.commit()
    # Always the same response to avoid account enumeration.
    return {"ok": True, "message": "If that email is registered, a reset link has been sent."}


@router.post("/reset-password")
def reset_password(body: ResetIn, request: Request, db: Session = Depends(get_db)):
    row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_opaque(body.token)))
    if not row or row.used_at or row.expires_at < utcnow():
        raise HTTPException(400, "This reset link is invalid or has expired")
    _strong(body.new_password)
    user = db.get(User, row.user_id)
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1
    user.failed_logins = 0
    user.locked_until = None
    row.used_at = utcnow()
    audit.record(db, "auth.password_reset", actor_id=user.id, ip=_ip(request))
    db.commit()
    return {"ok": True}


@router.get("/invitations/{token}")
def invitation_info(token: str, db: Session = Depends(get_db)):
    inv = db.scalar(select(Invitation).where(Invitation.token_hash == hash_opaque(token)))
    if not inv or inv.accepted_at or inv.revoked_at or inv.expires_at < utcnow():
        raise HTTPException(404, "This invitation is invalid or has expired")
    company = db.get(Company, inv.company_id)
    existing = db.scalar(select(User).where(func.lower(User.email) == inv.email.lower()))
    return {"email": inv.email, "full_name": inv.full_name, "role": inv.role.value, "role_label": ROLE_LABELS[inv.role],
            "company": ser.company(company), "existing_account": existing is not None}


@router.post("/invitations/accept")
def accept_invitation(body: AcceptInviteIn, request: Request, db: Session = Depends(get_db)):
    inv = db.scalar(select(Invitation).where(Invitation.token_hash == hash_opaque(body.token)))
    if not inv or inv.accepted_at or inv.revoked_at or inv.expires_at < utcnow():
        raise HTTPException(400, "This invitation is invalid or has expired")
    user = db.scalar(select(User).where(func.lower(User.email) == inv.email.lower()))
    if user:
        if not verify_password(body.password, user.password_hash):
            raise HTTPException(400, "You already have an account — enter your existing password to accept.")
    else:
        _strong(body.password)
        user = User(email=inv.email.lower(), full_name=body.full_name, password_hash=hash_password(body.password))
        db.add(user)
        db.flush()
    m = db.scalar(select(Membership).where(Membership.user_id == user.id, Membership.company_id == inv.company_id))
    if m:
        m.role, m.department_id, m.is_active = inv.role, inv.department_id, True
    else:
        db.add(Membership(user_id=user.id, company_id=inv.company_id, role=inv.role, department_id=inv.department_id))
    inv.accepted_at = utcnow()
    audit.record(db, "invitation.accepted", actor_id=user.id, company_id=inv.company_id, entity_type="invitation", entity_id=inv.id, ip=_ip(request))
    db.flush()
    return _issue(db, user, request)


# ---------------------------------------------------------------- two-factor
@router.post("/2fa/setup")
def totp_setup(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.totp_enabled:
        raise HTTPException(400, "Two-factor authentication is already enabled")
    user.totp_secret = new_totp_secret()
    db.commit()
    return {"secret": user.totp_secret, "otpauth_uri": totp_uri(user.totp_secret, user.email, get_settings().app_name)}


@router.post("/2fa/enable")
def totp_enable(body: TotpVerifyIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not verify_totp(user.totp_secret, body.code):
        raise HTTPException(400, "Invalid code — check your authenticator app's clock and try again")
    user.totp_enabled = True
    audit.record(db, "auth.2fa_enabled", actor_id=user.id, ip=_ip(request))
    db.commit()
    return {"ok": True}


@router.post("/2fa/disable")
def totp_disable(body: TotpVerifyIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not user.totp_enabled or not verify_totp(user.totp_secret, body.code):
        raise HTTPException(400, "Invalid code")
    user.totp_enabled = False
    user.totp_secret = None
    audit.record(db, "auth.2fa_disabled", actor_id=user.id, ip=_ip(request))
    db.commit()
    return {"ok": True}
