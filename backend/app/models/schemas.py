"""Pydantic v2 API contracts and exact Decimal money serialization."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator

from app.models.db import q_money
from app.security.vault import DEFAULT_ALLOWED_MCP_HOSTS, validate_allowed_https_url

MoneyDecimal = Annotated[
    Decimal,
    PlainSerializer(lambda v: f"{q_money(v):.2f}", return_type=str),
]


class ErrorDetail(BaseModel):
    """Structured error payload for unified HTTP error responses."""

    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ApiErrorResponse(BaseModel):
    """Unified API error envelope."""

    error: ErrorDetail


class HealthOut(BaseModel):
    """Health check response."""

    status: Literal["ok"] = "ok"
    memory_backend: str
    yookassa_mcp_url: str


class ObligationCreate(BaseModel):
    """Payload to schedule a planned outflow in the cash flow calendar."""

    title: str = Field(min_length=1, max_length=160)
    category_name: str = Field(min_length=1, max_length=64)
    amount_value: MoneyDecimal
    currency: str = Field(default="RUB", min_length=3, max_length=3)
    due_date: date
    recurrence: Literal["once", "weekly", "monthly"] = "once"
    is_critical: bool = True
    counterparty_slug: str | None = Field(default=None, max_length=128)

    @field_validator("amount_value")
    @classmethod
    def _positive_amount(cls, v: Decimal) -> Decimal:
        q = q_money(v)
        if q <= Decimal("0.00"):
            raise ValueError("Obligation amount must be strictly positive.")
        return q


class ObligationUpdate(BaseModel):
    """Payload to update an obligation due date or paid flag."""

    due_date: date | None = None
    is_paid: bool | None = None


class ObligationOut(BaseModel):
    """Serialized planned obligation."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    tenant_id: str
    title: str
    category_name: str
    amount_value: MoneyDecimal
    currency: str
    due_date: date
    recurrence: str
    is_critical: bool
    is_paid: bool
    counterparty_slug: str | None


class TenantCreate(BaseModel):
    """60-second zero-code merchant onboarding payload."""

    name: str = Field(min_length=1, max_length=160)
    industry_preset: Literal["agency", "edtech", "b2b_wholesale", "saas", "custom"] = "edtech"
    timezone: str = Field(default="Europe/Moscow", min_length=1, max_length=64)
    currency: str = Field(default="RUB", min_length=3, max_length=3)
    mcp_url: str = Field(default="https://mcp.yookassa.ru/hackathon", max_length=160)
    mcp_token: str = Field(min_length=8)
    gateway_id: str | None = Field(default=None, max_length=64)
    send_receipts: bool = True
    tax_system_code: int = Field(default=2, ge=1, le=6)
    default_vat_code: int = Field(default=1, ge=1, le=10)
    fallback_receipt_email: str | None = Field(default=None, max_length=160)
    api_shop_id: str | None = None
    api_secret_key: str | None = None
    opening_balance: MoneyDecimal = Decimal("0.00")
    balance_as_of: date | None = None
    safety_buffer: MoneyDecimal = Decimal("50000.00")
    monthly_revenue_target: MoneyDecimal = Decimal("0.00")
    max_discount_pct: MoneyDecimal = Decimal("5.00")
    max_single_action_amount: MoneyDecimal = Decimal("500000.00")
    require_human_approval: bool = True
    constitution_rules: list[str] = Field(default_factory=list)
    seed_obligations: list[ObligationCreate] = Field(default_factory=list)

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, v: str) -> str:
        tz = v.strip()
        try:
            ZoneInfo(tz)
        except ZoneInfoNotFoundError as exc:
            raise ValueError(f"Unknown IANA timezone: {tz}") from exc
        return tz

    @field_validator("mcp_url")
    @classmethod
    def _validate_mcp_url(cls, v: str) -> str:
        return validate_allowed_https_url(
            v, allowed_hosts=DEFAULT_ALLOWED_MCP_HOSTS, label="MCP URL"
        )

    @field_validator("max_discount_pct")
    @classmethod
    def _validate_discount_limit(cls, v: Decimal) -> Decimal:
        q = q_money(v)
        if q < Decimal("0.00") or q > Decimal("50.00"):
            raise ValueError("max_discount_pct must be between 0.00 and 50.00.")
        return q

    @field_validator("max_single_action_amount")
    @classmethod
    def _validate_max_action(cls, v: Decimal) -> Decimal:
        q = q_money(v)
        if q < Decimal("1.00"):
            raise ValueError("max_single_action_amount must be >= 1.00.")
        return q

    @field_validator("safety_buffer", "monthly_revenue_target")
    @classmethod
    def _validate_non_negative(cls, v: Decimal) -> Decimal:
        q = q_money(v)
        if q < Decimal("0.00"):
            raise ValueError("Value must be >= 0.00.")
        return q


