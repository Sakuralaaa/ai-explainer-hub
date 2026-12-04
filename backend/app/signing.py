"""Short-lived signed links so an agent that only speaks MCP can move files over plain HTTP."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from .config import get_settings


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def sign(payload: dict[str, Any], ttl_seconds: int) -> str:
    body = dict(payload)
    body["exp"] = int(time.time()) + int(ttl_seconds)
    raw = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    key = get_settings().secret_key.encode("utf-8")
    sig = hmac.new(key, b"signed-link:" + raw, hashlib.sha256).digest()[:20]
    return f"{_b64(raw)}.{_b64(sig)}"


def verify(token: str, kind: str) -> dict[str, Any] | None:
    try:
        raw_b64, sig_b64 = token.split(".", 1)
        raw = _unb64(raw_b64)
        sig = _unb64(sig_b64)
    except (ValueError, TypeError):
        return None
    key = get_settings().secret_key.encode("utf-8")
    expected = hmac.new(key, b"signed-link:" + raw, hashlib.sha256).digest()[:20]
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        body = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if body.get("k") != kind or int(body.get("exp", 0)) < int(time.time()):
        return None
    return body
