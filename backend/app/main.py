"""FastAPI application entrypoint for YooCFO Agent."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.actions import router as actions_router
from app.api.analytics import router as analytics_router
from app.api.chat import router as chat_router
from app.api.counterparties import router as counterparties_router
from app.api.deps import AppContainer, build_container, get_container
from app.api.forecast import router as forecast_router
from app.api.obligations import router as obligations_router
from app.api.refunds import router as refunds_router
from app.api.tenants import router as tenants_router
from app.config import Settings
from app.llm.gigachat_client import GigaChatError
from app.mcp_client.yookassa_mcp import YooKassaMcpError
from app.models.db import Tenant
from app.models.schemas import ApiErrorResponse, ErrorDetail, HealthOut
from app.security.policy_guard import PolicyViolationError
from app.security.vault import SessionAuthError, VaultError
from app.services.cash_guard_worker import run_cash_guard_tick
from app.services.demo_bootstrap import bootstrap_default_tenants_if_empty

logger = logging.getLogger(__name__)


async def _scheduled_cash_guard_loop(container: AppContainer, interval_seconds: int) -> None:
    """Periodic background Cash-Guard scan across all connected tenants."""
    while True:
        await asyncio.sleep(interval_seconds)
        try:
            with container.session_factory() as db:
                tenants = list(db.scalars(select(Tenant)).all())
                for tenant in tenants:
                    try:
                        await run_cash_guard_tick(
                            db,
                            tenant=tenant,
                            memory_provider=container.memory,
                            horizon_days=14,
                        )
                    except Exception as exc:
                        logger.warning(
                            "Scheduled Cash-Guard tick failed for tenant %s: %s",
                            tenant.id,
                            exc,
                        )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Scheduled Cash-Guard loop iteration failed: %s", exc)


def create_app(settings: Settings | None = None, *, auto_bootstrap: bool = True) -> FastAPI:
    """Construct and wire the YooCFO Agent FastAPI application."""
    container = build_container(settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if auto_bootstrap and container.settings.enable_demo_bootstrap:
            await bootstrap_default_tenants_if_empty(container)
        bg_task: asyncio.Task[None] | None = None
        interval = container.settings.cash_guard_interval_seconds
        if auto_bootstrap and interval > 0:
            bg_task = asyncio.create_task(_scheduled_cash_guard_loop(container, interval))
        try:
            yield
        finally:
            if bg_task is not None:
                bg_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await bg_task

    app = FastAPI(
        title="YooCFO Agent API",
        version="0.1.0",
        description=(
            "Мультитенантный AI-казначей и агент защиты от кассовых разрывов "
            "на базе MCP ЮKassa (Трек 2 — «Интегратор»)."
        ),
        lifespan=lifespan,
    )
    app.state.container = container

    app.add_middleware(
        CORSMiddleware,
        allow_origins=container.settings.cors_origins_list,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(PolicyViolationError)
    async def _handle_policy_violation(
        _request: Request, exc: PolicyViolationError
    ) -> JSONResponse:
        body = ApiErrorResponse(
            error=ErrorDetail(code=exc.code, message=exc.message, details=exc.details)
        )
        return JSONResponse(status_code=exc.http_status, content=body.model_dump())

    @app.exception_handler(SessionAuthError)
    async def _handle_session_auth(_request: Request, exc: SessionAuthError) -> JSONResponse:
        body = ApiErrorResponse(
            error=ErrorDetail(code="OPERATOR_AUTH_FAILED", message=str(exc), details={})
        )
        return JSONResponse(status_code=401, content=body.model_dump())

    @app.exception_handler(YooKassaMcpError)
    async def _handle_mcp_error(_request: Request, exc: YooKassaMcpError) -> JSONResponse:
        status = 403 if exc.is_forbidden else 502
        body = ApiErrorResponse(
            error=ErrorDetail(
                code="YOOKASSA_MCP_FORBIDDEN" if exc.is_forbidden else "YOOKASSA_MCP_ERROR",
                message=str(exc),
                details={"tool_name": exc.tool_name},
            )
        )
        return JSONResponse(status_code=status, content=body.model_dump())

    @app.exception_handler(GigaChatError)
    async def _handle_gigachat_error(_request: Request, exc: GigaChatError) -> JSONResponse:
        body = ApiErrorResponse(
            error=ErrorDetail(code="GIGACHAT_ERROR", message=str(exc), details={})
        )
        return JSONResponse(status_code=502, content=body.model_dump())

    @app.exception_handler(VaultError)
    async def _handle_vault_error(_request: Request, exc: VaultError) -> JSONResponse:
        body = ApiErrorResponse(
            error=ErrorDetail(code="VAULT_DECRYPTION_ERROR", message=str(exc), details={})
        )
        return JSONResponse(status_code=500, content=body.model_dump())

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errs = exc.errors()
        safe_errs = [
            {
                "loc": [str(p) for p in e.get("loc", [])],
                "msg": str(e.get("msg", "")),
                "type": str(e.get("type", "")),
            }
            for e in errs[:5]
        ]
        first = safe_errs[0] if safe_errs else {}
        loc = ".".join(first.get("loc", [])) if isinstance(first.get("loc"), list) else ""
        msg = str(first.get("msg", "Некорректные параметры запроса."))
        body = ApiErrorResponse(
            error=ErrorDetail(
                code="VALIDATION_ERROR",
                message=f"{loc}: {msg}" if loc else msg,
                details={"errors": safe_errs},
            )
        )
        return JSONResponse(status_code=422, content=body.model_dump())

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_exception(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        if isinstance(exc.detail, dict) and "error" in exc.detail:
            return JSONResponse(status_code=exc.status_code, content=exc.detail)
        code = "NOT_FOUND" if exc.status_code == 404 else f"HTTP_{exc.status_code}"
        body = ApiErrorResponse(
            error=ErrorDetail(code=code, message=str(exc.detail), details={})
        )
        return JSONResponse(status_code=exc.status_code, content=body.model_dump())

    @app.exception_handler(ValueError)
    async def _handle_value_error(_request: Request, exc: ValueError) -> JSONResponse:
        body = ApiErrorResponse(
            error=ErrorDetail(code="BAD_REQUEST", message=str(exc), details={})
        )
        return JSONResponse(status_code=400, content=body.model_dump())

    @app.get("/api/v1/health", response_model=HealthOut, tags=["system"])
    def health(container: AppContainer = Depends(get_container)) -> HealthOut:
        return HealthOut(
            status="ok",
            memory_backend=container.memory.backend_name,
            yookassa_mcp_url=container.settings.yookassa_mcp_url,
        )

    app.include_router(tenants_router)
    app.include_router(analytics_router)
    app.include_router(obligations_router)
    app.include_router(forecast_router)
    app.include_router(actions_router)
    app.include_router(counterparties_router)
    app.include_router(refunds_router)
    app.include_router(chat_router)

    static_dir_raw = container.settings.frontend_static_dir.strip()
    if static_dir_raw:
        static_path = Path(static_dir_raw)
        if static_path.is_dir() and (static_path / "index.html").is_file():
            app.mount("/", StaticFiles(directory=str(static_path), html=True), name="spa")

    return app


app = create_app()
