from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..database import get_db
from ..expedition import service
from ..expedition.registry import MOUNTAINS
from ..models import Expedition, User
from ..schemas import (
    ExpeditionCreate,
    ExpeditionOut,
    ExpeditionSummaryOut,
    MountainOut,
    StageStart,
)

router = APIRouter(prefix="/expeditions", tags=["expeditions"])


@router.get("/mountains", response_model=list[MountainOut])
def list_mountains(_: User = Depends(get_current_user)) -> list[MountainOut]:
    """Every mountain an expedition can climb, with its route and camps."""
    return [service.mountain_out(m) for m in MOUNTAINS.values()]


@router.get("", response_model=list[ExpeditionSummaryOut])
def list_expeditions(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ExpeditionSummaryOut]:
    rows = db.scalars(
        select(Expedition)
        .where(Expedition.user_id == user.id)
        .order_by(Expedition.started_at.desc(), Expedition.id.desc())
    )
    return [service.expedition_summary_out(e) for e in rows]


@router.get("/current", response_model=ExpeditionOut | None)
def current_expedition(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExpeditionOut | None:
    """The latest expedition of any status, or null.

    Null rather than 404: the dashboard asks this on every load, and "no
    expedition yet" is a normal state, not an error.
    """
    expedition = service.latest_expedition(user, db)
    return service.expedition_out(expedition, db) if expedition else None


@router.post("", response_model=ExpeditionOut, status_code=status.HTTP_201_CREATED)
def start_expedition(
    payload: ExpeditionCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExpeditionOut:
    expedition = service.start_expedition(
        user, db, payload.mountain_key, payload.weeks, payload.days_per_week
    )
    return service.expedition_out(expedition, db)


@router.post(
    "/current/stages/next", response_model=ExpeditionOut, status_code=status.HTTP_201_CREATED
)
def start_next_stage(
    payload: StageStart,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExpeditionOut:
    """Begin the next block once the current camp is reached."""
    expedition = service.start_next_stage(user, db, payload.weeks, payload.days_per_week)
    return service.expedition_out(expedition, db)


@router.post(
    "/current/stages/current/rebuild",
    response_model=ExpeditionOut,
    status_code=status.HTTP_201_CREATED,
)
def rebuild_current_stage(
    payload: StageStart,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExpeditionOut:
    """Change the current block's shape — only before anything is logged against it."""
    expedition = service.rebuild_current_stage(user, db, payload.weeks, payload.days_per_week)
    return service.expedition_out(expedition, db)


@router.delete("/current", status_code=status.HTTP_204_NO_CONTENT)
def abandon_expedition(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    service.abandon(user, db)
