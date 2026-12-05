"""portal protection settings and user bans

Revision ID: a3c5e7f9b2d4
Revises: f8b90656978b
Create Date: 2026-12-05 11:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a3c5e7f9b2d4'
down_revision: Union[str, Sequence[str], None] = 'f8b90656978b'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('companies') as batch:
        batch.add_column(sa.Column('protection', sa.JSON(), nullable=True))
    with op.batch_alter_table('users') as batch:
        batch.add_column(sa.Column('banned_at', sa.DateTime(), nullable=True))
        batch.add_column(sa.Column('banned_reason', sa.String(length=500), nullable=True))
        batch.add_column(sa.Column('banned_by_id', sa.Integer(), nullable=True))
        batch.create_foreign_key('fk_users_banned_by_id_users', 'users', ['banned_by_id'], ['id'], ondelete='SET NULL')


def downgrade() -> None:
    with op.batch_alter_table('users') as batch:
        batch.drop_constraint('fk_users_banned_by_id_users', type_='foreignkey')
        batch.drop_column('banned_by_id')
        batch.drop_column('banned_reason')
        batch.drop_column('banned_at')
    with op.batch_alter_table('companies') as batch:
        batch.drop_column('protection')
