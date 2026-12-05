"""morning email drafts, website mockups, and won prospects linked to their client and project

Revision ID: e3a5c7e9b1d4
Revises: d1f3a5c7e9b2
"""
import sqlalchemy as sa
from alembic import op

revision = "e3a5c7e9b1d4"
down_revision = "d1f3a5c7e9b2"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("prospects") as b:
        b.add_column(sa.Column("mockup_token", sa.String(40)))
        b.add_column(sa.Column("mockup_html", sa.Text()))
        b.add_column(sa.Column("mockup_at", sa.DateTime()))
        b.add_column(sa.Column("mockup_views", sa.Integer(), nullable=False, server_default="0"))
        b.add_column(sa.Column("mockup_viewed_at", sa.DateTime()))
        b.add_column(sa.Column("client_id", sa.Integer(), sa.ForeignKey("clients.id", name="fk_prospects_client", ondelete="SET NULL")))
        b.add_column(sa.Column("project_id", sa.Integer(), sa.ForeignKey("projects.id", name="fk_prospects_project", ondelete="SET NULL")))
        b.create_index("ix_prospects_mockup_token", ["mockup_token"], unique=True)
    op.create_table(
        "outreach_drafts",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("prospect_id", sa.Integer(), sa.ForeignKey("prospects.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("kind", sa.String(20), nullable=False, server_default="first"),
        sa.Column("subject", sa.String(200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("written_by", sa.String(20)),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )


def downgrade():
    op.drop_table("outreach_drafts")
    with op.batch_alter_table("prospects") as b:
        b.drop_index("ix_prospects_mockup_token")
        for c in ("project_id", "client_id", "mockup_viewed_at", "mockup_views", "mockup_at", "mockup_html", "mockup_token"):
            b.drop_column(c)
