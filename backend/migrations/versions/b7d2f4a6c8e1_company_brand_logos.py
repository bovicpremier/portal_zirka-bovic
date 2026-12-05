"""brand logos and colours for the ZIRKA and BOVIC workspaces

Only fills in what is still at the original defaults, so branding an admin
already customised in Settings is left alone.

Revision ID: b7d2f4a6c8e1
Revises: a3c5e7f9b2d4
Create Date: 2026-12-05 12:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b7d2f4a6c8e1'
down_revision: Union[str, Sequence[str], None] = 'a3c5e7f9b2d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# slug: (old defaults, new branding)
BRANDS = {
    "zirka": ({"primary_color": "#0E3B43", "accent_color": "#2BB3A3", "tagline": "Digital solutions that move business forward"},
              {"primary_color": "#0A2C1F", "accent_color": "#B87333", "tagline": "Digital solutions that move business forward",
               "logo_url": "/logos/zirka-mark.png"}),
    "bovic": ({"primary_color": "#2A1B3D", "accent_color": "#E4572E", "tagline": "Creative production & growth"},
              {"primary_color": "#172A54", "accent_color": "#D92F78", "tagline": "Premier cleaning & painting solutions",
               "logo_url": "/logos/bovic-mark.png"}),
}

companies = sa.table("companies", sa.column("slug", sa.String), sa.column("logo_url", sa.String),
                     sa.column("primary_color", sa.String), sa.column("accent_color", sa.String), sa.column("tagline", sa.String))


def _apply(direction: str) -> None:
    conn = op.get_bind()
    for slug, (old, new) in BRANDS.items():
        src, dst = (old, new) if direction == "up" else (new, old)
        for field in ("primary_color", "accent_color", "tagline"):
            conn.execute(companies.update()
                         .where(companies.c.slug == slug, sa.func.upper(companies.c[field]) == src[field].upper())
                         .values({field: dst[field]}))
        if direction == "up":
            conn.execute(companies.update().where(companies.c.slug == slug, companies.c.logo_url.is_(None))
                         .values(logo_url=new["logo_url"]))
        else:
            conn.execute(companies.update().where(companies.c.slug == slug, companies.c.logo_url == new["logo_url"])
                         .values(logo_url=None))


def upgrade() -> None:
    _apply("up")


def downgrade() -> None:
    _apply("down")
