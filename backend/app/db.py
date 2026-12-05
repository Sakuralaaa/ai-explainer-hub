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
    return iso_z(datetime.now(timezone.utc))


def iso_z(dt: datetime) -> str:
    """UTC timestamp as 2026-01-02T03:04:05Z (explicit format, independent of isoformat quirks)."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso_z(raw: str) -> datetime:
    return datetime.strptime(raw[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)


# Additive migrations, applied in order. PRAGMA user_version records the last one applied.
# Never edit an existing step; append a new one instead. Old databases (user_version = 0)
# get every step; all statements are idempotent so re-running is harmless.
MIGRATIONS: list[str] = [
    # 1: timecode comments on episodes (owner leaves notes while watching; agents treat open ones as rework todos)
    """
    CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        series_id TEXT NOT NULL,
        episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
        video_asset_id TEXT,
        video_label TEXT NOT NULL DEFAULT '',
        t_seconds REAL NOT NULL DEFAULT 0,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved')),
        author TEXT NOT NULL DEFAULT 'owner',
        resolve_note TEXT NOT NULL DEFAULT '',
        resolved_by TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_episode ON comments(episode_id, status, t_seconds);
    """,
    # 2: indexes for the list / detail / dedupe hot paths
    """
    CREATE INDEX IF NOT EXISTS idx_assets_episode_active_path ON assets(episode_id, is_active, logical_path);
    CREATE INDEX IF NOT EXISTS idx_assets_sha ON assets(sha256);
    CREATE INDEX IF NOT EXISTS idx_episodes_series_no ON episodes(series_id, episode_no DESC);
    CREATE INDEX IF NOT EXISTS idx_episodes_updated ON episodes(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_episodes_status ON episodes(checkpoint_status);
    """,
    # 3: small key/value store for hub-wide settings (e.g. the search assistant's gateway config)
    """
    CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
    );
    """,
    # 4: where and when each episode went out (one row per platform post)
    """
    CREATE TABLE IF NOT EXISTS publish_records (
        id TEXT PRIMARY KEY,
        series_id TEXT NOT NULL,
        episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_publish_records_episode ON publish_records(episode_id, platform);
    """,
]


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or get_settings().db_path
    conn = sqlite3.connect(str(path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    # journal_mode=WAL is persistent (set once in SCHEMA_SQL); these are per-connection.
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA busy_timeout = 30000;")
    conn.execute("PRAGMA temp_store = MEMORY;")
    conn.execute("PRAGMA cache_size = -8000;")  # ~8 MB page cache per connection
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.executescript(SCHEMA_SQL)
        current = conn.execute("PRAGMA user_version").fetchone()[0]
        for idx, step in enumerate(MIGRATIONS, start=1):
            if idx <= current:
                continue
            conn.executescript(step)
            conn.execute(f"PRAGMA user_version = {idx}")
        conn.commit()
        if current < 2:
            _backfill_video_durations(conn)
        conn.execute("PRAGMA optimize;")
    finally:
        conn.close()


def _backfill_video_durations(conn: sqlite3.Connection) -> None:
    """One-off: read mp4 durations for existing videos so the cover wall can show them."""
    from .storage import blob_path, probe_mp4_duration

    rows = conn.execute(
        "SELECT id, sha256, meta_json FROM assets WHERE mime_type LIKE 'video/%'"
    ).fetchall()
    for r in rows:
        meta = parse_json_col(r["meta_json"], {})
        if meta.get("duration_sec"):
            continue
        try:
            dur = probe_mp4_duration(blob_path(r["sha256"]))
        except (OSError, ValueError):
            dur = None
        if dur:
            meta["duration_sec"] = dur
            conn.execute("UPDATE assets SET meta_json = ? WHERE id = ?", (json.dumps(meta, ensure_ascii=False), r["id"]))
    conn.commit()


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
