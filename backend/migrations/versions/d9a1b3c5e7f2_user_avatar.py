"""user profile photo

Revision ID: d9a1b3c5e7f2
Revises: c4e8a1d3f5b7
"""
import sqlalchemy as sa
from alembic import op

revision = "d9a1b3c5e7f2"
down_revision = "c4e8a1d3f5b7"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users") as b:
        b.add_column(sa.Column("avatar_key", sa.String(255), nullable=True))
        b.create_index("ix_users_avatar_key", ["avatar_key"])


def downgrade():
    with op.batch_alter_table("users") as b:
        b.drop_index("ix_users_avatar_key")
        b.drop_column("avatar_key")
