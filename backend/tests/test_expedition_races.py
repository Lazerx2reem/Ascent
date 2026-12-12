"""Expedition writes that two requests can make at once.

Thread timing is not reliable in a test, so each race is staged: the "other"
request runs to completion, on its own database session, at the exact point
where this request has passed its checks but not yet written — the window a
real race falls into.
"""
from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import SessionLocal
from app.expedition import service
from app.main import app
from app.models import Expedition, ExpeditionStage, TrainingPlan, TrainingSession, User
from app.routers import sessions as sessions_router

client = TestClient(app)
BLOCK = {"weeks": 3, "days_per_week": 2}


def _auth(email: str) -> dict:
    r = client.post(
        "/auth/register",
        json={"email": email, "password": "password123", "display_name": "Climber"},
    )
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _user_id(headers: dict) -> int:
    return client.get("/auth/me", headers=headers).json()["id"]


def _start(headers: dict) -> dict:
    r = client.post("/expeditions", json={"mountain_key": "rainier", **BLOCK}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def _log(headers: dict, plan_id: int, week: int, day: int):
    return client.post(
        "/sessions",
        json={
            "session_date": date(2026, 11, 1).isoformat(),
            "session_type": "gym",
            "duration_minutes": 60,
            "rpe": 6,
            "notes": None,
            "workout_details": None,
            "plan_id": plan_id,
            "plan_week": week,
            "plan_day": day,
        },
        headers=headers,
    )


def _plans(user_id: int) -> list[tuple[int, int | None]]:
    """(plan id, the stage it belongs to) for every plan the user has."""
    with SessionLocal() as db:
        return [
            (p.id, p.stage.id if p.stage else None)
            for p in db.scalars(select(TrainingPlan).where(TrainingPlan.user_id == user_id))
        ]


def _interleave(monkeypatch, other_request) -> None:
    """Run ``other_request(db, user)`` once, just before this request builds its plan."""
    real = service.create_plan_for_user
    fired = []

    def create_plan_for_user(user, db, **kwargs):
        if not fired:
            fired.append(True)
            with SessionLocal() as other_db:
                other_request(other_db, other_db.get(User, user.id))
        return real(user, db, **kwargs)

    monkeypatch.setattr(service, "create_plan_for_user", create_plan_for_user)


def test_a_start_that_slips_past_the_check_is_409(monkeypatch):
    headers = _auth("race-start@example.com")
    uid = _user_id(headers)
    _start(headers)
    plans_before = _plans(uid)
    # The other request's row isn't visible yet when this one checks.
    monkeypatch.setattr(service, "active_expedition", lambda user, db: None)

    r = client.post("/expeditions", json={"mountain_key": "k2", **BLOCK}, headers=headers)
    assert r.status_code == 409
    assert r.json()["detail"] == service.ALREADY_UNDER_WAY
    with SessionLocal() as db:
        active = db.scalars(
            select(Expedition).where(Expedition.user_id == uid, Expedition.status == "active")
        ).all()
    assert [e.mountain_key for e in active] == ["rainier"]
    assert _plans(uid) == plans_before


def test_other_integrity_errors_are_not_called_already_under_way(monkeypatch):
    headers = _auth("race-start-other@example.com")

    def broken_plan(user, db, **kwargs):
        db.add(TrainingPlan(user_id=user.id))  # NOT NULL columns missing
        db.flush()

    monkeypatch.setattr(service, "create_plan_for_user", broken_plan)
    no_raise = TestClient(app, raise_server_exceptions=False)
    r = no_raise.post("/expeditions", json={"mountain_key": "rainier", **BLOCK}, headers=headers)
    assert r.status_code == 500


def test_active_expedition_picks_the_same_row_as_current():
    headers = _auth("race-order@example.com")
    uid = _user_id(headers)
    with SessionLocal() as db:
        user = db.get(User, uid)
        older = Expedition(user_id=uid, mountain_key="rainier", status="abandoned")
        newer = Expedition(user_id=uid, mountain_key="k2", status="active")
        db.add_all([older, newer])
        db.commit()
        assert service.active_expedition(user, db).id == service.latest_expedition(user, db).id


def _complete_first_block(headers: dict) -> dict:
    plan = _start(headers)["stages"][0]["plan"]
    for s in plan["sessions"]:
        assert _log(headers, plan["id"], s["week"], s["day"]).status_code == 201
    return plan


def test_starting_the_next_block_twice_leaves_one_block(monkeypatch):
    headers = _auth("race-next@example.com")
    uid = _user_id(headers)
    _complete_first_block(headers)
    _interleave(monkeypatch, lambda db, user: service.start_next_stage(user, db, 3, 2))

    r = client.post("/expeditions/current/stages/next", json=BLOCK, headers=headers)
    assert r.status_code == 409
    assert "already been started" in r.json()["detail"]
    plans = _plans(uid)
    assert len(plans) == 2
    assert all(stage is not None for _, stage in plans), "a stray plan was left behind"


def test_rebuilding_twice_leaves_one_block(monkeypatch):
    headers = _auth("race-rebuild@example.com")
    uid = _user_id(headers)
    _start(headers)
    _interleave(monkeypatch, lambda db, user: service.rebuild_current_stage(user, db, 4, 3))

    r = client.post("/expeditions/current/stages/current/rebuild", json=BLOCK, headers=headers)
    assert r.status_code == 409
    assert "just changed" in r.json()["detail"]
    plans = _plans(uid)
    assert len(plans) == 1 and plans[0][1] is not None
    current = client.get("/expeditions/current", headers=headers).json()
    assert current["stages"][0]["plan"]["weeks"] == 4  # the winner's block


def test_a_session_logged_during_a_rebuild_is_kept_linked(monkeypatch):
    headers = _auth("race-rebuild-log@example.com")
    uid = _user_id(headers)
    old_plan = _start(headers)["stages"][0]["plan"]

    def log_against_old_plan(db, user):
        db.add(
            TrainingSession(
                user_id=user.id, session_date=date(2026, 11, 1), session_type="gym",
                duration_minutes=60, plan_id=old_plan["id"], plan_week=1, plan_day=1,
            )
        )
        db.commit()

    _interleave(monkeypatch, log_against_old_plan)

    r = client.post("/expeditions/current/stages/current/rebuild", json=BLOCK, headers=headers)
    assert r.status_code == 409
    assert "just logged" in r.json()["detail"]
    with SessionLocal() as db:
        stage = db.scalar(
            select(ExpeditionStage).join(Expedition).where(Expedition.user_id == uid)
            .where(ExpeditionStage.stage_index == 0)
        )
        assert stage.plan_id == old_plan["id"]
        logged = db.scalars(select(TrainingSession).where(TrainingSession.user_id == uid)).all()
        assert [(s.plan_id, s.plan_week, s.plan_day) for s in logged] == [(old_plan["id"], 1, 1)]
    assert _plans(uid) == [(old_plan["id"], stage.id)]
    assert client.get("/sessions", headers=headers).status_code == 200


def test_logging_against_a_block_rebuilt_meanwhile_is_404(monkeypatch):
    headers = _auth("race-log-rebuilt@example.com")
    uid = _user_id(headers)
    old_plan = _start(headers)["stages"][0]["plan"]
    real = sessions_router.validate_slot
    fired = []

    def validate_then_rebuild(user, db, *args):
        plan = real(user, db, *args)
        if not fired:
            fired.append(True)
            with SessionLocal() as other_db:
                service.rebuild_current_stage(other_db.get(User, user.id), other_db, 4, 3)
        return plan

    monkeypatch.setattr(sessions_router, "validate_slot", validate_then_rebuild)
    r = _log(headers, old_plan["id"], 1, 1)
    assert r.status_code == 404, r.text
    assert r.json()["detail"] == "Training plan not found"
    with SessionLocal() as db:
        assert db.scalars(select(TrainingSession).where(TrainingSession.user_id == uid)).all() == []

