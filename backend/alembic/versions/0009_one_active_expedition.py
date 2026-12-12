"""Allow one active expedition per user, enforced by the database

Two simultaneous starts could both pass the service's "already under way?"
check and leave a user with two active expeditions. Any such duplicates are
resolved first: the newest active one (the one the dashboard shows) is kept
and older ones are marked abandoned, then a partial unique index stops it
happening again.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-16

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0009"
down_revision: Union[str, None] = "0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Same order as latest_expedition: newest started_at, then highest id.
    op.execute(
        """
        UPDATE expeditions
        SET status = 'abandoned', completed_at = CURRENT_TIMESTAMP
        WHERE status = 'active'
          AND id <> (
            SELECT newest.id FROM expeditions AS newest
            WHERE newest.user_id = expeditions.user_id AND newest.status = 'active'
            ORDER BY newest.started_at DESC, newest.id DESC
            LIMIT 1
          )
        """
    )
    op.create_index(
        "uq_expeditions_one_active",
        "expeditions",
        ["user_id"],
        unique=True,
        sqlite_where=sa.text("status = 'active'"),
        postgresql_where=sa.text("status = 'active'"),
    )


def downgrade() -> None:
    # Expeditions abandoned by the upgrade stay abandoned: which ones they
    # were isn't recorded, and reviving them would recreate the bug.
    op.drop_index("uq_expeditions_one_active", table_name="expeditions")
