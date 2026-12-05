# syntax=docker/dockerfile:1

# 1) Web build runs once on the build machine's native arch (output is plain static files).
FROM --platform=$BUILDPLATFORM node:22-alpine AS web-build
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

# 2) Python deps into an isolated venv (only prebuilt wheels; no compilers in the final image).
FROM python:3.12-slim AS py-deps
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
COPY backend/requirements.txt /tmp/requirements.txt
RUN python -m venv /opt/venv \
 && /opt/venv/bin/pip install --only-binary=:all: -r /tmp/requirements.txt \
 && find /opt/venv -name "__pycache__" -prune -exec rm -rf {} + \
 && rm -rf /opt/venv/lib/python3.12/site-packages/pip* /opt/venv/lib/python3.12/site-packages/setuptools*

# 3) Runtime: slim base + venv + app + built web.
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/venv/bin:$PATH \
    MALLOC_ARENA_MAX=2 \
    HUB_DATA_DIR=/data \
    HUB_STATIC_DIR=/app/web/dist \
    HUB_CLI_PATH=/app/cli/explainer_hub.py

WORKDIR /app
COPY --from=py-deps /opt/venv /opt/venv
COPY backend ./backend
COPY cli ./cli
COPY --from=web-build /src/web/dist ./web/dist
# One CJK font (Noto Sans SC Black, OFL) for laying out the 3:4 publish cover; pinned and checksummed.
ADD --checksum=sha256:ccb496022356b7dd14d117538a472ae40feff8f6e8f3fe8bffc5616785d2f3f9 \
    https://raw.githubusercontent.com/notofonts/noto-cjk/165c01b46ea533872e002e0785ff17e44f6d97d8/Sans/SubsetOTF/SC/NotoSansSC-Black.otf \
    /app/fonts/NotoSansSC-Black.otf

RUN mkdir -p /data/blobs && chmod +x /app/cli/explainer_hub.py && chmod 644 /app/fonts/NotoSansSC-Black.otf

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8787/healthz', timeout=3)" || exit 1

# One worker is plenty for a personal hub and keeps memory low (SQLite + one process = no lock contention).
CMD ["uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8787", "--workers", "1", \
     "--proxy-headers", "--forwarded-allow-ips", "*", "--no-server-header", "--timeout-keep-alive", "15"]
