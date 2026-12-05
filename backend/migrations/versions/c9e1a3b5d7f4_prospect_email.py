"""sending sales emails to prospects: opt-outs and outbox reply-to / unsubscribe

Revision ID: c9e1a3b5d7f4
Revises: b8d0f2a4c6e3
"""
import sqlalchemy as sa
from alembic import op

revision = "c9e1a3b5d7f4"
down_revision = "b8d0f2a4c6e3"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("prospects") as b:
        b.add_column(sa.Column("email_opt_out", sa.Boolean(), nullable=False, server_default=sa.false()))
        b.add_column(sa.Column("opted_out_at", sa.DateTime()))
    with op.batch_alter_table("email_outbox") as b:
        b.add_column(sa.Column("text", sa.Text()))
        b.add_column(sa.Column("reply_to", sa.String(255)))
        b.add_column(sa.Column("unsubscribe_url", sa.String(500)))


def downgrade():
    with op.batch_alter_table("email_outbox") as b:
        b.drop_column("unsubscribe_url")
        b.drop_column("reply_to")
        b.drop_column("text")
    with op.batch_alter_table("prospects") as b:
        b.drop_column("opted_out_at")
        b.drop_column("email_opt_out")
