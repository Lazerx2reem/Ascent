"""Add a training focus to users

What the athlete said they want to improve, as plan-generator focus keys.
It seeds their first training block before the logbook has any history.

Revision ID: 0007
Revises: 0006
Create Date: 2026-10-13

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007"
down_revision: Union[str, None] = "0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("training_focus", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "training_focus")
