from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from sqlalchemy import inspect

from shotcheck.core.config import Settings
from shotcheck.main import create_app


def test_health_initializes_persistent_database(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path)
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        assert client.get("/api/health").json()["status"] == "ok"
        assert settings.database_path.exists()
        assert "libraries" in inspect(client.app.state.database.engine).get_table_names()


V1_SCHEMA = """
CREATE TABLE libraries (
  id VARCHAR(36) PRIMARY KEY, name VARCHAR(200), folder_path VARCHAR UNIQUE,
  created_at DATETIME, updated_at DATETIME, last_indexed_at DATETIME);
CREATE TABLE photos (
  id VARCHAR(36) PRIMARY KEY,
  library_id VARCHAR(36) REFERENCES libraries(id) ON DELETE CASCADE,
  path VARCHAR, filename VARCHAR, extension VARCHAR(10), file_size INTEGER,
  modified_at INTEGER, file_hash VARCHAR, width INTEGER, height INTEGER,
  thumbnail_path VARCHAR, indexed_at DATETIME, created_at DATETIME,
  UNIQUE (library_id, path));
INSERT INTO libraries VALUES ('L1', 'Old', '/nowhere', '2026-01-01', '2026-01-01', NULL);
INSERT INTO photos VALUES ('P1', 'L1', '/nowhere/a.jpg', 'a.jpg', '.jpg', 1, 1, NULL,
  10, 10, NULL, '2026-01-01', '2026-01-01');
PRAGMA user_version = 1;
"""


def test_v1_database_is_migrated_in_place(tmp_path: Path) -> None:
    import sqlite3

    database = tmp_path / "shotcheck.sqlite3"
    with sqlite3.connect(database) as connection:  # a minimal 0.1.x-era schema with data
        connection.executescript(V1_SCHEMA)
    settings = Settings(data_dir=tmp_path)
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        assert client.get("/api/health").status_code == 200
        names = {c["name"] for c in inspect(client.app.state.database.engine).get_columns("photos")}
        assert {"rating", "flag", "color_label"} <= names
        assert "collections" in inspect(client.app.state.database.engine).get_table_names()
    with sqlite3.connect(database) as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 2
        row = connection.execute("SELECT rating, flag FROM photos WHERE id='P1'").fetchone()
        assert row == (0, None)
        connection.execute("PRAGMA user_version = 99")
    try:
        with TestClient(create_app(settings, FakeEmbeddings())):
            raise AssertionError("a newer database must be refused")
    except RuntimeError as exc:
        assert "newer" in str(exc)
