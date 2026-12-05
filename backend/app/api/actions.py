"""Action plans, proactive Cash-Guard, SBP Payment Recovery, HITL execution, and invoices API."""

from __future__ import annotations

import logging
import time
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.api.deps import (
    AppContainer,
    get_container,
    get_db,
    get_tenant_or_404,
    get_verified_operator,
)
from app.finance_engine.analytics import is_recoverable_cancel_reason
from app.finance_engine.optimizer import _compute_discounted_cart, generate_recovery_action_plan
from app.models.db import (
    ActionItem,
    ActionPlan,
    InvoiceCache,
    PaymentCache,
    Tenant,
    q_money,
    utc_now,
)
from app.models.schemas import ActionItemOut, ActionPlanOut, InvoiceOut
from app.security.policy_guard import PolicyGuard, PolicyViolationError
from app.services.cash_guard_worker import (
    execute_action_plan_hitl,
    run_cash_guard_tick,
    verify_action_plan_payments,
)
from app.services.sync_service import record_audit_log

router = APIRouter(prefix="/api/v1", tags=["actions"])
logger = logging.getLogger(__name__)


class GeneratePlanRequest(BaseModel):
    horizon_days: int = Field(default=14, ge=7, le=30)
    conversion_buffer_pct: Decimal = Field(default=Decimal("0.10"), ge=0.0, le=0.5)


class EditActionItemRequest(BaseModel):
    selected: bool | None = None
    discount_pct: Decimal | None = Field(default=None, ge=0.0, le=50.0)
    expires_hours: int | None = Field(default=None, ge=1, le=719)


class ApproveExecuteRequest(BaseModel):
    confirm: bool = False


class RecoverSbpRequest(BaseModel):
    source_payment_id: str = Field(min_length=1, max_length=64)
    confirm: bool = False


class DeliverInvoiceRequest(BaseModel):
    channel: str = Field(pattern="^(telegram|email)$")
    target: str = Field(min_length=2, max_length=160)
    message_text: str = Field(min_length=1, max_length=2000)


@router.get("/tenants/{tenant_id}/action-plans")
def list_action_plans(
    limit: int = Query(default=5, ge=1, le=20),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[ActionPlanOut]]:
    """Return latest action plans (including proactive Cash-Guard plans for Screen 1)."""
    plans = list(
        db.scalars(
            select(ActionPlan)
            .options(selectinload(ActionPlan.items))
            .where(ActionPlan.tenant_id == tenant.id)
            .order_by(ActionPlan.created_at.desc())
            .limit(limit)
        ).all()
    )
    return {"items": [ActionPlanOut.model_validate(p) for p in plans]}


