"""no automatic sign-ups

Eventos no longer signs anyone up: you RSVP on the event's page yourself. Sign-ups recorded by the old dry-run mode
were never sent to the platform, so "Going" there (and in followers' view) wasn't true: they become "needs_action"
(interested, RSVP not finished); the card links to the event's page. Agent "held" spots: dry-run ones the same way;
live ones were really registered on Luma, so they become "confirmed".

Revision ID: a3f8c2d1e5b7
Revises: 7c4e1a9b3f20
Create Date: 2026-12-04 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'a3f8c2d1e5b7'
down_revision: Union[str, Sequence[str], None] = '7c4e1a9b3f20'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Fake (dry-run) sign-ups and held spots → interested, RSVP not finished."""
    op.execute("UPDATE signups SET status = 'confirmed' WHERE status = 'held' AND NOT simulated")
    op.execute("""
        UPDATE signups SET status = 'needs_action', simulated = false, note = 'RSVP on the event''s page.'
        WHERE simulated AND status IN ('held', 'confirmed')
    """)


def downgrade() -> None:
    """Nothing to undo: which rows were fake isn't kept."""
