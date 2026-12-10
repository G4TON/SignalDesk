"""FastAPI application entrypoint for SignalDesk AI."""

import logging
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

# Ensure backend/ is importable when hosted as backend.app.main:app (e.g. Vercel serverless)
_BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from alembic import command as alembic_command  # noqa: E402
from alembic.config import Config as AlembicConfig  # noqa: E402
from fastapi import FastAPI, HTTPException, Request, status  # noqa: E402
from fastapi.exceptions import RequestValidationError  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from sqlalchemy import inspect, text  # noqa: E402

from app.api.routes import (  # noqa: E402
    audit_reliability,
    auth,
    claims,
    market,
    portfolios,
    scans,
    scenarios,
    signals_forecasts,
)
from app.core.config import get_settings  # noqa: E402
from app.core.security import RedactingFilter  # noqa: E402
from app.db.session import create_app_engine, engine, session_scope  # noqa: E402
from app.schemas.api import ErrorDetail, ErrorResponse  # noqa: E402
from app.services.market_data import seed_instruments_if_empty  # noqa: E402

logging.basicConfig(level=logging.INFO)
for _handler in logging.getLogger().handlers:
    _handler.addFilter(RedactingFilter())

logger = logging.getLogger(__name__)


def _ensure_schema_migrated() -> None:
    """Apply Alembic migrations on startup without bypassing migration history via create_all."""
    settings = get_settings()
    if settings.env == "test":
        return

    created_temp_engine = str(engine.url) != settings.database_url
    target_engine = create_app_engine(settings.database_url) if created_temp_engine else engine
    try:
        insp = inspect(target_engine)
        existing_tables = set(insp.get_table_names())
        app_tables = existing_tables - {"alembic_version"}

        has_alembic_rev = False
        if "alembic_version" in existing_tables:
            with target_engine.connect() as conn:
                has_alembic_rev = (
                    conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).first()
                    is not None
                )

        if app_tables and not has_alembic_rev:
            logger.warning(
                "Database already has application tables (%d) without an Alembic revision recorded. "
                "Skipping automatic migration to avoid table-exists conflicts; verify schema parity "
                "and reconcile alembic_version before running alembic upgrade head.",
                len(app_tables),
            )
            return
    finally:
        if created_temp_engine:
            target_engine.dispose()

    project_root = Path(__file__).resolve().parents[2]
    alembic_ini = project_root / "alembic.ini"
    if alembic_ini.exists():
        cfg = AlembicConfig(str(alembic_ini))
        cfg.set_main_option("script_location", str(project_root / "backend" / "migrations"))
        cfg.set_main_option("sqlalchemy.url", settings.database_url)
        alembic_command.upgrade(cfg, "head")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    if settings.env != "test":
        _ensure_schema_migrated()
        with session_scope() as db:
            seed_instruments_if_empty(db)
    yield