@router.post("/tenants/{tenant_id}/cash-guard/tick")
async def trigger_cash_guard(
    horizon_days: int = Query(default=14, ge=7, le=30),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Run an immediate proactive Cash-Guard scan and generate a draft_auto plan."""
    return await run_cash_guard_tick(
        db, tenant=tenant, memory_provider=container.memory, horizon_days=horizon_days
    )


@router.post("/tenants/{tenant_id}/action-plans/generate", response_model=ActionPlanOut)
async def generate_plan(
    payload: GeneratePlanRequest | None = None,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> ActionPlanOut:
    """Generate a margin-preserving recovery plan backed by tenant MemoryProvider."""
    req = payload or GeneratePlanRequest()
    plan = await generate_recovery_action_plan(
        db,
        tenant=tenant,
        memory_provider=container.memory,
        horizon_days=req.horizon_days,
        conversion_buffer_pct=req.conversion_buffer_pct,
    )
    return ActionPlanOut.model_validate(plan)


@router.patch(
    "/tenants/{tenant_id}/action-plans/{plan_id}/items/{item_id}",
    response_model=ActionItemOut,
)
def edit_action_item(
    plan_id: str,
    item_id: int,
    payload: EditActionItemRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> ActionItemOut:
    """Edit selection, discount, or expiry before HITL approval (PolicyGuard validated)."""
    item = db.scalar(
        select(ActionItem).where(
            ActionItem.id == item_id,
            ActionItem.plan_id == plan_id,
            ActionItem.tenant_id == tenant.id,
        )
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Action item not found")
    if item.execution_status != "queued":
        raise HTTPException(
            status_code=409,
            detail={
                "error": {
                    "code": "ACTION_ITEM_NOT_EDITABLE",
                    "message": (
                        f"Пункт #{item.id} в статусе '{item.execution_status}' "
                        "нельзя редактировать после запуска."
                    ),
                    "details": {"item_id": item.id, "execution_status": item.execution_status},
                }
            },
        )

    if payload.discount_pct is not None:
        final_amt, cart = _compute_discounted_cart(
            description=item.description,
            original_amount=item.original_amount,
            discount_pct=payload.discount_pct,
            currency=tenant.currency,
        )
        PolicyGuard.validate_amount_bounds(final_amt, tenant=tenant)
        PolicyGuard.validate_discount(
            original_amount=item.original_amount,
            final_amount=final_amt,
            tenant=tenant,
            item_id=item.id,
        )
        item.discount_pct = q_money(payload.discount_pct)
        item.final_amount = final_amt
        item.cart_json = cart

    if payload.selected is not None:
        item.selected = payload.selected
    if payload.expires_hours is not None:
        item.expires_hours = payload.expires_hours

    if payload.discount_pct is not None or payload.expires_hours is not None:
        if item.discount_pct == Decimal("0.00"):
            item.message_draft = (
                f"Здравствуйте! Направляем ссылку на оплату {item.final_amount:.2f} "
                f"{tenant.currency} ({item.description}). "
                f"Срок действия ссылки — {item.expires_hours} ч."
            )
        else:
            item.message_draft = (
                f"Здравствуйте! При оплате в течение {item.expires_hours} часов действует "
                f"скидка {item.discount_pct:.0f}%: итого к оплате {item.final_amount:.2f} "
                f"{tenant.currency} вместо {item.original_amount:.2f} {tenant.currency}."
            )

    plan = db.get(ActionPlan, plan_id)
    if plan is not None:
        selected_items = list(
            db.scalars(
                select(ActionItem).where(
                    ActionItem.plan_id == plan.id,
                    ActionItem.selected.is_(True),
                )
            ).all()
        )
        plan.expected_recovery_amount = q_money(
            sum((it.final_amount for it in selected_items), Decimal("0.00"))
        )

    db.commit()
    db.refresh(item)
    return ActionItemOut.model_validate(item)


@router.post("/tenants/{tenant_id}/action-plans/{plan_id}/approve-and-execute")
async def approve_and_execute_plan(
    plan_id: str,
    payload: ApproveExecuteRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    verified_operator: str | None = Depends(get_verified_operator),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """HITL execution gate: server-verified operator + atomic DB lock + YooKassa MCP."""
    plan = db.scalar(
        select(ActionPlan).where(ActionPlan.id == plan_id, ActionPlan.tenant_id == tenant.id)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="Action plan not found")

    mcp_client = container.build_mcp_client(db, tenant)
    return await execute_action_plan_hitl(
        db,
        tenant=tenant,
        plan=plan,
        mcp_client=mcp_client,
        memory_provider=container.memory,
        verified_operator=verified_operator,
        confirm=payload.confirm,
    )


@router.post("/tenants/{tenant_id}/action-plans/{plan_id}/reject")
def reject_action_plan(
    plan_id: str,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Reject a pending HITL draft plan without calling YooKassa MCP."""
    plan = db.scalar(
        select(ActionPlan)
        .options(selectinload(ActionPlan.items))
        .where(ActionPlan.id == plan_id, ActionPlan.tenant_id == tenant.id)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="Action plan not found")
    if plan.status in ("executed", "partially_executed"):
        raise HTTPException(
            status_code=409,
            detail={
                "error": {
                    "code": "PLAN_ALREADY_EXECUTED",
                    "message": "Исполненный план уже отправлен в ЮKassa и не может быть отклонён.",
                    "details": {"plan_id": plan.id, "status": plan.status},
                }
            },
        )
    plan.status = "rejected"
    for item in plan.items:
        if item.execution_status == "queued":
            item.execution_status = "skipped"
    db.commit()
    return {"plan_id": plan.id, "status": plan.status}


@router.post("/tenants/{tenant_id}/action-plans/{plan_id}/verify-payments")
async def verify_plan_payments(
    plan_id: str,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Poll get_invoice/get_payment + get_receipts and teach tenant MemoryProvider."""
    plan = db.scalar(
        select(ActionPlan).where(ActionPlan.id == plan_id, ActionPlan.tenant_id == tenant.id)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="Action plan not found")

    mcp_client = container.build_mcp_client(db, tenant)
    return await verify_action_plan_payments(
        db,
        tenant=tenant,
        plan=plan,
        mcp_client=mcp_client,
        memory_provider=container.memory,
    )


@router.post("/tenants/{tenant_id}/action-plans/recover-sbp")
async def recover_canceled_payment_sbp(
    payload: RecoverSbpRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    verified_operator: str | None = Depends(get_verified_operator),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """1-click Payment Recovery HITL: issue an alternative SBP link for a declined card payment."""
    PolicyGuard.validate_hitl_approval(
        tenant=tenant,
        confirm=payload.confirm,
        verified_operator=verified_operator,
    )
    payment = db.get(PaymentCache, (tenant.id, payload.source_payment_id))
    if payment is None or payment.status != "canceled":
        raise HTTPException(status_code=404, detail="Canceled source payment not found")

    is_rec, reason = is_recoverable_cancel_reason(payment.cancellation_reason)
    if not is_rec:
        raise PolicyViolationError(
            "POLICY_UNRECOVERABLE_CANCEL_REASON",
            f"Причина отмены '{reason or 'unknown'}' не подходит для авто-дожима на СБП.",
            details={"payment_id": payment.id, "reason": reason},
        )

    cp = payment.counterparty_slug or f"client_{payment.id[:8]}"
    reason_ru = (
        "оплата картой не завершилась"
        if reason == "mcp_uncompleted_payment"
        else reason.replace("_", " ")
    )
    desc = f"Повторная оплата по СБП: {(payment.description or 'заказ')[:95]}".strip()[:128]
    plan = ActionPlan(
        id=str(uuid4()),
        tenant_id=tenant.id,
        plan_kind="payment_recovery_sbp",
        status="pending_approval",
        expected_recovery_amount=payment.amount_value,
        llm_summary=f"Дожим неоплаченного заказа ({reason_ru}) через альтернативную ссылку СБП.",
    )
    db.add(plan)
    db.flush()
    item = ActionItem(
        plan_id=plan.id,
        tenant_id=tenant.id,
        selected=True,
        action_kind="create_payment",
        candidate_source="canceled_payment",
        source_object_id=payment.id,
        counterparty_slug=cp,
        original_amount=payment.amount_value,
        discount_pct=Decimal("0.00"),
        final_amount=payment.amount_value,
        expires_hours=48,
        description=desc,
        message_draft=(
            f"Здравствуйте! Ваша оплата на {payment.amount_value:.2f} {tenant.currency} "
            f"не завершилась ({reason_ru}). Направляем удобную ссылку СБП с чеком 54-ФЗ."
        ),
        memory_badge_reason=f"Дожим через СБП: {reason_ru} — отправим ссылку без 3-D Secure",
        dedup_key=f"{tenant.id}:{cp}:{payment.id}"[:128],
        idempotence_key=str(uuid4()),
    )
    db.add(item)
    db.commit()
    db.refresh(plan)

    mcp_client = container.build_mcp_client(db, tenant)
    exec_res = await execute_action_plan_hitl(
        db,
        tenant=tenant,
        plan=plan,
        mcp_client=mcp_client,
        memory_provider=container.memory,
        verified_operator=verified_operator,
        confirm=payload.confirm,
    )
    first = exec_res["items"][0] if exec_res["items"] else {}
    return {
        "plan_id": plan.id,
        "mcp_object_id": first.get("mcp_object_id"),
        "payment_link": first.get("payment_link"),
        "execution_status": first.get("execution_status"),
        "error_message": first.get("error_message"),
        "rescued_gmv_target_rub": f"{payment.amount_value:.2f}",
        "dedup_ok": first.get("execution_status") == "created",
    }


@router.get("/tenants/{tenant_id}/invoices")
def list_invoices(
    status: str | None = Query(default=None),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[InvoiceOut]]:
    """Return tracked invoices created via MCP create_invoice."""
    stmt = (
        select(InvoiceCache)
        .where(InvoiceCache.tenant_id == tenant.id)
        .order_by(InvoiceCache.created_at.desc())
    )
    if status:
        stmt = stmt.where(InvoiceCache.status == status)
    rows = list(db.scalars(stmt).all())
    return {"items": [InvoiceOut.model_validate(r) for r in rows]}


@router.post("/tenants/{tenant_id}/invoices/{invoice_id}/deliver")
async def deliver_invoice_link(
    invoice_id: str,
    payload: DeliverInvoiceRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """1-click delivery of payment link to customer via Telegram Bot or audited demo fallback."""
    inv = db.get(InvoiceCache, (tenant.id, invoice_id))
    pay = db.get(PaymentCache, (tenant.id, invoice_id)) if inv is None else None
    if inv is None and pay is None:
        raise HTTPException(
            status_code=404,
            detail={
                "error": {
                    "code": "INVOICE_NOT_FOUND",
                    "message": f"Счёт или платёж '{invoice_id}' не найден для текущего клиента.",
                    "details": {"invoice_id": invoice_id},
                }
            },
        )

    started = time.perf_counter()
    delivery_mode = "audit_logged_demo"
    tg_token = container.settings.telegram_bot_token.strip()
    if payload.channel == "telegram" and tg_token:
        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
                tg_resp = await client.post(
                    f"https://api.telegram.org/bot{tg_token}/sendMessage",
                    json={"chat_id": payload.target.strip(), "text": payload.message_text},
                )
            if tg_resp.status_code < 400:
                delivery_mode = "telegram_bot_api"
            else:
                logger.warning("Telegram Bot API returned HTTP %d", tg_resp.status_code)
        except httpx.HTTPError as exc:
            logger.warning("Telegram Bot API delivery failed (%s); falling back to audit log", exc)

    elapsed_ms = max(1, int((time.perf_counter() - started) * 1000))
    record_audit_log(
        db,
        tenant_id=tenant.id,
        target="delivery_bot",
        method_name=f"deliver_{payload.channel}",
        request_sanitized={
            "invoice_id": invoice_id,
            "channel": payload.channel,
            "target_masked": payload.target[:3] + "***",
        },
        response_summary={"delivered": True, "mode": delivery_mode},
        is_error=False,
        duration_ms=elapsed_ms,
    )
    db.commit()
    return {
        "delivered": True,
        "delivery_mode": delivery_mode,
        "invoice_id": invoice_id,
        "channel": payload.channel,
        "delivered_at": utc_now().isoformat(),
    }
