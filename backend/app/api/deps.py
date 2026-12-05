"""FastAPI dependency container, DB session provider, and server-side HMAC auth."""

from __future__ import annotations

import contextlib
import os
from collections.abc import Generator
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings, get_settings
from app.llm.gigachat_client import GigaChatClient
from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.memory.dagger_mcp import create_memory_provider
from app.memory.protocol import MemoryProvider
from app.models.db import Tenant, create_db_engine, init_db, make_session_factory
from app.security.vault import (
    SecretVault,
    generate_fernet_key,
    verify_operator_session,
)
from app.services.sync_service import record_audit_log


@dataclass
class AppContainer:
    """Shared application dependencies attached to FastAPI app.state."""

    settings: Settings
    engine: Engine
    session_factory: sessionmaker[Session]
    vault: SecretVault
    memory: MemoryProvider
    _llm_clients: dict[tuple[str, str, str, str], GigaChatClient] = field(
        default_factory=dict, repr=False
    )

    def build_mcp_client(self, db: Session, tenant: Tenant) -> YooKassaMcpClient:
        """Instantiate an audited YooKassaMcpClient for the given tenant."""
        token = self.vault.decrypt(tenant.encrypted_mcp_token)
        return YooKassaMcpClient(
            mcp_url=tenant.mcp_url,
            mcp_token=token,
            gateway_id=tenant.gateway_id,
            allowed_hosts=self.settings.allowed_mcp_hosts_set,
            audit_callback=lambda m, req, res, err, ms: record_audit_log(
                db,
                tenant_id=tenant.id,
                target="yookassa_mcp",
                method_name=m,
                request_sanitized=req,
                response_summary=res,
                is_error=err,
                duration_ms=ms,
            ),
        )

    def build_llm_client(self, tenant: Tenant | None = None) -> GigaChatClient:
        """Return cached GigaChatClient so 29-min OAuth token cache is preserved across requests."""
        s = self.settings
        auth_key = s.gigachat_auth_key
        base_url = s.gigachat_base_url
        model = s.gigachat_model
        scope = s.gigachat_scope
        if (
            tenant is not None
            and tenant.use_own_gigachat_key
            and tenant.encrypted_gigachat_auth_key
        ):
            auth_key = self.vault.decrypt(tenant.encrypted_gigachat_auth_key)
            base_url = tenant.gigachat_base_url
            model = tenant.gigachat_model
            scope = tenant.gigachat_scope
        cache_key = (auth_key, base_url, model, scope)
        cached = self._llm_clients.get(cache_key)
        if cached is not None:
            return cached
        client = GigaChatClient(
            auth_key=auth_key,
            base_url=base_url,
            auth_url=s.gigachat_auth_url,
            model=model,
            scope=scope,
            ssl_verify=s.gigachat_ssl_verify,
            ca_bundle=s.gigachat_ca_bundle,
            allowed_hosts=s.allowed_gigachat_hosts_set,
        )
        self._llm_clients[cache_key] = client
        return client


def _resolve_encryption_key(cfg: Settings) -> str:
    """Use configured key, fail fast in production if missing, or persist local dev key."""
    if cfg.app_encryption_key.strip():
        return cfg.app_encryption_key.strip()
    if cfg.app_env.lower() == "production":
        raise RuntimeError(
            "APP_ENCRYPTION_KEY must be explicitly configured when APP_ENV=production."
        )
    key_file: Path = cfg.data_dir / ".fernet.key"
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    if key_file.is_file():
        existing = key_file.read_text(encoding="utf-8").strip()
        if existing:
            return existing
    generated = generate_fernet_key()
    key_file.write_text(generated, encoding="utf-8")
    with contextlib.suppress(OSError):
        os.chmod(key_file, 0o600)
    return generated


def build_container(settings: Settings | None = None) -> AppContainer:
    """Construct runtime AppContainer and ensure database tables exist."""
    cfg = settings or get_settings()
    if (
        cfg.app_env.lower() == "production"
        and cfg.operator_session_secret == "dev-insecure-change-me"
    ):
        raise RuntimeError(
            "OPERATOR_SESSION_SECRET must not use the default dev value in production."
        )
    engine = create_db_engine(cfg.database_url)
    init_db(engine)
    factory = make_session_factory(engine)
    enc_key = _resolve_encryption_key(cfg)
    vault = SecretVault(enc_key)
    memory = create_memory_provider(cfg, factory)
    return AppContainer(
        settings=cfg,
        engine=engine,
        session_factory=factory,
        vault=vault,
        memory=memory,
    )


def get_container(request: Request) -> AppContainer:
    """Retrieve AppContainer from FastAPI app state."""
    container: AppContainer = request.app.state.container
    return container


def get_db(container: AppContainer = Depends(get_container)) -> Generator[Session, None, None]:
    """Yield a SQLAlchemy Session per request."""
    session = container.session_factory()
    try:
        yield session
    finally:
        session.close()


def get_tenant_or_404(tenant_id: str, db: Session = Depends(get_db)) -> Tenant:
    """Fetch tenant by ID or raise HTTP 404."""
    tenant = db.get(Tenant, tenant_id)
    if tenant is None:
        raise HTTPException(
            status_code=404,
            detail={
                "error": {
                    "code": "TENANT_NOT_FOUND",
                    "message": f"Клиент {tenant_id} не найден.",
                    "details": {"tenant_id": tenant_id},
                }
            },
        )
    return tenant


def get_verified_operator(
    tenant_id: str,
    x_operator_session: str | None = Header(default=None, alias="X-Operator-Session"),
    container: AppContainer = Depends(get_container),
) -> str | None:
    """Verify server-side HMAC operator session if provided; returns None when absent."""
    if not x_operator_session:
        return None
    return verify_operator_session(
        x_operator_session,
        secret=container.settings.operator_session_secret,
        expected_tenant_id=tenant_id,
    )
