"""Migration 0009 against a database that already has duplicate active expeditions.

Runs the real Alembic scripts on a throwaway SQLite file, separate from the
test database the other tests share.
"""
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config

from app.config import settings

BACKEND = Path(__file__).resolve().parent.parent


@pytest.fixture
def migrate(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'migrations.db'}"
    # env.py reads the URL from settings each time it runs.
    monkeypatch.setattr(settings, "database_url", url)
    config = Config()  # no ini file: keeps fileConfig from reconfiguring test logging
    config.set_main_option("script_location", str(BACKEND / "alembic"))
    engine = sa.create_engine(url)
    yield config, engine
    engine.dispose()


def _expeditions(engine) -> dict[int, tuple[str, bool]]:
    with engine.connect() as conn:
        rows = conn.execute(sa.text("SELECT id, status, completed_at FROM expeditions"))
        return {r.id: (r.status, r.completed_at is not None) for r in rows}


def test_0009_keeps_the_newest_active_expedition_and_enforces_one(migrate):
    config, engine = migrate
    command.upgrade(config, "0008")
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO users (id, email, password_hash, display_name) VALUES "
            "(1, 'a@x.com', 'h', 'A'), (2, 'b@x.com', 'h', 'B')"
        ))
        conn.execute(sa.text(
            "INSERT INTO expeditions (id, user_id, mountain_key, status, started_at) VALUES "
            "(1, 1, 'rainier', 'active',   '2026-10-01 10:00:00'),"
            "(2, 1, 'k2',      'active',   '2026-10-03 10:00:00'),"  # newest: kept
            "(3, 1, 'everest', 'active',   '2026-10-02 10:00:00'),"
            "(4, 1, 'rainier', 'summited', '2026-09-01 10:00:00'),"
            "(5, 2, 'rainier', 'active',   '2026-10-01 10:00:00'),"
            # Same start time: the higher id wins, as in latest_expedition.
            "(6, 2, 'k2',      'active',   '2026-10-01 10:00:00')"
        ))

    command.upgrade(config, "head")
    assert _expeditions(engine) == {
        1: ("abandoned", True),
        2: ("active", False),
        3: ("abandoned", True),
        4: ("summited", False),
        5: ("abandoned", True),
        6: ("active", False),
    }
    with pytest.raises(sa.exc.IntegrityError):
        with engine.begin() as conn:
            conn.execute(sa.text(
                "INSERT INTO expeditions (user_id, mountain_key, status) VALUES (1, 'k2', 'active')"
            ))
    # Finished expeditions are not limited.
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO expeditions (user_id, mountain_key, status) VALUES (1, 'k2', 'abandoned')"
        ))

    command.downgrade(config, "0008")
    with engine.begin() as conn:
        conn.execute(sa.text(
            "INSERT INTO expeditions (id, user_id, mountain_key, status, started_at) "
            "VALUES (20, 1, 'k2', 'active', '2026-10-04 10:00:00')"
        ))
    command.upgrade(config, "head")
    statuses = _expeditions(engine)
    assert statuses[20] == ("active", False)
    assert statuses[2] == ("abandoned", True)
