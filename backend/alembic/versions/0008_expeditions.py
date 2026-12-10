"""Add expeditions, their stages, and plan slots on training sessions

An expedition is a sequence of training-block stages on a real mountain. A
session logged from a plan records which planned slot it fulfils, which is how
a stage knows it is complete.

Revision ID: 0008
Revises: 0007
Create Date: 2026-10-13

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0008"
down_revision: Union[str, None] = "0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "expeditions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("mountain_key", sa.String(40), nullable=False),
        sa.Column("status", sa.String(12), nullable=False, server_default="active"),
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
    )
    op.create_index("ix_expeditions_user_id", "expeditions", ["user_id"])

    op.create_table(
        "expedition_stages",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "expedition_id",
            sa.Integer(),
            sa.ForeignKey("expeditions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("stage_index", sa.Integer(), nullable=False),
        sa.Column(
            "plan_id",
            sa.Integer(),
            sa.ForeignKey("training_plans.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
    )
    op.create_index("ix_expedition_stages_expedition_id", "expedition_stages", ["expedition_id"])
    op.create_index("ix_expedition_stages_plan_id", "expedition_stages", ["plan_id"])
    op.create_index(
        "uq_expedition_stages_expedition_stage",
        "expedition_stages",
        ["expedition_id", "stage_index"],
        unique=True,
    )

    # Batch mode: SQLite cannot add a constraint to an existing table, so it
    # rebuilds the table instead; Postgres gets plain ALTERs either way.
    with op.batch_alter_table("training_sessions") as batch:
        batch.add_column(sa.Column("plan_id", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("plan_week", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("plan_day", sa.Integer(), nullable=True))
        batch.create_foreign_key(
            "fk_training_sessions_plan_id",
            "training_plans",
            ["plan_id"],
            ["id"],
            ondelete="SET NULL",
        )
    op.create_index("ix_training_sessions_plan_id", "training_sessions", ["plan_id"])
    # NULLs are distinct in a unique index, so unlinked sessions never collide.
    op.create_index(
        "uq_training_sessions_plan_slot",
        "training_sessions",
        ["plan_id", "plan_week", "plan_day"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_training_sessions_plan_slot", table_name="training_sessions")
    op.drop_index("ix_training_sessions_plan_id", table_name="training_sessions")
    with op.batch_alter_table("training_sessions") as batch:
        batch.drop_constraint("fk_training_sessions_plan_id", type_="foreignkey")
        batch.drop_column("plan_day")
        batch.drop_column("plan_week")
        batch.drop_column("plan_id")

    op.drop_index("uq_expedition_stages_expedition_stage", table_name="expedition_stages")
    op.drop_index("ix_expedition_stages_plan_id", table_name="expedition_stages")
    op.drop_index("ix_expedition_stages_expedition_id", table_name="expedition_stages")
    op.drop_table("expedition_stages")
    op.drop_index("ix_expeditions_user_id", table_name="expeditions")
    op.drop_table("expeditions")
