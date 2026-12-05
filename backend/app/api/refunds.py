"""Native MCP create_refund + 54-FZ receipt verification + REST /v3/refunds fallback API."""

from __future__ import annotations

import logging
import time
from decimal import Decimal
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    AppContainer,
    get_container,
    get_db,
    get_tenant_or_404,
    get_verified_operator,
)
from app.mcp_client.capabilities import build_receipt_54fz
from app.mcp_client.yookassa_mcp import YooKassaMcpError
from app.models.db import Counterparty, PaymentCache, RefundCache, Tenant, q_money, utc_now
from app.models.schemas import MoneyDecimal
from app.security.policy_guard import PolicyGuard, PolicyViolationError
from app.services.sync_service import record_audit_log
from app.yookassa_rest.refunds_client import YooKassaRestError, YooKassaRestRefundClient

router = APIRouter(prefix="/api/v1", tags=["refunds"])
logger = logging.getLogger(__name__)


class RefundRequestPayload(BaseModel):
    payment_id: str = Field(min_length=4, max_length=64)
    amount_value: MoneyDecimal
    reason: str = Field(min_length=2, max_length=250)
    customer_email: str | None = Field(default=None, max_length=160)
    execute_now: bool = False
    confirm: bool = False


@router.post("/tenants/{tenant_id}/refund-requests")
async def process_refund_request(
    payload: RefundRequestPayload,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    tenant: Tenant = Depends(get_tenant_or_404),
    verified_operator: str | None = Depends(get_verified_operator),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Preview or execute a refund via native MCP create_refund (+ 54-FZ receipt check)."""
    mcp_client = container.build_mcp_client(db, tenant)

    # 1. Verify payment status and exact paid amount via MCP (fallback to local cache if needed)
    paid_amount: Decimal
    currency = tenant.currency
    cached_pay = db.get(PaymentCache, (tenant.id, payload.payment_id))
    try:
        live_pay = await mcp_client.get_payment(payload.payment_id)
        pay_status = str(live_pay.get("status", ""))
        amt_obj = live_pay.get("amount") or {}
        paid_amount = q_money(Decimal(str(amt_obj.get("value", "0.00"))))
        currency = str(amt_obj.get("currency", tenant.currency))[:3]
    except YooKassaMcpError as exc:
        if payload.execute_now and not exc.is_forbidden:
            raise
        if cached_pay is None:
            raise HTTPException(
                status_code=404, detail="Payment not found in YooKassa or cache"
            ) from exc
        pay_status = cached_pay.status
        paid_amount = cached_pay.amount_value
        currency = cached_pay.amount_currency

    if pay_status != "succeeded":
        raise PolicyViolationError(
            "POLICY_PAYMENT_NOT_SUCCEEDED",
            f"Возврат невозможен: платёж находится в статусе '{pay_status}', а не 'succeeded'.",
            details={"payment_id": payload.payment_id, "status": pay_status},
        )

    # 2. Sum already refunded amounts via MCP get_refunds (fallback to RefundCache)
    already_refunded = Decimal("0.00")
    try:
        ref_page = await mcp_client.get_refunds(payment_id=payload.payment_id, limit=100)
        for item in ref_page.get("items", []):
            if isinstance(item, dict) and item.get("status") in ("succeeded", "pending"):
                a = item.get("amount") or {}
                already_refunded = q_money(already_refunded + Decimal(str(a.get("value", "0.00"))))
    except YooKassaMcpError as exc:
        if payload.execute_now and not exc.is_forbidden:
            raise
        cached_refs = list(
            db.scalars(
                select(RefundCache).where(
                    RefundCache.tenant_id == tenant.id,
                    RefundCache.payment_id == payload.payment_id,
                )
            ).all()
        )
        for r in cached_refs:
            if r.status in ("succeeded", "pending"):
                already_refunded = q_money(already_refunded + r.amount_value)

    # 3. Deterministic PolicyGuard bounds & refundable balance verification
    requested = PolicyGuard.validate_amount_bounds(payload.amount_value, tenant=tenant)
    available = PolicyGuard.validate_refund_available(
        paid_amount=paid_amount,
        already_refunded=already_refunded,
        requested_refund=requested,
    )

    caps_list = tenant.mcp_capabilities_json or []
    native_mcp_available = (not caps_list) or ("create_refund" in caps_list)

    if not payload.execute_now:
        return {
            "mode": "preview",
            "payment_id": payload.payment_id,
            "currency": currency,
            "paid_amount": f"{paid_amount:.2f}",
            "already_refunded": f"{already_refunded:.2f}",
            "available_to_refund": f"{available:.2f}",
            "requested_refund": f"{requested:.2f}",
            "channel_preview": "mcp" if native_mcp_available else "rest_fallback",
            "receipt_required": tenant.send_receipts,
            "requires_hitl": tenant.require_human_approval,
        }

    # 4. Execute mode: enforce server-verified HMAC HITL
    PolicyGuard.validate_hitl_approval(
        tenant=tenant,
        confirm=payload.confirm,
        verified_operator=verified_operator,
    )

    cp_email = payload.customer_email
    cp_phone: str | None = None
    if not cp_email and cached_pay and cached_pay.counterparty_slug:
        cp = db.scalar(
            select(Counterparty).where(
                Counterparty.tenant_id == tenant.id,
                Counterparty.slug == cached_pay.counterparty_slug,
            )
        )
        if cp is not None:
            cp_email = cp.email
            cp_phone = cp.phone

    rec_email, rec_phone = PolicyGuard.resolve_receipt_customer(
        tenant=tenant,
        counterparty_email=cp_email,
        counterparty_phone=cp_phone,
    )
    receipt = (
        build_receipt_54fz(
            amount_value=requested,
            currency=currency,
            description=f"Возврат: {payload.reason}"[:128],
            customer_email=rec_email,
            customer_phone=rec_phone,
            tax_system_code=tenant.tax_system_code,
            vat_code=tenant.default_vat_code,
        )
        if tenant.send_receipts
        else None
    )

    idem_key = (idempotency_key or "").strip()[:64] or str(uuid4())
    channel = "mcp"
    refund_resp: dict[str, Any]
    try:
        refund_resp = await mcp_client.create_refund(
            payment_id=payload.payment_id,
            amount=requested,
            currency=currency,
            description=payload.reason,
            receipt=receipt,
        )
    except YooKassaMcpError as exc:
        if not exc.is_forbidden:
            raise
        if not tenant.encrypted_api_shop_id or not tenant.encrypted_api_secret_key:
            raise PolicyViolationError(
                "POLICY_REST_FALLBACK_UNCONFIGURED",
                "MCP create_refund недоступен, а REST ключи (shopId/secretKey) не заданы.",
                details={"payment_id": payload.payment_id},
            ) from exc
        channel = "rest_fallback"
        started = time.perf_counter()
        rest_client = YooKassaRestRefundClient(
            shop_id=container.vault.decrypt(tenant.encrypted_api_shop_id),
            secret_key=container.vault.decrypt(tenant.encrypted_api_secret_key),
        )
        try:
            refund_resp = await rest_client.create_refund(
                payment_id=payload.payment_id,
                amount=requested,
                currency=currency,
                description=payload.reason,
                idempotence_key=idem_key,
                receipt=receipt,
            )
        except YooKassaRestError as rest_exc:
            raise HTTPException(status_code=502, detail=str(rest_exc)) from rest_exc
        elapsed = int((time.perf_counter() - started) * 1000)
        record_audit_log(
            db,
            tenant_id=tenant.id,
            target="yookassa_rest",
            method_name="POST /v3/refunds",
            request_sanitized={
                "payment_id": payload.payment_id,
                "amount": f"{requested:.2f}",
                "idempotence_key": idem_key,
            },
            response_summary={"id": refund_resp.get("id"), "status": refund_resp.get("status")},
            is_error=False,
            duration_ms=elapsed,
        )

    refund_id = str(refund_resp.get("id", ""))
    refund_status = str(refund_resp.get("status", "pending"))

    # 5. Verify fiscal refund receipt via MCP get_receipts(refund_id=...)
    receipt_status: str | None = None
    if refund_id and channel == "mcp":
        try:
            rec_res = await mcp_client.get_receipts(refund_id=refund_id, limit=5)
            rec_items = rec_res.get("items", [])
            if isinstance(rec_items, list) and rec_items:
                receipt_status = str(rec_items[0].get("status", "pending"))
        except YooKassaMcpError as exc:
            logger.warning("Failed to fetch refund receipt for %s: %s", refund_id, exc)
            receipt_status = None

    if refund_id:
        db.merge(
            RefundCache(
                tenant_id=tenant.id,
                id=refund_id,
                payment_id=payload.payment_id,
                status=refund_status,
                amount_value=requested,
                amount_currency=currency,
                description=payload.reason[:250],
                created_at=utc_now(),
                synced_at=utc_now(),
            )
        )
    db.commit()

    return {
        "mode": "executed",
        "refund_id": refund_id,
        "payment_id": payload.payment_id,
        "status": refund_status,
        "amount_value": f"{requested:.2f}",
        "currency": currency,
        "channel": channel,
        "receipt_status": receipt_status,
        "approved_by": verified_operator,
        "idempotence_key": idem_key,
    }
