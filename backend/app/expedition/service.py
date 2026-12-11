"""Expeditions: how a logbook turns into progress up a mountain.

Nothing here is stored that could disagree with the logbook. A stage's plan
knows which slots exist; the sessions logged against those slots say which are
done; everything else — the climber's position, which camp is reached, whether
the summit has been made — is derived from that on every read. The only
cached facts are ``completed_at`` timestamps, kept so the timeline can order
events, and ``sync_stage_for_plan`` is the single place that sets or clears
them.

Errors are raised as ``ExpeditionError`` and translated to HTTP by the app so
the routers stay thin.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone

from sqlalchemy import delete, exists, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import Expedition, ExpeditionStage, TrainingPlan, TrainingSession, User
from ..schemas import (
    ExpeditionOut,
    ExpeditionProgressOut,
    ExpeditionStageOut,
    ExpeditionSummaryOut,
    LoggedSlotOut,
    MountainOut,
    NextSlotOut,
    PlanProgressOut,
    PlanStageOut,
    PositionOut,
    StagePlanOut,
    TrainingPlanDetailOut,
    TrainingPlanOut,
)
from ..training.service import create_plan_for_user
from .registry import Mountain, get_mountain

ACTIVE = "active"
SUMMITED = "summited"
ABANDONED = "abandoned"

ALREADY_UNDER_WAY = "You already have an expedition under way — finish or abandon it first."


class ExpeditionError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ---------- Lookups ----------


def latest_expedition(user: User, db: Session) -> Expedition | None:
    """The newest expedition of any status — what the dashboard branches on."""
    return db.scalar(
        select(Expedition)
        .where(Expedition.user_id == user.id)
        .order_by(Expedition.started_at.desc(), Expedition.id.desc())
        .limit(1)
    )


def active_expedition(user: User, db: Session) -> Expedition | None:
    # Ordered like latest_expedition so the two can never pick different rows.
    return db.scalar(
        select(Expedition)
        .where(Expedition.user_id == user.id, Expedition.status == ACTIVE)
        .order_by(Expedition.started_at.desc(), Expedition.id.desc())
        .limit(1)
    )


def _mountain_for(expedition: Expedition) -> Mountain:
    mountain = get_mountain(expedition.mountain_key)
    if mountain is None:
        # The registry is code, so this is a deploy mistake, not user error.
        raise ExpeditionError(500, f"Mountain {expedition.mountain_key!r} is no longer in the registry")
    return mountain


def _current_stage(expedition: Expedition) -> ExpeditionStage | None:
    """The first stage not yet complete, or None once everything is."""
    return next((s for s in expedition.stages if s.completed_at is None), None)


def stage_for_plan(plan_id: int, db: Session) -> ExpeditionStage | None:
    return db.scalar(select(ExpeditionStage).where(ExpeditionStage.plan_id == plan_id))


# ---------- Plan progress (derived from linked sessions) ----------


@dataclass(frozen=True)
class PlanProgress:
    total: int
    logged: int
    # (week, day) -> the session that logged it
    by_slot: dict[tuple[int, int], TrainingSession]
    next_slot: NextSlotOut | None

    @property
    def fraction(self) -> float:
        return self.logged / self.total if self.total else 0.0

    @property
    def complete(self) -> bool:
        return self.total > 0 and self.logged == self.total


def plan_progress(plan: TrainingPlan, db: Session) -> PlanProgress:
    """Count the plan's slots that have a session logged against them.

    The denominator is the plan's own session list, never weeks × days: the
    recovery override can cap a block at fewer days than were asked for.
    """
    sessions = db.scalars(select(TrainingSession).where(TrainingSession.plan_id == plan.id))
    by_slot = {
        (s.plan_week, s.plan_day): s
        for s in sessions
        if s.plan_week is not None and s.plan_day is not None
    }
    ordered = sorted(plan.sessions, key=lambda s: (s["week"], s["day"]))
    planned = {(s["week"], s["day"]) for s in ordered}
    next_slot = next(
        (
            NextSlotOut(week=s["week"], day=s["day"], title=s["title"])
            for s in ordered
            if (s["week"], s["day"]) not in by_slot
        ),
        None,
    )
    return PlanProgress(
        total=len(planned),
        logged=len(planned & by_slot.keys()),
        by_slot=by_slot,
        next_slot=next_slot,
    )


def validate_slot(user: User, db: Session, plan_id: int, week: int, day: int) -> TrainingPlan:
    """The plan is the user's, has that slot, and nobody has logged it yet.

    On Postgres the plan row is share-locked until the caller commits, so a
    concurrent rebuild of this block (which locks it for update) either
    finishes first — and this finds the plan gone — or waits for this session
    to land and then sees it. SQLite serialises writers, so needs no lock.
    """
    plan = db.scalar(
        select(TrainingPlan)
        .where(TrainingPlan.id == plan_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if plan is None or plan.user_id != user.id:
        raise ExpeditionError(404, "Training plan not found")
    if not any(s["week"] == week and s["day"] == day for s in plan.sessions):
        raise ExpeditionError(422, f"That plan has no week {week} day {day}")
    taken = db.scalar(
        select(TrainingSession.id).where(
            TrainingSession.plan_id == plan_id,
            TrainingSession.plan_week == week,
            TrainingSession.plan_day == day,
        )
    )
    if taken is not None:
        raise ExpeditionError(409, "That planned session is already logged")
    return plan


def unlink_plan_sessions(plan: TrainingPlan, db: Session) -> None:
    """Explicit rather than relying on ON DELETE SET NULL — SQLite only honours
    that with a pragma, and the logbook must look the same on both databases."""
    db.execute(
        update(TrainingSession)
        .where(TrainingSession.plan_id == plan.id)
        .values(plan_id=None, plan_week=None, plan_day=None)
    )


# ---------- Completion and advancement ----------


def sync_stage_for_plan(plan_id: int, db: Session, now: datetime | None = None) -> None:
    """Re-derive a stage's completion after a session is logged or deleted.

    Reaching a camp is "every slot of the block logged". Losing a session can
    un-reach it, but only while the athlete hasn't moved on: once the next
    block has started, the earlier camp stays reached and the gap is just a
    fact about that block. Summited and abandoned expeditions are final.
    The caller commits.
    """
    stage = stage_for_plan(plan_id, db)
    if stage is None or stage.plan is None or stage.expedition.status != ACTIVE:
        return
    expedition = stage.expedition
    progress = plan_progress(stage.plan, db)
    now = now or _now()

    if progress.complete and stage.completed_at is None:
        stage.completed_at = now
        if stage.stage_index == len(expedition.stages) - 1:
            expedition.status = SUMMITED
            expedition.completed_at = now
    elif not progress.complete and stage.completed_at is not None:
        moved_on = any(
            s.started_at is not None
            for s in expedition.stages
            if s.stage_index > stage.stage_index
        )
        if not moved_on:
            stage.completed_at = None


def _build_stage_plan(
    stage: ExpeditionStage,
    user: User,
    db: Session,
    *,
    weeks: int,
    days_per_week: int,
    mountain: Mountain,
) -> TrainingPlan:
    _, to_point = mountain.segment(stage.stage_index)
    title = f"{mountain.name} · Stage {stage.stage_index + 1}: to {to_point.name}"
    return create_plan_for_user(user, db, weeks=weeks, days_per_week=days_per_week, title=title)


def _claim_stage(
    stage: ExpeditionStage,
    plan: TrainingPlan,
    db: Session,
    *,
    expected_plan_id: int | None,
    now: datetime,
    conflict: str,
) -> None:
    """Point the stage at ``plan`` only if it still holds ``expected_plan_id``.

    A conditional UPDATE rather than read-then-write: two simultaneous
    requests both pass the service's checks, but only one can match this
    WHERE. The loser is rolled back — its freshly built plan with it — and
    gets a 409, so no block is ever left without a stage.
    """
    holds = (
        ExpeditionStage.plan_id.is_(None)
        if expected_plan_id is None
        else ExpeditionStage.plan_id == expected_plan_id
    )
    claimed = db.execute(
        update(ExpeditionStage)
        .where(ExpeditionStage.id == stage.id, holds)
        .values(plan_id=plan.id, started_at=now)
        .execution_options(synchronize_session=False)
    ).rowcount
    if claimed != 1:
        db.rollback()
        raise ExpeditionError(409, conflict)
    db.expire(stage)


def _is_one_active_conflict(exc: IntegrityError) -> bool:
    """Postgres names the index; SQLite names only the column, and
    expeditions.user_id is unique nowhere else."""
    message = str(exc.orig)
    return "uq_expeditions_one_active" in message or (
        "UNIQUE constraint failed: expeditions.user_id" in message
    )


def start_expedition(
    user: User, db: Session, mountain_key: str, weeks: int, days_per_week: int
) -> Expedition:
    mountain = get_mountain(mountain_key)
    if mountain is None:
        raise ExpeditionError(404, "Unknown mountain")
    if active_expedition(user, db) is not None:
        raise ExpeditionError(409, ALREADY_UNDER_WAY)
    now = _now()
    expedition = Expedition(
        user_id=user.id, mountain_key=mountain.key, status=ACTIVE, started_at=now
    )
    # Every stage row exists from the start so the timeline is complete.
    expedition.stages = [ExpeditionStage(stage_index=i) for i in range(mountain.stages)]
    db.add(expedition)
    try:
        db.flush()
        first = expedition.stages[0]
        first.plan = _build_stage_plan(
            first, user, db, weeks=weeks, days_per_week=days_per_week, mountain=mountain
        )
        first.started_at = now
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        # Only the one-active-expedition index means "already under way";
        # anything else is a real error and stays one.
        if not _is_one_active_conflict(exc):
            raise
        raise ExpeditionError(409, ALREADY_UNDER_WAY) from exc
    db.refresh(expedition)
    return expedition


def _require_active(user: User, db: Session) -> Expedition:
    expedition = active_expedition(user, db)
    if expedition is None:
        raise ExpeditionError(404, "No expedition under way")
    return expedition


def start_next_stage(user: User, db: Session, weeks: int, days_per_week: int) -> Expedition:
    expedition = _require_active(user, db)
    stage = _current_stage(expedition)
    if stage is None:
        raise ExpeditionError(409, "Every stage is already complete")
    if stage.plan_id is not None:
        raise ExpeditionError(409, "Finish the current block first")
    plan = _build_stage_plan(
        stage, user, db, weeks=weeks, days_per_week=days_per_week,
        mountain=_mountain_for(expedition),
    )
    _claim_stage(
        stage, plan, db, expected_plan_id=None, now=_now(),
        conflict="The next block has already been started — reload to see it.",
    )
    db.commit()
    db.refresh(expedition)
    return expedition


def rebuild_current_stage(user: User, db: Session, weeks: int, days_per_week: int) -> Expedition:
    """Swap the current block for one of a different shape — before any of it is logged."""
    expedition = _require_active(user, db)
    stage = _current_stage(expedition)
    if stage is None or stage.plan is None:
        raise ExpeditionError(409, "There is no block to change yet")
    old_plan_id = stage.plan_id
    # Postgres: hold the old plan against concurrent logging (validate_slot
    # share-locks it) so the check below and the delete see the same sessions.
    db.execute(
        select(TrainingPlan.id).where(TrainingPlan.id == old_plan_id).with_for_update()
    )
    if plan_progress(stage.plan, db).logged > 0:
        raise ExpeditionError(409, "Sessions are already logged against this block")
    plan = _build_stage_plan(
        stage, user, db, weeks=weeks, days_per_week=days_per_week,
        mountain=_mountain_for(expedition),
    )
    _claim_stage(
        stage, plan, db, expected_plan_id=old_plan_id, now=_now(),
        conflict="This block was just changed — reload to see it.",
    )
    # Delete the old block only if nothing is linked to it. A session logged
    # against it since the check above would otherwise be silently unlinked
    # by ON DELETE SET NULL; instead the whole rebuild is undone.
    removed = db.execute(
        delete(TrainingPlan)
        .where(
            TrainingPlan.id == old_plan_id,
            ~exists().where(TrainingSession.plan_id == old_plan_id),
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    if removed != 1:
        db.rollback()
        raise ExpeditionError(
            409, "A session was just logged against this block, so it can't be changed now."
        )
    db.commit()
    db.refresh(expedition)
    return expedition


def abandon(user: User, db: Session) -> None:
    """Stop the expedition. Its plans and logged sessions stay in the logbook."""
    expedition = _require_active(user, db)
    expedition.status = ABANDONED
    expedition.completed_at = _now()
    db.commit()


def release_plan_from_stage(plan: TrainingPlan, db: Session) -> None:
    """Let a plan be deleted once its expedition is over.

    A plan that belongs to a stage of an *active* expedition is refused: the
    climber's position is derived from it. Past expeditions keep their stage
    rows (the history), just without the plan.
    """
    stage = plan.stage
    if stage is None:
        return
    if stage.expedition.status == ACTIVE:
        mountain = get_mountain(stage.expedition.mountain_key)
        name = mountain.name if mountain else "current"
        raise ExpeditionError(
            409,
            f"This block belongs to your {name} expedition. Abandon the expedition to remove it.",
        )
    stage.plan = None
    db.flush()


# ---------- Output shapes ----------


def _plan_base(plan: TrainingPlan) -> dict:
    stage = plan.stage
    marker = None
    if stage is not None:
        mountain = get_mountain(stage.expedition.mountain_key)
        marker = PlanStageOut(
            mountain_key=stage.expedition.mountain_key,
            mountain_name=mountain.name if mountain else stage.expedition.mountain_key,
            index=stage.stage_index,
            active=stage.expedition.status == ACTIVE,
        )
    return {
        "id": plan.id,
        "title": plan.title,
        "weeks": plan.weeks,
        "days_per_week": plan.days_per_week,
        "summary": plan.summary,
        "focus_areas": plan.focus_areas,
        "created_at": plan.created_at,
        "expedition_stage": marker,
    }


def _sessions_with_logged(plan: TrainingPlan, progress: PlanProgress) -> list[dict]:
    out = []
    for session in plan.sessions:
        logged = progress.by_slot.get((session["week"], session["day"]))
        out.append(
            {
                **session,
                "logged": LoggedSlotOut(session_id=logged.id, session_date=logged.session_date)
                if logged
                else None,
            }
        )
    return out


def _progress_out(progress: PlanProgress) -> PlanProgressOut:
    return PlanProgressOut(
        logged=progress.logged,
        total=progress.total,
        fraction=round(progress.fraction, 4),
        next_slot=progress.next_slot,
    )


def plan_summary_out(plan: TrainingPlan) -> TrainingPlanOut:
    return TrainingPlanOut(**_plan_base(plan))


def plan_detail_out(plan: TrainingPlan, db: Session) -> TrainingPlanDetailOut:
    progress = plan_progress(plan, db)
    return TrainingPlanDetailOut(
        **_plan_base(plan),
        cautions=plan.cautions,
        sessions=_sessions_with_logged(plan, progress),
        weaknesses=plan.weaknesses,
        progress=_progress_out(progress),
    )


def _stage_plan_out(plan: TrainingPlan, progress: PlanProgress) -> StagePlanOut:
    return StagePlanOut(
        **_plan_base(plan),
        cautions=plan.cautions,
        sessions=_sessions_with_logged(plan, progress),
        progress=_progress_out(progress),
    )


def mountain_out(mountain: Mountain) -> MountainOut:
    return MountainOut.model_validate(mountain, from_attributes=True)


def expedition_out(expedition: Expedition, db: Session) -> ExpeditionOut:
    mountain = _mountain_for(expedition)
    rows = {s.stage_index: s for s in expedition.stages}
    current = next((i for i in range(mountain.stages) if (rows.get(i) is None or rows[i].completed_at is None)), None)
    summited = expedition.status == SUMMITED

    stages_out: list[ExpeditionStageOut] = []
    stages_complete = 0
    fraction = 0.0
    for index in range(mountain.stages):
        from_point, to_point = mountain.segment(index)
        # A registry that grew since this expedition started shows the new
        # legs as locked rather than failing the whole page.
        row = rows.get(index)
        complete = row is not None and row.completed_at is not None
        status = "complete" if complete else ("active" if index == current else "locked")
        stages_complete += complete
        plan_out = None
        reached_on: date | None = None
        if row is not None and row.plan is not None:
            progress = plan_progress(row.plan, db)
            plan_out = _stage_plan_out(row.plan, progress)
            if complete and progress.by_slot:
                reached_on = max(s.session_date for s in progress.by_slot.values())
            if status == "active":
                fraction = progress.fraction
        stages_out.append(
            ExpeditionStageOut(
                index=index,
                from_point=from_point,
                to_point=to_point,
                status=status,
                plan=plan_out,
                started_at=row.started_at if row else None,
                completed_at=row.completed_at if row else None,
                reached_on=reached_on,
            )
        )

    if summited or current is None:
        segment_index, fraction = mountain.stages - 1, 1.0
    else:
        segment_index = current
    seg_from, seg_to = mountain.segment(segment_index)
    elevation = round(seg_from.elevation_m + (seg_to.elevation_m - seg_from.elevation_m) * fraction)
    overall = min(1.0, (stages_complete + (0.0 if summited else fraction)) / mountain.stages)

    return ExpeditionOut(
        id=expedition.id,
        mountain=mountain_out(mountain),
        status=expedition.status,
        started_at=expedition.started_at,
        completed_at=expedition.completed_at,
        current_stage_index=None if summited else current,
        position=PositionOut(
            segment_index=segment_index, fraction=round(fraction, 4), elevation_m=elevation
        ),
        progress=ExpeditionProgressOut(
            stages_complete=stages_complete,
            stages_total=mountain.stages,
            overall=round(overall, 4),
        ),
        stages=stages_out,
    )


def expedition_summary_out(expedition: Expedition) -> ExpeditionSummaryOut:
    mountain = get_mountain(expedition.mountain_key)
    return ExpeditionSummaryOut(
        id=expedition.id,
        mountain_key=expedition.mountain_key,
        mountain_name=mountain.name if mountain else expedition.mountain_key,
        status=expedition.status,
        started_at=expedition.started_at,
        completed_at=expedition.completed_at,
        stages_complete=sum(1 for s in expedition.stages if s.completed_at is not None),
        stages_total=mountain.stages if mountain else len(expedition.stages),
    )


def expedition_summary(user: User, db: Session) -> dict | None:
    """Compact facts for the coach: only while an expedition is under way."""
    expedition = active_expedition(user, db)
    if expedition is None:
        return None
    mountain = get_mountain(expedition.mountain_key)
    if mountain is None:
        return None
    stage = _current_stage(expedition)
    if stage is None:
        return None
    _, to_point = mountain.segment(stage.stage_index)
    progress = plan_progress(stage.plan, db) if stage.plan is not None else None
    camps = []
    for index in range(mountain.stages):
        row = next((s for s in expedition.stages if s.stage_index == index), None)
        camps.append(
            {
                "name": mountain.route_points[index + 1].name,
                "elevation_m": mountain.route_points[index + 1].elevation_m,
                "reached": row is not None and row.completed_at is not None,
            }
        )
    return {
        "mountain": mountain.name,
        "stage": stage.stage_index + 1,
        "stages": mountain.stages,
        "next_camp": to_point.name,
        "next_camp_elevation_m": to_point.elevation_m,
        "block_started": stage.plan is not None,
        "logged": progress.logged if progress else 0,
        "total": progress.total if progress else 0,
        "next_slot": progress.next_slot.model_dump() if progress and progress.next_slot else None,
        "camps": camps,
    }
