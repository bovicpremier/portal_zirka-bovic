"""sales features an admin grants per person; existing managers keep what they had

Revision ID: d1f3a5c7e9b2
Revises: c9e1a3b5d7f4
"""
import sqlalchemy as sa
from alembic import op

revision = "d1f3a5c7e9b2"
down_revision = "c9e1a3b5d7f4"
branch_labels = None
depends_on = None

ALL = '["sales.ai", "sales.email", "sales.report", "sales.use"]'


def upgrade():
    with op.batch_alter_table("memberships") as b:
        b.add_column(sa.Column("features", sa.JSON()))
    # managers already used Prospects; the admin can take any of it away under Prospects → Access
    op.execute(f"UPDATE memberships SET features = '{ALL}' WHERE role = 'manager'")


def downgrade():
    with op.batch_alter_table("memberships") as b:
        b.drop_column("features")
