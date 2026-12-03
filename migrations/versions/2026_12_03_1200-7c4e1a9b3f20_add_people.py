"""add people

follows: who follows whom (pending until the other person accepts). hidden_attendance: events a user is going to but
keeps off their followers' view. Row-level security on with no policies, like every other table.

Revision ID: 7c4e1a9b3f20
Revises: d5eed602ff4f
Create Date: 2026-12-03 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '7c4e1a9b3f20'
down_revision: Union[str, Sequence[str], None] = 'd5eed602ff4f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('follows',
    sa.Column('follower_id', postgresql.UUID(as_uuid=False), nullable=False),
    sa.Column('followee_id', postgresql.UUID(as_uuid=False), nullable=False),
    sa.Column('status', sa.Text(), nullable=False),
    sa.Column('at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['followee_id'], ['profiles.user_id'], name=op.f('fk_follows_followee_id_profiles'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['follower_id'], ['profiles.user_id'], name=op.f('fk_follows_follower_id_profiles'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('follower_id', 'followee_id', name=op.f('pk_follows'))
    )
    op.create_index('ix_follows_followee', 'follows', ['followee_id'], unique=False)
    op.create_table('hidden_attendance',
    sa.Column('user_id', postgresql.UUID(as_uuid=False), nullable=False),
    sa.Column('event_id', sa.Text(), nullable=False),
    sa.Column('at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['profiles.user_id'], name=op.f('fk_hidden_attendance_user_id_profiles'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('user_id', 'event_id', name=op.f('pk_hidden_attendance'))
    )
    op.execute('ALTER TABLE follows ENABLE ROW LEVEL SECURITY')
    op.execute('ALTER TABLE hidden_attendance ENABLE ROW LEVEL SECURITY')


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('hidden_attendance')
    op.drop_index('ix_follows_followee', table_name='follows')
    op.drop_table('follows')
