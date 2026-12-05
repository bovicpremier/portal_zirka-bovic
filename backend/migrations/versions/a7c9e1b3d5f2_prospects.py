"""prospects: local businesses we pitch, and their activity log

Revision ID: a7c9e1b3d5f2
Revises: f1a3c5e7d9b2
"""
import sqlalchemy as sa
from alembic import op

revision = "a7c9e1b3d5f2"
down_revision = "f1a3c5e7d9b2"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "prospects",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("category", sa.String(100)),
        sa.Column("area", sa.String(100)),
        sa.Column("address", sa.String(300)),
        sa.Column("contact_name", sa.String(150)),
        sa.Column("phone", sa.String(50)),
        sa.Column("email", sa.String(200)),
        sa.Column("website", sa.String(500)),
        sa.Column("instagram", sa.String(300)),
        sa.Column("facebook", sa.String(300)),
        sa.Column("maps_url", sa.String(800)),
        sa.Column("has_website", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("has_social", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("rating", sa.Float()),
        sa.Column("reviews", sa.Integer()),
        sa.Column("source", sa.String(50)),
        sa.Column("stage", sa.String(20), nullable=False, server_default="found", index=True),
        sa.Column("value", sa.Integer()),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), index=True),
        sa.Column("next_follow_up", sa.Date(), index=True),
        sa.Column("last_contacted_at", sa.DateTime()),
        sa.Column("notes", sa.Text()),
        sa.Column("lost_reason", sa.String(300)),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_table(
        "prospect_activities",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("prospect_id", sa.Integer(), sa.ForeignKey("prospects.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), index=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("stage", sa.String(20)),
        sa.Column("note", sa.Text()),
        sa.Column("created_at", sa.DateTime(), nullable=False, index=True),
    )


def downgrade():
    op.drop_table("prospect_activities")
    op.drop_table("prospects")
