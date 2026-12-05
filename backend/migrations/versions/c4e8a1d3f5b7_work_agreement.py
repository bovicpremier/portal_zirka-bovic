"""company work agreement and signatures

Revision ID: c4e8a1d3f5b7
Revises: b7d2f4a6c8e1
Create Date: 2026-12-05 13:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'c4e8a1d3f5b7'
down_revision: Union[str, Sequence[str], None] = 'b7d2f4a6c8e1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('companies') as batch:
        batch.add_column(sa.Column('agreement', sa.JSON(), nullable=True))
    op.create_table(
        'agreement_acceptances',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('company_id', sa.Integer(), sa.ForeignKey('companies.id', ondelete='CASCADE'), nullable=False),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('version', sa.Integer(), nullable=False),
        sa.Column('signature', sa.String(length=150), nullable=False),
        sa.Column('ip_address', sa.String(length=64), nullable=True),
        sa.Column('accepted_at', sa.DateTime(), nullable=False),
        sa.UniqueConstraint('company_id', 'user_id', 'version'),
    )
    op.create_index('ix_agreement_acceptances_company_id', 'agreement_acceptances', ['company_id'])
    op.create_index('ix_agreement_acceptances_user_id', 'agreement_acceptances', ['user_id'])


def downgrade() -> None:
    op.drop_index('ix_agreement_acceptances_user_id', table_name='agreement_acceptances')
    op.drop_index('ix_agreement_acceptances_company_id', table_name='agreement_acceptances')
    op.drop_table('agreement_acceptances')
    with op.batch_alter_table('companies') as batch:
        batch.drop_column('agreement')
