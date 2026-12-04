from __future__ import annotations

import os
import secrets
from pathlib import Path


class Settings:
    def __init__(self) -> None:
        self.data_dir = Path(os.environ.get("HUB_DATA_DIR", "/data")).resolve()
        self.db_path = self.data_dir / "hub.db"
        self.blobs_dir = self.data_dir / "blobs"
        self.static_dir = Path(
            os.environ.get("HUB_STATIC_DIR", str(Path(__file__).resolve().parents[2] / "web" / "dist"))
        ).resolve()
        self.cli_path = Path(
            os.environ.get("HUB_CLI_PATH", str(Path(__file__).resolve().parents[2] / "cli" / "explainer_hub.py"))
        ).resolve()

        self.password = os.environ.get("HUB_PASSWORD", "").strip()
        self.env_api_token = os.environ.get("HUB_API_TOKEN", "").strip()
        self.public_url = os.environ.get("HUB_PUBLIC_URL", "").rstrip("/")
        self.session_ttl_hours = int(os.environ.get("HUB_SESSION_TTL_HOURS", "168"))  # 7 days
        self.max_upload_mb = int(os.environ.get("HUB_MAX_UPLOAD_MB", "512"))
        self.cookie_secure_mode = os.environ.get("HUB_COOKIE_SECURE", "auto").lower()  # auto | true | false

        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.blobs_dir.mkdir(parents=True, exist_ok=True)
        self.secret_key = self._load_or_create_secret()

    def _load_or_create_secret(self) -> str:
        env_secret = os.environ.get("HUB_SECRET_KEY", "").strip()
        if env_secret:
            return env_secret
        secret_file = self.data_dir / ".secret_key"
        if secret_file.exists():
            val = secret_file.read_text(encoding="utf-8").strip()
            if val:
                return val
        val = secrets.token_hex(32)
        secret_file.write_text(val + "\n", encoding="utf-8")
        try:
            os.chmod(secret_file, 0o600)
        except OSError:
            pass
        return val

    def validate_startup(self) -> None:
        if not self.password:
            raise RuntimeError(
                "HUB_PASSWORD is required. Set HUB_PASSWORD in your .env or Docker environment "
                "before starting ai-explainer-hub."
            )


_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def reset_settings() -> None:
    global _settings
    _settings = None
