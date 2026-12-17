import logging
from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from shotcheck.core.config import Settings

logger = logging.getLogger(__name__)


SCHEMA_VERSION = 2
# Changes to existing tables, applied in order to databases created by older versions.
# New tables need no entry: create_all adds them.
MIGRATIONS: dict[int, list[str]] = {
    2: [
        "ALTER TABLE photos ADD COLUMN rating INTEGER NOT NULL DEFAULT 0 "
        "CHECK (rating >= 0 AND rating <= 5)",
        "ALTER TABLE photos ADD COLUMN flag VARCHAR(10)",
        "ALTER TABLE photos ADD COLUMN color_label VARCHAR(10)",
    ],
}


class Base(DeclarativeBase):
    pass


class Database:
    def __init__(self, settings: Settings):
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        self.engine = create_engine(
            f"sqlite:///{settings.database_path}",
            connect_args={"check_same_thread": False, "timeout": 30},
        )
        event.listen(self.engine, "connect", _configure_sqlite)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        logger.info("Database: %s", settings.database_path)

    def initialize(self) -> None:
        from shotcheck.db import models

        with self.engine.begin() as connection:
            version = connection.exec_driver_sql("PRAGMA user_version").scalar_one()
            if version > SCHEMA_VERSION:
                raise RuntimeError("This database belongs to a newer ShotCheck version.")
            fresh = not connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='photos'"
            ).first()
            # New tables (and their indexes) are created at the latest schema.
            Base.metadata.create_all(connection)
            models.photo_gallery_order.create(connection, checkfirst=True)
            if not fresh:
                for target in range(max(version, 1) + 1, SCHEMA_VERSION + 1):
                    for statement in MIGRATIONS[target]:
                        connection.exec_driver_sql(statement)
                    logger.info("Database migrated to schema version %d", target)
            connection.exec_driver_sql(f"PRAGMA user_version={SCHEMA_VERSION}")

    @contextmanager
    def session(self) -> Iterator[Session]:
        with self.sessions() as session:
            with session.begin():
                yield session

    def close(self) -> None:
        self.engine.dispose()


def _casefold(value: str | None) -> str | None:
    return value.casefold() if value is not None else None


def _configure_sqlite(connection, _record) -> None:  # type: ignore[no-untyped-def]
    # SQLite's lower() is ASCII-only; filename search needs Unicode case folding.
    connection.create_function("casefold", 1, _casefold, deterministic=True)
    cursor = connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA busy_timeout=30000")
    cursor.close()
