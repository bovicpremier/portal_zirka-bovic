"""Initial setup: creates the ZIRKA and BOVIC workspaces (with default
departments and email templates) and the first super administrator.

Usage:
    python -m app.bootstrap --email you@example.com --name "Your Name"
(the password is prompted for, or read from BOOTSTRAP_ADMIN_PASSWORD)
"""
import argparse
import getpass
import os
import sys

from sqlalchemy import func, select

from .config import get_settings
from .db import SessionLocal
from .models import Company, User
from .security import hash_password, validate_password_strength
from .services import audit
from .services.bootstrap import COMPANIES, seed_company_defaults


def ensure_companies(db) -> list[Company]:
    out = []
    for spec in COMPANIES:
        c = db.scalar(select(Company).where(Company.slug == spec["slug"]))
        if not c:
            c = Company(**spec)
            db.add(c)
            db.flush()
            print(f"  created workspace: {c.name}")
        seed_company_defaults(db, c)
        out.append(c)
    return out


def main() -> int:
    s = get_settings()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--email", default=s.bootstrap_admin_email)
    p.add_argument("--name", default="Super Administrator")
    args = p.parse_args()

    with SessionLocal() as db:
        ensure_companies(db)
        if not args.email:
            db.commit()
            print("Workspaces ready. Pass --email to create the super administrator.")
            return 0
        user = db.scalar(select(User).where(func.lower(User.email) == args.email.lower()))
        if user:
            user.is_super_admin = True
            print(f"  {user.email} is now a super administrator")
        else:
            password = s.bootstrap_admin_password or os.environ.get("BOOTSTRAP_ADMIN_PASSWORD") or getpass.getpass("Password: ")
            try:
                validate_password_strength(password)
            except ValueError as e:
                print(e)
                return 1
            user = User(email=args.email.lower(), full_name=args.name, password_hash=hash_password(password), is_super_admin=True)
            db.add(user)
            db.flush()
            print(f"  created super administrator: {user.email}")
        audit.record(db, "system.bootstrap", actor_id=user.id, summary="Bootstrap run")
        db.commit()
    return 0


if __name__ == "__main__":
    sys.exit(main())
