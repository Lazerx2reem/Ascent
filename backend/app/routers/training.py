from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..database import get_db
from ..expedition.service import (
    plan_detail_out,
    plan_summary_out,
    release_plan_from_stage,
    unlink_plan_sessions,
)
from ..models import TrainingPlan, User
from ..schemas import (
    FocusAreaOut,
    TrainingPlanCreate,
    TrainingPlanDetailOut,
    TrainingPlanOut,
    WeaknessReportOut,
)
from ..training.plan import FOCUS_LIBRARY, SELECTABLE_FOCUS
from ..training.service import create_plan_for_user
from ..training.snapshot import build_snapshot
from ..training.weaknesses import detect_weaknesses

router = APIRouter(prefix="/training", tags=["training"])


def _get_owned_plan(plan_id: int, user: User, db: Session) -> TrainingPlan:
    plan = db.get(TrainingPlan, plan_id)
    if plan is None or plan.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found"
        )
    return plan


@router.get("/weaknesses", response_model=WeaknessReportOut)
def weaknesses(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WeaknessReportOut:
    """Score every assessable area of the athlete's climbing, weakest first."""
    report = detect_weaknesses(build_snapshot(user, db))
    return WeaknessReportOut.model_validate(report)


@router.get("/focus-areas", response_model=list[FocusAreaOut])
def focus_areas(_: User = Depends(get_current_user)) -> list[FocusAreaOut]:
    """What an athlete can ask a block to work on — the onboarding choices."""
    return [
        FocusAreaOut(
            key=key, label=template.label, session_type=template.session_type, notes=template.notes
        )
        for key, template in FOCUS_LIBRARY.items()
        if key in SELECTABLE_FOCUS
    ]


@router.get("/plans", response_model=list[TrainingPlanOut])
def list_plans(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[TrainingPlanOut]:
    query = (
        select(TrainingPlan)
        .where(TrainingPlan.user_id == user.id)
        .order_by(TrainingPlan.created_at.desc(), TrainingPlan.id.desc())
    )
    return [plan_summary_out(plan) for plan in db.scalars(query)]


@router.post(
    "/plans", response_model=TrainingPlanDetailOut, status_code=status.HTTP_201_CREATED
)
def create_plan(
    payload: TrainingPlanCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TrainingPlanDetailOut:
    """Generate a plan from the athlete's current weaknesses and store it."""
    plan = create_plan_for_user(
        user, db, weeks=payload.weeks, days_per_week=payload.days_per_week, title=payload.title
    )
    db.commit()
    db.refresh(plan)
    return plan_detail_out(plan, db)


@router.get("/plans/{plan_id}", response_model=TrainingPlanDetailOut)
def get_plan(
    plan_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TrainingPlanDetailOut:
    return plan_detail_out(_get_owned_plan(plan_id, user, db), db)


@router.delete("/plans/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_plan(
    plan_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    plan = _get_owned_plan(plan_id, user, db)
    # Refused while the plan is a stage of an active expedition.
    release_plan_from_stage(plan, db)
    unlink_plan_sessions(plan, db)
    db.delete(plan)
    db.commit()
