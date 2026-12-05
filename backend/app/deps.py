from dataclasses import dataclass, field

from fastapi import Depends, HTTPException, Path, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import Company, Membership, Role, User
from .permissions import MANAGEMENT_ROLES, permissions_for
from .security import decode_token
from .services.agreement import pending_for as agreement_pending_for

bearer = HTTPBearer(auto_error=False)


def user_from_token(db: Session, token: str | None) -> User | None:
    if not token:
        return None
    data = decode_token(token)
    if not data:
        return None
    user = db.get(User, int(data["sub"]))
    if not user or not user.is_active or user.is_banned or user.token_version != data.get("tv"):
        return None
    return user


def get_current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    user = user_from_token(db, creds.credentials if creds else None)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    return user


def require_super_admin(user: User = Depends(get_current_user)) -> User:
    if not user.is_super_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Super administrator access required")
    return user


@dataclass
class CompanyContext:
    """Resolved tenant scope for a request. Every company-scoped route depends
    on this, which guarantees the caller is a member (or super admin)."""

    db: Session
    user: User
    company: Company
    membership: Membership | None
    permissions: set[str] = field(default_factory=set)
    ip: str | None = None

    @property
    def company_id(self) -> int:
        return self.company.id

    @property
    def role(self) -> Role | None:
        return self.membership.role if self.membership else None

    @property
    def is_management(self) -> bool:
        return self.user.is_super_admin or (self.role in MANAGEMENT_ROLES)

    def can(self, perm: str) -> bool:
        return perm in self.permissions

    def require(self, perm: str) -> None:
        if perm not in self.permissions:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Missing permission: {perm}")

    def get_owned(self, model, obj_id: int, label: str = "Resource"):
        """Fetch a company-scoped row, 404 if it belongs to another company."""
        obj = self.db.get(model, obj_id)
        if obj is None or getattr(obj, "company_id", None) != self.company.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"{label} not found")
        return obj


def get_company_context(
    request: Request,
    company_id: int = Path(..., ge=1),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CompanyContext:
    company = db.get(Company, company_id)
    if not company or not company.is_active and not user.is_super_admin:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found")
    membership = db.scalar(
        select(Membership).where(
            Membership.user_id == user.id, Membership.company_id == company_id, Membership.is_active.is_(True)
        )
    )
    if not membership and not user.is_super_admin:
        # Do not reveal whether the company exists to outsiders.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Company not found")
    perms = permissions_for(membership.role if membership else None, user.is_super_admin, membership.features if membership else None)
    ip = request.client.host if request.client else None
    # Until a required work agreement is signed, only the agreement endpoints are open.
    if not request.url.path.startswith(f"/api/companies/{company_id}/agreement"):
        if agreement_pending_for(db, company, user, membership):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Please read and sign the work agreement first")
    return CompanyContext(db=db, user=user, company=company, membership=membership, permissions=perms, ip=ip)


def require_perm(perm: str):
    def checker(ctx: CompanyContext = Depends(get_company_context)) -> CompanyContext:
        ctx.require(perm)
        return ctx

    return checker