class TenantPolicyUpdate(BaseModel):
    """Update treasury thresholds or append a CFO_Constitution rule."""

    opening_balance: MoneyDecimal | None = None
    safety_buffer: MoneyDecimal | None = None
    monthly_revenue_target: MoneyDecimal | None = None
    max_discount_pct: MoneyDecimal | None = None
    max_single_action_amount: MoneyDecimal | None = None
    require_human_approval: bool | None = None
    send_receipts: bool | None = None
    tax_system_code: int | None = Field(default=None, ge=1, le=6)
    default_vat_code: int | None = Field(default=None, ge=1, le=10)
    fallback_receipt_email: str | None = Field(default=None, max_length=160)
    new_constitution_rule: str | None = Field(default=None, max_length=500)

    @field_validator("max_discount_pct")
    @classmethod
    def _validate_discount_limit(cls, v: Decimal | None) -> Decimal | None:
        if v is None:
            return None
        q = q_money(v)
        if q < Decimal("0.00") or q > Decimal("50.00"):
            raise ValueError("max_discount_pct must be between 0.00 and 50.00.")
        return q

    @field_validator("max_single_action_amount")
    @classmethod
    def _validate_max_action(cls, v: Decimal | None) -> Decimal | None:
        if v is None:
            return None
        q = q_money(v)
        if q < Decimal("1.00"):
            raise ValueError("max_single_action_amount must be >= 1.00.")
        return q

    @field_validator("safety_buffer", "monthly_revenue_target")
    @classmethod
    def _validate_non_negative(cls, v: Decimal | None) -> Decimal | None:
        if v is None:
            return None
        q = q_money(v)
        if q < Decimal("0.00"):
            raise ValueError("Value must be >= 0.00.")
        return q


class TenantOut(BaseModel):
    """Public tenant profile — strictly excludes raw or encrypted tokens."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    industry_preset: str
    timezone: str
    currency: str
    mcp_url: str
    gateway_id: str | None
    send_receipts: bool
    tax_system_code: int
    default_vat_code: int
    fallback_receipt_email: str | None
    store_mode: str
    mcp_capabilities_json: list[str]
    opening_balance: MoneyDecimal
    balance_as_of: date
    safety_buffer: MoneyDecimal
    monthly_revenue_target: MoneyDecimal
    max_discount_pct: MoneyDecimal
    max_single_action_amount: MoneyDecimal
    require_human_approval: bool
    last_synced_at: datetime | None
    created_at: datetime
    masked_mcp_token: str = ""


class CounterpartyCreate(BaseModel):
    """Validated payload for creating a buyer or supplier counterparty."""

    name: str = Field(min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=128)
    role: Literal["buyer", "supplier", "both"] = "buyer"
    inn: str | None = Field(default=None, max_length=12)
    kpp: str | None = Field(default=None, max_length=9)
    bik: str | None = Field(default=None, max_length=9)
    bank_account: str | None = Field(default=None, max_length=20)
    email: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=32)
    payout_method: Literal["bank_1c", "yookassa_payout"] = "bank_1c"
    default_discount_pct: MoneyDecimal = Decimal("0.00")

    @field_validator("default_discount_pct")
    @classmethod
    def _validate_cp_discount(cls, v: Decimal) -> Decimal:
        q = q_money(v)
        if q < Decimal("0.00") or q > Decimal("50.00"):
            raise ValueError("default_discount_pct must be between 0.00 and 50.00.")
        return q


class CounterpartyOut(BaseModel):
    """Serialized counterparty record."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    tenant_id: str
    slug: str
    name: str
    role: str
    inn: str | None
    email: str | None
    phone: str | None
    payout_method: str
    default_discount_pct: MoneyDecimal
    created_at: datetime


class PaymentOut(BaseModel):
    """Serialized cached payment with DDS category and refund summary."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    status: str
    amount_value: MoneyDecimal
    amount_currency: str
    description: str | None
    payment_method: str | None
    payment_method_id: str | None
    cancellation_reason: str | None
    confirmation_url: str | None
    created_at: datetime
    dds_category_id: int | None
    counterparty_slug: str | None
    classified_by: str | None


class InvoiceOut(BaseModel):
    """Serialized tracked invoice."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    status: str
    amount_value: MoneyDecimal
    original_amount_value: MoneyDecimal | None
    amount_currency: str
    url: str | None
    description: str | None
    expires_at: datetime | None
    linked_payment_id: str | None
    linked_payment_status: str | None
    counterparty_slug: str | None
    created_at: datetime


class ActionItemOut(BaseModel):
    """Serialized action plan draft item."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    selected: bool
    action_kind: str
    candidate_source: str
    source_object_id: str | None
    counterparty_slug: str
    original_amount: MoneyDecimal
    discount_pct: MoneyDecimal
    final_amount: MoneyDecimal
    expires_hours: int
    description: str
    message_draft: str
    memory_badge_reason: str | None
    dedup_key: str
    idempotence_key: str
    execution_status: str
    mcp_object_id: str | None
    payment_link: str | None
    error_message: str | None


class ActionPlanOut(BaseModel):
    """Serialized action plan with nested items."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    tenant_id: str
    plan_kind: str
    status: str
    target_gap_date: date | None
    detected_deficit_amount: MoneyDecimal
    target_recovery_amount: MoneyDecimal
    expected_recovery_amount: MoneyDecimal
    llm_summary: str
    approved_by: str | None
    approved_at: datetime | None
    created_at: datetime
    items: list[ActionItemOut] = Field(default_factory=list)


class McpAuditLogOut(BaseModel):
    """Sanitized MCP / integration audit entry."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    target: str
    method_name: str
    request_sanitized_json: dict[str, Any]
    response_summary_json: dict[str, Any] | None
    is_error: bool
    duration_ms: int
    created_at: datetime
