"""Tenant onboarding (60-sec zero-code), MCP probe, policy updates, and operator sessions."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import AppContainer, get_container, get_db, get_tenant_or_404
from app.llm.gigachat_client import GigaChatClient, GigaChatError
from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION
from app.models.db import DdsCategory, PlannedObligation, Tenant
from app.models.schemas import TenantCreate, TenantOut, TenantPolicyUpdate
from app.security.vault import (
    DEFAULT_ALLOWED_GIGACHAT_HOSTS,
    DEFAULT_ALLOWED_MCP_HOSTS,
    mask_secret,
    sign_operator_session,
    validate_allowed_https_url,
)

router = APIRouter(prefix="/api/v1", tags=["tenants"])

INDUSTRY_PRESETS: dict[str, list[tuple[str, str, str, bool]]] = {
    "edtech": [
        ("courses", "Онлайн-курсы и потоки", "курс,поток,обуч,тариф,модуль", False),
        ("mentoring", "Менторство и разборы", "ментор,разбор,консульт,сессия", False),
        ("subscriptions", "Подписки и клуб", "подписк,клуб,доступ,продлен", False),
        ("other_income", "Прочие поступления", "", True),
    ],
    "saas": [
        ("saas_sub", "SaaS-подписки", "подписк,тариф,лиценз,pro,team,enterprise", False),
        ("setup_fee", "Внедрение и настройка", "внедр,настройк,интеграц,onboarding", False),
        ("addon_usage", "Дополнительные пакеты", "пакет,лимит,токен,доплат", False),
        ("other_income", "Прочие поступления", "", True),
    ],
    "agency": [
        ("retainer", "Абонентское ведение", "ретейнер,веден,сопровожд,поддержк", False),
        ("project_dev", "Проектные работы", "разработк,сайт,дизайн,проект,этап", False),
        ("consultations", "Аудиты и консультации", "аудит,консульт,стратег", False),
        ("other_income", "Прочие поступления", "", True),
    ],
    "b2b_wholesale": [
        ("wholesale", "Оптовые поставки", "поставк,партия,отгрузк,товар", False),
        ("prepayment", "Авансы и предоплаты", "аванс,предоплат", False),
        ("other_income", "Прочие поступления", "", True),
    ],
    "custom": [
        ("main_sales", "Основная выручка", "оплата,заказ,услуг", False),
        ("other_income", "Прочие поступления", "", True),
    ],
}


class ProbeMcpRequest(BaseModel):
    mcp_url: str = Field(default="https://mcp.yookassa.ru/hackathon", max_length=160)
    mcp_token: str = Field(min_length=8)
    gateway_id: str | None = None

    @field_validator("mcp_url")
    @classmethod
    def _validate_mcp_url(cls, value: str) -> str:
        return validate_allowed_https_url(
            value,
            allowed_hosts=DEFAULT_ALLOWED_MCP_HOSTS,
            label="mcp_url",
        )


class ProbeGigaChatRequest(BaseModel):
    base_url: str = Field(default="https://api.giga.chat/")
    model: str = Field(default="GigaChat-3-Ultra")
    scope: str = Field(default="GIGACHAT_API_PERS")
    auth_key: str | None = None

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, value: str) -> str:
        return validate_allowed_https_url(
            value,
            allowed_hosts=DEFAULT_ALLOWED_GIGACHAT_HOSTS,
            label="base_url",
        )


class OperatorSessionRequest(BaseModel):
    operator_name: str = Field(min_length=1, max_length=120, default="Финдиректор (CFO)")
    tenant_id: str | None = None


class RuleCreateRequest(BaseModel):
    rule_text: str = Field(min_length=3, max_length=500)
    topic: str | None = Field(default="cfo_rule", max_length=64)


def _serialize_tenant(tenant: Tenant, container: AppContainer) -> TenantOut:
    raw_token = ""
    try:
        raw_token = container.vault.decrypt(tenant.encrypted_mcp_token)
    except Exception:
        raw_token = ""
    out = TenantOut.model_validate(tenant)
    out.masked_mcp_token = mask_secret(raw_token)
    return out


@router.post("/session")
def create_operator_session(
    payload: OperatorSessionRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    """Issue a server-signed HMAC operator session token for HITL actions."""
    token = sign_operator_session(
        operator_name=payload.operator_name,
        secret=container.settings.operator_session_secret,
        tenant_id=payload.tenant_id,
    )
    return {"operator_name": payload.operator_name, "session_token": token}


@router.get("/tenants")
def list_tenants(
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, list[TenantOut]]:
    """Return all connected integrator tenants without exposing secrets."""
    rows = list(db.scalars(select(Tenant).order_by(Tenant.created_at.asc())).all())
    return {"items": [_serialize_tenant(t, container) for t in rows]}


@router.post("/tenants/probe-mcp")
async def probe_mcp_credentials(
    payload: ProbeMcpRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Live probe of a YooKassa MCP token during 60-second merchant onboarding."""
    try:
        validated_url = validate_allowed_https_url(
            payload.mcp_url,
            allowed_hosts=container.settings.allowed_mcp_hosts_set,
            label="mcp_url",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    client = YooKassaMcpClient(
        mcp_url=validated_url,
        mcp_token=payload.mcp_token,
        gateway_id=payload.gateway_id,
    )
    caps = await client.probe_capabilities()
    return {
        "ok": True,
        "store_mode": caps.store_mode,
        "available_tools": caps.available_tools,
        "has_invoices": caps.has_invoices,
        "has_mcp_refunds": caps.has_mcp_refunds,
        "has_receipts": caps.has_receipts,
        "latency_ms": caps.latency_ms,
    }


@router.post("/tenants", status_code=201)
async def create_tenant(
    payload: TenantCreate,
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Onboard a new YooKassa merchant in 60 seconds with zero code changes."""
    tid = str(uuid4())
    ws_path = str(container.settings.data_dir / "tenants" / tid)
    as_of = payload.balance_as_of or datetime.now(UTC).date()

    tenant = Tenant(
        id=tid,
        name=payload.name.strip(),
        industry_preset=payload.industry_preset,
        timezone=payload.timezone,
        currency=payload.currency.upper(),
        mcp_url=payload.mcp_url,
        encrypted_mcp_token=container.vault.encrypt(payload.mcp_token),
        gateway_id=payload.gateway_id,
        send_receipts=payload.send_receipts,
        tax_system_code=payload.tax_system_code,
        default_vat_code=payload.default_vat_code,
        fallback_receipt_email=payload.fallback_receipt_email
        or container.settings.yookassa_fallback_receipt_email,
        encrypted_api_shop_id=container.vault.encrypt(payload.api_shop_id)
        if payload.api_shop_id
        else None,
        encrypted_api_secret_key=container.vault.encrypt(payload.api_secret_key)
        if payload.api_secret_key
        else None,
        opening_balance=payload.opening_balance,
        balance_as_of=as_of,
        safety_buffer=payload.safety_buffer,
        monthly_revenue_target=payload.monthly_revenue_target,
        max_discount_pct=payload.max_discount_pct,
        max_single_action_amount=payload.max_single_action_amount,
        require_human_approval=payload.require_human_approval,
        workspace_path=ws_path,
    )
    db.add(tenant)
    db.flush()

    preset = INDUSTRY_PRESETS.get(payload.industry_preset, INDUSTRY_PRESETS["custom"])
    for code, name, kw, is_def in preset:
        db.add(
            DdsCategory(
                tenant_id=tenant.id,
                code=code,
                name=name,
                direction="inflow",
                keywords_hint=kw or None,
                is_default=is_def,
            )
        )

    for ob in payload.seed_obligations:
        db.add(
            PlannedObligation(
                tenant_id=tenant.id,
                title=ob.title,
                category_name=ob.category_name,
                amount_value=ob.amount_value,
                currency=ob.currency.upper(),
                due_date=ob.due_date,
                recurrence=ob.recurrence,
                is_critical=ob.is_critical,
                counterparty_slug=ob.counterparty_slug,
            )
        )

    db.commit()
    db.refresh(tenant)

    seeded_rules = 0
    for rule in payload.constitution_rules:
        if rule.strip():
            await container.memory.memorize(
                tenant_workspace=tenant.workspace_path,
                domain=DOMAIN_CFO_CONSTITUTION,
                topic="onboarding",
                text=rule.strip(),
            )
            seeded_rules += 1

    return {
        "tenant": _serialize_tenant(tenant, container).model_dump(),
        "categories_created": len(preset),
        "obligations_created": len(payload.seed_obligations),
        "memory_seeded_count": seeded_rules,
    }


@router.patch("/tenants/{tenant_id}/policy")
async def update_tenant_policy(
    payload: TenantPolicyUpdate,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> TenantOut:
    """Update treasury thresholds, 54-FZ parameters, or append a CFO_Constitution rule."""
    updates = payload.model_dump(exclude_unset=True, exclude={"new_constitution_rule"})
    nullable_fields = {"fallback_receipt_email"}
    for field_name, val in updates.items():
        if val is not None or field_name in nullable_fields:
            if field_name == "fallback_receipt_email" and isinstance(val, str) and not val.strip():
                val = None
            setattr(tenant, field_name, val)
    db.commit()
    db.refresh(tenant)

    if payload.new_constitution_rule and payload.new_constitution_rule.strip():
        await container.memory.memorize(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_CFO_CONSTITUTION,
            topic="cfo_policy",
            text=payload.new_constitution_rule.strip(),
        )
    return _serialize_tenant(tenant, container)


@router.get("/tenants/{tenant_id}/rules")
async def list_constitution_rules(
    tenant: Tenant = Depends(get_tenant_or_404),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Return all CFO_Constitution rules stored in tenant cognitive memory."""
    hits = await container.memory.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    status = await container.memory.status(tenant_workspace=tenant.workspace_path)
    return {
        "memory_backend": status.get("backend", container.memory.backend_name),
        "items": [h.model_dump() for h in hits],
    }


@router.post("/tenants/{tenant_id}/rules", status_code=201)
async def add_constitution_rule(
    payload: RuleCreateRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Add a new CFO_Constitution rule into tenant isolated memory."""
    await container.memory.memorize(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_CFO_CONSTITUTION,
        topic=payload.topic or "cfo_rule",
        text=payload.rule_text.strip(),
    )
    return await list_constitution_rules(tenant=tenant, container=container)


@router.post("/tenants/{tenant_id}/gigachat/probe")
async def probe_gigachat(
    payload: ProbeGigaChatRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Test GigaChat OAuth2 connectivity for global pool or tenant BYOK key."""
    try:
        validated_base_url = validate_allowed_https_url(
            payload.base_url,
            allowed_hosts=container.settings.allowed_gigachat_hosts_set,
            label="base_url",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if payload.auth_key:
        client = GigaChatClient(
            auth_key=payload.auth_key,
            base_url=validated_base_url,
            auth_url=container.settings.gigachat_auth_url,
            model=payload.model,
            scope=payload.scope,
            ssl_verify=container.settings.gigachat_ssl_verify,
            ca_bundle=container.settings.gigachat_ca_bundle,
        )
    else:
        client = container.build_llm_client(tenant)
    try:
        return await client.probe()
    except GigaChatError as exc:
        return {
            "ok": False,
            "model": payload.model,
            "latency_ms": 0,
            "error": str(exc),
        }
