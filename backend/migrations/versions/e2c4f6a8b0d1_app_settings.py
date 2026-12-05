"""site-wide settings (seasonal theme)

Revision ID: e2c4f6a8b0d1
Revises: d9a1b3c5e7f2
"""
import sqlalchemy as sa
from alembic import op

revision = "e2c4f6a8b0d1"
down_revision = "d9a1b3c5e7f2"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("value", sa.JSON(), nullable=False),
        sa.Column("updated_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade():
    op.drop_table("app_settings")
