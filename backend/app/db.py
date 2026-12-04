from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import get_settings

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS series (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    short_name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    config_json TEXT NOT NULL DEFAULT '{}',
    user_style_md TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS episodes (
    id TEXT PRIMARY KEY,
    series_id TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    episode_no INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    stage INTEGER NOT NULL DEFAULT 0,
    checkpoint_status TEXT NOT NULL DEFAULT 'working',
    checkpoint_no INTEGER,
    checkpoint_note TEXT NOT NULL DEFAULT '',
    handoff_md TEXT NOT NULL DEFAULT '',
    docs_json TEXT NOT NULL DEFAULT '{}',
    locked_by TEXT,
    locked_at TEXT,
    lock_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(series_id, slug)
);

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK(scope IN ('series', 'episode')),
    series_id TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
    episode_id TEXT REFERENCES episodes(id) ON DELETE CASCADE,
    logical_path TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'other',
    shot_id TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    review_status TEXT NOT NULL DEFAULT 'pending',
    review_note TEXT NOT NULL DEFAULT '',
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL DEFAULT 'agent',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_lookup
    ON assets(scope, series_id, episode_id, logical_path, is_active);
CREATE INDEX IF NOT EXISTS idx_assets_series
    ON assets(series_id, scope, is_active);
CREATE INDEX IF NOT EXISTS idx_assets_episode
    ON assets(episode_id, is_active);

CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    series_id TEXT NOT NULL,
    episode_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_series
    ON activity_logs(series_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_episode
    ON activity_logs(episode_id, created_at DESC);

CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or get_settings().db_path
    conn = sqlite3.connect(str(path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.executescript(SCHEMA_SQL)
        conn.commit()
    finally:
        conn.close()


@contextmanager
def db_tx() -> Iterator[sqlite3.Connection]:
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def log_activity(
    conn: sqlite3.Connection,
    series_id: str,
    actor: str,
    action: str,
    summary: str,
    episode_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO activity_logs (series_id, episode_id, actor, action, summary, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            series_id,
            episode_id,
            actor,
            action,
            summary,
            json.dumps(details or {}, ensure_ascii=False),
            now_iso(),
        ),
    )


def parse_json_col(raw: str | None, fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return fallback
