"""prospect needs and saved automatic lead searches

Revision ID: b8d0f2a4c6e3
Revises: a7c9e1b3d5f2
"""
import sqlalchemy as sa
from alembic import op

revision = "b8d0f2a4c6e3"
down_revision = "a7c9e1b3d5f2"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("prospects") as b:
        b.add_column(sa.Column("need", sa.String(20)))
    op.create_table(
        "lead_searches",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="CASCADE"), nullable=False, index=True),
        sa.Column("need", sa.String(20), nullable=False, server_default="website"),
        sa.Column("category", sa.String(100), nullable=False),
        sa.Column("location", sa.String(100)),
        sa.Column("count", sa.Integer(), nullable=False, server_default="10"),
        sa.Column("days", sa.String(7), nullable=False, server_default="01234"),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("rotation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_run_at", sa.DateTime()),
        sa.Column("last_location", sa.String(100)),
        sa.Column("last_added", sa.Integer()),
        sa.Column("last_error", sa.String(300)),
        sa.Column("total_added", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )


def downgrade():
    op.drop_table("lead_searches")
    with op.batch_alter_table("prospects") as b:
        b.drop_column("need")