def _register_frontend_routes(app: FastAPI, *, prefix: str, app_name: str) -> None:
    """Serve built SPA frontend assets at '/' if present, or JSON service index fallback."""
    frontend_dist = (Path(__file__).resolve().parents[2] / "frontend" / "dist").resolve()
    assets_dir = frontend_dist / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/", include_in_schema=False)
    def root_entrypoint(request: Request):
        index_file = frontend_dist / "index.html"
        if index_file.is_file():
            return FileResponse(index_file)
        if "text/html" in (request.headers.get("accept") or "").lower():
            return HTMLResponse(
                "<!doctype html><html><head><title>SignalDesk AI API</title>"
                "<style>body{background:#090b10;color:#e2e8f0;font-family:system-ui,sans-serif;"
                "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}"
                ".card{max-width:520px;padding:28px;border:1px solid #1e293b;border-radius:14px;background:#0f172a}"
                "a{color:#38bdf8;text-decoration:none}a:hover{text-decoration:underline}</style></head>"
                "<body><div class='card'><h2>SignalDesk AI — API Backend Live</h2>"
                "<p>Educational Indian stock research, verification, and paper-trading API is running.</p>"
                "<p><a href='/docs'>Interactive API Docs (/docs)</a> · "
                "<a href='/api/v1/health'>Health Check (/api/v1/health)</a></p>"
                "<p style='font-size:13px;color:#94a3b8'>To host the React UI on Vercel, deploy a Vite project "
                "with Root Directory set to <code>frontend</code> and <code>VITE_API_BASE_URL</code> set to this URL.</p>"
                "</div></body></html>"
            )
        return JSONResponse(
            {
                "service": app_name,
                "status": "ok",
                "health": f"{prefix}/health",
                "docs": "/docs",
                "openapi": "/openapi.json",
            }
        )

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa_static_fallback(full_path: str):
        clean_path = full_path.lstrip("/")
        if clean_path.startswith("api/") or clean_path in {"docs", "redoc", "openapi.json"}:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
        if frontend_dist.is_dir():
            candidate = (frontend_dist / clean_path).resolve()
            if candidate.is_relative_to(frontend_dist) and candidate.is_file():
                return FileResponse(candidate)
            index_file = frontend_dist / "index.html"
            if index_file.is_file():
                return FileResponse(index_file)
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description=(
            "SignalDesk AI backend API for Indian equity research, claim verification, "
            "multi-agent debate, deterministic forecasting, stock scanning, signals, and paper trading."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=r"https://.*\.vercel\.app",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    )

    @app.middleware("http")
    async def security_and_size_guard(request: Request, call_next):
        request_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex[:12]
        request.state.request_id = request_id

        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                parsed_len = int(content_length)
                if parsed_len < 0:
                    raise ValueError("negative")
            except ValueError:
                err = ErrorResponse(
                    error=ErrorDetail(
                        code="INVALID_CONTENT_LENGTH",
                        message="Invalid Content-Length header.",
                    ),
                    request_id=request_id,
                    timestamp_utc=datetime.now(UTC),
                )
                return JSONResponse(
                    status_code=status.HTTP_400_BAD_REQUEST, content=err.model_dump(mode="json")
                )
            if parsed_len > settings.max_request_bytes:
                err = ErrorResponse(
                    error=ErrorDetail(
                        code="PAYLOAD_TOO_LARGE",
                        message=f"Request body exceeds {settings.max_request_bytes} bytes limit.",
                    ),
                    request_id=request_id,
                    timestamp_utc=datetime.now(UTC),
                )
                return JSONResponse(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE, content=err.model_dump(mode="json")
                )

        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(HTTPException)
    async def http_exception_handler(request: Request, exc: HTTPException):
        err = ErrorResponse(
            error=ErrorDetail(code=f"HTTP_{exc.status_code}", message=str(exc.detail)),
            request_id=getattr(request.state, "request_id", None),
            timestamp_utc=datetime.now(UTC),
        )
        return JSONResponse(status_code=exc.status_code, content=err.model_dump(mode="json"))

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(request: Request, exc: RequestValidationError):
        safe_errors = [
            {
                "loc": [str(part) for part in e.get("loc", ())],
                "msg": str(e.get("msg", "")),
                "type": str(e.get("type", "")),
            }
            for e in exc.errors()
        ]
        err = ErrorResponse(
            error=ErrorDetail(
                code="VALIDATION_ERROR",
                message="Request payload failed schema validation.",
                details={"errors": safe_errors},
            ),
            request_id=getattr(request.state, "request_id", None),
            timestamp_utc=datetime.now(UTC),
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, content=err.model_dump(mode="json")
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception):
        logger.exception("Unhandled backend error on %s", request.url.path)
        err = ErrorResponse(
            error=ErrorDetail(
                code="INTERNAL_SERVER_ERROR",
                message="An unexpected internal error occurred. No internal details are exposed.",
            ),
            request_id=getattr(request.state, "request_id", None),
            timestamp_utc=datetime.now(UTC),
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, content=err.model_dump(mode="json")
        )

    prefix = settings.api_v1_prefix
    app.include_router(auth.router, prefix=prefix)
    app.include_router(market.router, prefix=prefix)
    app.include_router(scans.router, prefix=prefix)
    app.include_router(signals_forecasts.router, prefix=prefix)
    app.include_router(claims.router, prefix=prefix)
    app.include_router(scenarios.router, prefix=prefix)
    app.include_router(portfolios.router, prefix=prefix)
    app.include_router(audit_reliability.router, prefix=prefix)
    _register_frontend_routes(app, prefix=prefix, app_name=settings.app_name)

    return app


app = create_app()
