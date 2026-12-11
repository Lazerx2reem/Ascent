"""Turning the athlete's data into a stored training plan.

The router used to do this inline. It moved here once expeditions needed to
generate a block for each stage: both callers detect weaknesses, build a plan
led by what the athlete asked to work on, and freeze the result.

Nothing here commits — callers decide the transaction, so an expedition can
create a plan and attach it to a stage atomically.
"""
from __future__ import annotations

from dataclasses import asdict

from sqlalchemy.orm import Session

from ..models import TrainingPlan, User
from .plan import build_plan
from .snapshot import build_snapshot
from .weaknesses import detect_weaknesses

TITLE_LENGTH = 120


def default_title(weeks: int, focus_areas: list[str]) -> str:
    focus = ", ".join(area.lower() for area in focus_areas)
    return f"{weeks}-week block — {focus}"[:TITLE_LENGTH]


def create_plan_for_user(
    user: User,
    db: Session,
    *,
    weeks: int,
    days_per_week: int,
    title: str | None = None,
) -> TrainingPlan:
    """Generate a plan from the athlete's current weaknesses and add it to the session.

    The weaknesses are frozen into the row alongside the plan: regenerating the
    reasoning later, from a logbook that has since moved on, would quietly
    change what the plan was for. The athlete's stated training focus leads
    the block, which is what makes a first plan possible on an empty logbook.
    """
    report = detect_weaknesses(build_snapshot(user, db))
    draft = build_plan(
        report.weaknesses,
        weeks=weeks,
        days_per_week=days_per_week,
        preferred_focus=user.training_focus or None,
    )
    plan = TrainingPlan(
        user_id=user.id,
        title=(title or default_title(draft.weeks, draft.focus_areas))[:TITLE_LENGTH],
        weeks=draft.weeks,
        days_per_week=draft.days_per_week,
        summary=draft.summary,
        focus_areas=draft.focus_areas,
        cautions=draft.cautions,
        sessions=[asdict(s) for s in draft.sessions],
        weaknesses=[asdict(w) for w in report.weaknesses],
    )
    db.add(plan)
    db.flush()
    return plan
