from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from dataclasses import dataclass

from fastapi import HTTPException, Request, Response, status

from .config import get_settings
from .db import db_tx, now_iso

COOKIE_NAME = "explainer_hub_session"
_FAILED_LOGINS: dict[str, deque[float]] = defaultdict(deque)
RATE_LIMIT_WINDOW_SEC = 900  # 15 minutes
RATE_LIMIT_MAX_ATTEMPTS = 10


@dataclass
class AuthPrincipal:
    actor: str
    kind: str  # "session" | "env_token" | "api_token"
    token_id: str | None = None


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def generate_api_token() -> tuple[str, str, str]:
    raw = "ehub_" + secrets.token_urlsafe(32)
    return raw, raw[:12], hash_token(raw)


def _sign_session(exp_ts: int) -> str:
    payload = f"admin:{exp_ts}"
    sig = hmac.new(
        get_settings().secret_key.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{payload}:{sig}"


def verify_session_cookie(cookie_val: str | None) -> bool:
    if not cookie_val:
        return False
    parts = cookie_val.split(":")
    if len(parts) != 3 or parts[0] != "admin":
        return False
    try:
        exp_ts = int(parts[1])
    except ValueError:
        return False
    if exp_ts < int(time.time()):
        return False
    expected = _sign_session(exp_ts)
    return hmac.compare_digest(cookie_val, expected)


def set_session_cookie(request: Request, response: Response) -> None:
    settings = get_settings()
    max_age = settings.session_ttl_hours * 3600
    exp_ts = int(time.time()) + max_age
    token = _sign_session(exp_ts)

    if settings.cookie_secure_mode == "true":
        secure = True
    elif settings.cookie_secure_mode == "false":
        secure = False
    else:
        proto = request.headers.get("x-forwarded-proto", request.url.scheme)
        secure = proto == "https"

    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_NAME, path="/")


def client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "").strip()
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def check_login_rate_limit(request: Request) -> None:
    ip = client_ip(request)
    now = time.time()
    q = _FAILED_LOGINS[ip]
    while q and now - q[0] > RATE_LIMIT_WINDOW_SEC:
        q.popleft()
    if len(q) >= RATE_LIMIT_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="登录失败次数过多，请 15 分钟后再试。",
        )


def record_login_failure(request: Request) -> None:
    _FAILED_LOGINS[client_ip(request)].append(time.time())


def clear_login_failures(request: Request) -> None:
    _FAILED_LOGINS.pop(client_ip(request), None)


def verify_password(candidate: str) -> bool:
    expected = get_settings().password
    if not expected:
        return False
    return hmac.compare_digest(candidate, expected)


def authenticate_request(request: Request) -> AuthPrincipal | None:
    # 1. Bearer token (for CLI / MCP / external agents)
    auth_header = request.headers.get("authorization", "").strip()
    if auth_header.lower().startswith("bearer "):
        raw_token = auth_header[7:].strip()
        if raw_token:
            env_token = get_settings().env_api_token
            if env_token and hmac.compare_digest(raw_token, env_token):
                actor = request.headers.get("x-agent-name", "").strip() or "agent-env"
                return AuthPrincipal(actor=actor, kind="env_token")

            # Also allow password as Bearer token if no dedicated token configured? No, keep separate,
            # check DB api_tokens table:
            t_hash = hash_token(raw_token)
            with db_tx() as conn:
                row = conn.execute(
                    "SELECT id, name, last_used_at FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL",
                    (t_hash,),
                ).fetchone()
                if row:
                    # Only write last_used_at every few minutes: a write per request would serialize agents on the DB lock.
                    now_s = now_iso()
                    if not row["last_used_at"] or row["last_used_at"][:15] != now_s[:15]:
                        conn.execute(
                            "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
                            (now_s, row["id"]),
                        )
                    actor = request.headers.get("x-agent-name", "").strip() or f"agent:{row['name']}"
                    return AuthPrincipal(actor=actor, kind="api_token", token_id=row["id"])
            return None

    # 2. Signed HttpOnly session cookie (for Web UI)
    if verify_session_cookie(request.cookies.get(COOKIE_NAME)):
        return AuthPrincipal(actor="owner", kind="session")

    return None


def require_auth(request: Request) -> AuthPrincipal:
    principal = authenticate_request(request)
    if principal is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未登录或访问令牌无效。",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return principal
