"""API tests for expeditions: starting one, logging from a plan, reaching camps, summiting.

Mount Rainier (2 stages) keeps these short; the rules are the same on Everest.
"""
from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.expedition.registry import MOUNTAINS
from app.main import app

client = TestClient(app)


def _auth(email: str) -> dict:
    r = client.post(
        "/auth/register",
        json={"email": email, "password": "password123", "display_name": "Climber"},
    )
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _start(headers: dict, mountain: str = "rainier", weeks: int = 3, days: int = 2) -> dict:
    r = client.post(
        "/expeditions",
        json={"mountain_key": mountain, "weeks": weeks, "days_per_week": days},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return r.json()


def _current(headers: dict) -> dict | None:
    r = client.get("/expeditions/current", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _log(headers: dict, plan: dict, week: int, day: int, on: date | None = None, expect: int = 201):
    r = client.post(
        "/sessions",
        json={
            "session_date": (on or date.today()).isoformat(),
            "session_type": "gym",
            "duration_minutes": 60,
            "rpe": 6,
            "notes": None,
            "workout_details": None,
            "plan_id": plan["id"],
            "plan_week": week,
            "plan_day": day,
        },
        headers=headers,
    )
    assert r.status_code == expect, r.text
    return r.json()


def _log_all(headers: dict, plan: dict, first_day: date | None = None) -> list[dict]:
    first_day = first_day or date.today() - timedelta(days=30)
    return [
        _log(headers, plan, s["week"], s["day"], on=first_day + timedelta(days=i))
        for i, s in enumerate(plan["sessions"])
    ]


def _stage_plan(headers: dict, index: int) -> dict:
    return _current(headers)["stages"][index]["plan"]


# ---------- Mountains ----------


def test_mountains_endpoint_matches_the_registry():
    headers = _auth("exp-mountains@example.com")
    r = client.get("/expeditions/mountains", headers=headers)
    assert r.status_code == 200
    by_key = {m["key"]: m for m in r.json()}
    assert set(by_key) == set(MOUNTAINS)
    everest = by_key["everest"]
    assert everest["stages"] == 6
    assert len(everest["route_points"]) == 7
    assert everest["route_points"][1]["name"] == "Base Camp"
    assert everest["attribution"]
    # Every mountain carries its famous view, and route points their (possibly empty) via.
    for key, mountain in by_key.items():
        view = mountain["view"]
        assert view["viewpoint"]["name"] == MOUNTAINS[key].view.viewpoint.name
        assert view["sun"]["azimuth_deg"] == MOUNTAINS[key].view.sun.azimuth_deg
        assert view["peak_extent_km"] == MOUNTAINS[key].view.peak_extent_km
        assert all(isinstance(p["via"], list) for p in mountain["route_points"])
    hornli = by_key["matterhorn"]["route_points"][1]
    assert hornli["via"] == [list(p) for p in MOUNTAINS["matterhorn"].route_points[1].via]
    assert by_key["matterhorn"]["view"]["viewpoint"]["name"] == "Zermatt"


# ---------- Starting ----------


def test_current_is_null_without_an_expedition():
    headers = _auth("exp-none@example.com")
    assert _current(headers) is None


def test_starting_an_expedition_creates_every_stage_and_a_first_plan():
    headers = _auth("exp-start@example.com")
    exp = _start(headers)
    assert exp["status"] == "active"
    assert exp["current_stage_index"] == 0
    assert [s["status"] for s in exp["stages"]] == ["active", "locked"]
    first = exp["stages"][0]
    assert first["plan"]["title"] == "Mount Rainier · Stage 1: to Camp Muir"
    assert first["plan"]["progress"] == {
        "logged": 0,
        "total": 6,
        "fraction": 0.0,
        "next_slot": {"week": 1, "day": 1, "title": first["plan"]["sessions"][0]["title"]},
    }
    assert first["plan"]["expedition_stage"] == {
        "mountain_key": "rainier",
        "mountain_name": "Mount Rainier",
        "index": 0,
        "active": True,
    }
    assert exp["stages"][1]["plan"] is None
    assert exp["position"] == {"segment_index": 0, "fraction": 0.0, "elevation_m": 1650}
    assert exp["progress"] == {"stages_complete": 0, "stages_total": 2, "overall": 0.0}
    assert _current(headers)["id"] == exp["id"]


def test_only_one_active_expedition():
    headers = _auth("exp-one@example.com")
    _start(headers)
    r = client.post(
        "/expeditions", json={"mountain_key": "k2", "weeks": 3, "days_per_week": 2}, headers=headers
    )
    assert r.status_code == 409


def test_unknown_mountain_is_404():
    headers = _auth("exp-unknown@example.com")
    r = client.post("/expeditions", json={"mountain_key": "olympus_mons"}, headers=headers)
    assert r.status_code == 404


def test_block_shape_is_bounded():
    headers = _auth("exp-bounds@example.com")
    for body in ({"weeks": 2, "days_per_week": 3}, {"weeks": 4, "days_per_week": 6}):
        r = client.post("/expeditions", json={"mountain_key": "rainier", **body}, headers=headers)
        assert r.status_code == 422, body


def test_expedition_plan_uses_the_training_focus():
    headers = _auth("exp-focus@example.com")
    client.patch("/auth/me", json={"training_focus": ["finger_strength"]}, headers=headers)
    exp = _start(headers)
    assert exp["stages"][0]["plan"]["focus_areas"][0] == "Finger strength"


# ---------- Logging from the plan ----------


def test_logging_a_planned_slot_moves_the_marker():
    headers = _auth("exp-log@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    session = _log(headers, plan, 1, 1)
    assert (session["plan_id"], session["plan_week"], session["plan_day"]) == (plan["id"], 1, 1)

    exp = _current(headers)
    assert exp["position"]["segment_index"] == 0
    assert abs(exp["position"]["fraction"] - 1 / 6) < 1e-3
    assert 1650 < exp["position"]["elevation_m"] < 3080
    stage_plan = exp["stages"][0]["plan"]
    assert stage_plan["sessions"][0]["logged"]["session_id"] == session["id"]
    assert stage_plan["sessions"][1]["logged"] is None
    assert stage_plan["progress"]["next_slot"]["week"] == 1
    assert stage_plan["progress"]["next_slot"]["day"] == 2


def test_logging_the_same_slot_twice_is_409():
    headers = _auth("exp-twice@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    _log(headers, plan, 1, 1)
    _log(headers, plan, 1, 1, expect=409)


def test_logging_a_missing_slot_is_422():
    headers = _auth("exp-missing@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    _log(headers, plan, 9, 1, expect=422)


def test_slot_fields_must_come_together():
    headers = _auth("exp-partial@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    r = client.post(
        "/sessions",
        json={
            "session_date": date.today().isoformat(),
            "session_type": "gym",
            "duration_minutes": 60,
            "plan_id": plan["id"],
        },
        headers=headers,
    )
    assert r.status_code == 422


def test_another_users_plan_is_404():
    owner = _auth("exp-owner@example.com")
    other = _auth("exp-other@example.com")
    plan = _start(owner)["stages"][0]["plan"]
    _log(other, plan, 1, 1, expect=404)


# ---------- Reaching camps ----------


def test_completing_every_slot_reaches_the_camp():
    headers = _auth("exp-camp@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    first_day = date(2026, 9, 1)
    _log_all(headers, plan, first_day)

    exp = _current(headers)
    reached, next_stage = exp["stages"]
    assert reached["status"] == "complete"
    assert reached["completed_at"] is not None
    assert reached["reached_on"] == (first_day + timedelta(days=5)).isoformat()
    assert next_stage["status"] == "active" and next_stage["plan"] is None
    assert exp["current_stage_index"] == 1
    assert exp["position"] == {"segment_index": 1, "fraction": 0.0, "elevation_m": 3080}
    assert exp["progress"] == {"stages_complete": 1, "stages_total": 2, "overall": 0.5}


def test_next_block_requires_a_complete_block():
    headers = _auth("exp-next@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    body = {"weeks": 3, "days_per_week": 2}
    assert client.post("/expeditions/current/stages/next", json=body, headers=headers).status_code == 409
    _log_all(headers, plan)
    r = client.post("/expeditions/current/stages/next", json=body, headers=headers)
    assert r.status_code == 201, r.text
    assert r.json()["stages"][1]["plan"]["title"] == "Mount Rainier · Stage 2: to Summit"
    assert r.json()["stages"][1]["started_at"] is not None


def test_rebuild_is_allowed_only_before_anything_is_logged():
    headers = _auth("exp-rebuild@example.com")
    old = _start(headers)["stages"][0]["plan"]
    r = client.post(
        "/expeditions/current/stages/current/rebuild",
        json={"weeks": 4, "days_per_week": 2},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    new = r.json()["stages"][0]["plan"]
    assert new["id"] != old["id"] and new["weeks"] == 4 and new["progress"]["total"] == 8
    assert client.get(f"/training/plans/{old['id']}", headers=headers).status_code == 404

    _log(headers, new, 1, 1)
    r = client.post(
        "/expeditions/current/stages/current/rebuild",
        json={"weeks": 3, "days_per_week": 2},
        headers=headers,
    )
    assert r.status_code == 409


def test_deleting_a_linked_session_reopens_an_unfollowed_stage():
    headers = _auth("exp-reopen@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    sessions = _log_all(headers, plan)
    assert _current(headers)["stages"][0]["status"] == "complete"

    assert client.delete(f"/sessions/{sessions[-1]['id']}", headers=headers).status_code == 204
    exp = _current(headers)
    assert exp["stages"][0]["status"] == "active"
    assert exp["stages"][0]["completed_at"] is None
    assert exp["current_stage_index"] == 0
    assert abs(exp["position"]["fraction"] - 5 / 6) < 1e-3


def test_regression_is_ignored_after_the_next_block_starts():
    headers = _auth("exp-sticky@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    sessions = _log_all(headers, plan)
    client.post(
        "/expeditions/current/stages/next", json={"weeks": 3, "days_per_week": 2}, headers=headers
    )
    client.delete(f"/sessions/{sessions[0]['id']}", headers=headers)
    exp = _current(headers)
    assert exp["stages"][0]["status"] == "complete"  # the camp stays reached
    assert exp["stages"][0]["plan"]["progress"]["logged"] == 5  # but the block is honest
    assert exp["current_stage_index"] == 1


# ---------- Summit, abandon, history ----------


def _summit_rainier(headers: dict) -> dict:
    _log_all(headers, _start(headers)["stages"][0]["plan"], date(2026, 8, 1))
    client.post(
        "/expeditions/current/stages/next", json={"weeks": 3, "days_per_week": 2}, headers=headers
    )
    _log_all(headers, _stage_plan(headers, 1), date(2026, 9, 1))
    return _current(headers)


def test_summiting_is_final():
    headers = _auth("exp-summit@example.com")
    exp = _summit_rainier(headers)
    assert exp["status"] == "summited"
    assert exp["completed_at"] is not None
    assert exp["current_stage_index"] is None
    assert exp["position"] == {"segment_index": 1, "fraction": 1.0, "elevation_m": 4391}
    assert exp["progress"] == {"stages_complete": 2, "stages_total": 2, "overall": 1.0}

    # Deleting a session afterwards does not retract the summit.
    last = exp["stages"][1]["plan"]["sessions"][-1]["logged"]["session_id"]
    client.delete(f"/sessions/{last}", headers=headers)
    assert _current(headers)["status"] == "summited"

    # Nothing is active, so a new mountain can be started.
    assert client.post(
        "/expeditions", json={"mountain_key": "matterhorn"}, headers=headers
    ).status_code == 201
    history = client.get("/expeditions", headers=headers).json()
    assert [(h["mountain_key"], h["status"]) for h in history] == [
        ("matterhorn", "active"),
        ("rainier", "summited"),
    ]
    assert history[1]["stages_complete"] == 2


def test_abandoning_keeps_history_and_frees_the_slot():
    headers = _auth("exp-abandon@example.com")
    _start(headers)
    assert client.delete("/expeditions/current", headers=headers).status_code == 204
    assert _current(headers)["status"] == "abandoned"
    assert client.delete("/expeditions/current", headers=headers).status_code == 404
    assert client.post("/expeditions", json={"mountain_key": "everest"}, headers=headers).status_code == 201
    assert _current(headers)["mountain"]["key"] == "everest"


def test_mutations_require_an_active_expedition():
    headers = _auth("exp-inactive@example.com")
    body = {"weeks": 3, "days_per_week": 2}
    assert client.post("/expeditions/current/stages/next", json=body, headers=headers).status_code == 404
    assert client.post("/expeditions/current/stages/current/rebuild", json=body, headers=headers).status_code == 404
    assert client.delete("/expeditions/current", headers=headers).status_code == 404


# ---------- Plans and the logbook ----------


def test_an_active_stage_plan_cannot_be_deleted_but_an_abandoned_one_can():
    headers = _auth("exp-plan-delete@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    r = client.delete(f"/training/plans/{plan['id']}", headers=headers)
    assert r.status_code == 409
    assert "Mount Rainier" in r.json()["detail"]

    client.delete("/expeditions/current", headers=headers)
    assert client.delete(f"/training/plans/{plan['id']}", headers=headers).status_code == 204
    exp = _current(headers)
    assert exp["status"] == "abandoned" and exp["stages"][0]["plan"] is None


def test_deleting_a_free_plan_unlinks_its_sessions_and_new_plans_start_clean():
    headers = _auth("exp-free-plan@example.com")
    r = client.post("/training/plans", json={"weeks": 3, "days_per_week": 2}, headers=headers)
    plan = r.json()
    assert plan["expedition_stage"] is None
    session = _log(headers, plan, 1, 1)
    assert client.delete(f"/training/plans/{plan['id']}", headers=headers).status_code == 204

    sessions = client.get("/sessions", headers=headers).json()
    assert [s["id"] for s in sessions] == [session["id"]]
    assert sessions[0]["plan_id"] is None and sessions[0]["plan_week"] is None

    # SQLite may hand the next plan the deleted plan's id; it must start clean.
    again = client.post("/training/plans", json={"weeks": 3, "days_per_week": 2}, headers=headers).json()
    assert again["progress"]["logged"] == 0
    assert all(s["logged"] is None for s in again["sessions"])
    _log(headers, again, 1, 1)


def test_plan_detail_and_list_report_progress_and_stage():
    headers = _auth("exp-plan-detail@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    _log(headers, plan, 1, 1)
    detail = client.get(f"/training/plans/{plan['id']}", headers=headers).json()
    assert detail["progress"]["logged"] == 1 and detail["progress"]["total"] == 6
    assert detail["sessions"][0]["logged"] is not None
    assert detail["expedition_stage"]["index"] == 0
    listed = client.get("/training/plans", headers=headers).json()
    assert listed[0]["expedition_stage"]["mountain_key"] == "rainier"


def test_focus_areas_exclude_recovery():
    headers = _auth("exp-focus-areas@example.com")
    areas = client.get("/training/focus-areas", headers=headers).json()
    keys = [a["key"] for a in areas]
    assert "recovery" not in keys and "finger_strength" in keys
    assert all(a["label"] and a["session_type"] and a["notes"] for a in areas)


# ---------- Coach ----------


def test_expedition_tool_reports_stage_and_block():
    import json

    from sqlalchemy import select

    from app.coach.tools import run_tool
    from app.database import SessionLocal
    from app.models import User

    headers = _auth("exp-coach-tool@example.com")
    plan = _start(headers)["stages"][0]["plan"]
    _log(headers, plan, 1, 1)
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "exp-coach-tool@example.com"))
        result = json.loads(run_tool("get_expedition_status", {}, user, db))
    assert result["mountain"] == "Mount Rainier"
    assert (result["stage"], result["stages"], result["next_camp"]) == (1, 2, "Camp Muir")
    assert result["current_block"]["logged"] == 1 and result["current_block"]["total"] == 6
    assert result["current_block"]["next_slot"] == {"week": 1, "day": 2, "title": plan["sessions"][1]["title"]}
    assert [c["status"] for c in result["camps"]] == ["active", "locked"]


def test_expedition_tool_without_an_expedition():
    import json

    from sqlalchemy import select

    from app.coach.tools import run_tool
    from app.database import SessionLocal
    from app.models import User

    _auth("exp-coach-none@example.com")
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == "exp-coach-none@example.com"))
        result = json.loads(run_tool("get_expedition_status", {}, user, db))
    assert result["expedition"] is None
