"""Proactive Cash-Guard worker and atomic server-side HITL execution via YooKassa MCP."""

from __future__ import annotations

import logging
import time
from datetime import timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.finance_engine.cashflow import compute_cashflow_forecast
from app.finance_engine.optimizer import generate_recovery_action_plan
from app.mcp_client.capabilities import build_receipt_54fz
from app.mcp_client.yookassa_mcp import YooKassaMcpClient, YooKassaMcpError
from app.memory.protocol import DOMAIN_ACTION_EPISODES, DOMAIN_COUNTERPARTY, MemoryProvider
from app.models.db import (
    ActionItem,
    ActionPlan,
    Counterparty,
    InvoiceCache,
    PaymentCache,
    Tenant,
    q_money,
    utc_now,
)
from app.security.policy_guard import PolicyGuard, PolicyViolationError
from app.services.sync_service import normalize_description, record_audit_log

logger = logging.getLogger(__name__)


async def run_cash_guard_tick(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    horizon_days: int = 14,
) -> dict[str, Any]:
    """Proactively detect cash gaps & recoverable declines and prepare draft_auto plan."""
    started = time.perf_counter()
    forecast = compute_cashflow_forecast(db, tenant=tenant, horizon_days=horizon_days)
    plan = await generate_recovery_action_plan(
        db,
        tenant=tenant,
        memory_provider=memory_provider,
        horizon_days=horizon_days,
        plan_status="draft_auto",
    )
    elapsed = int((time.perf_counter() - started) * 1000)
    record_audit_log(
        db,
        tenant_id=tenant.id,
        target="cash_guard",
        method_name="proactive_risk_scan",
        request_sanitized={"horizon_days": horizon_days},
        response_summary={
            "has_gap": forecast.cash_gap_alert.has_gap,
            "deficit": f"{forecast.cash_gap_alert.max_deficit_amount:.2f}",
            "plan_id": plan.id,
            "items_count": len(plan.items),
        },
        is_error=False,
        duration_ms=elapsed,
    )
    db.commit()
    return {
        "has_gap": forecast.cash_gap_alert.has_gap,
        "deficit_amount": f"{forecast.cash_gap_alert.max_deficit_amount:.2f}",
        "plan_id": plan.id,
        "items_count": len(plan.items),
        "duration_ms": elapsed,
    }


def _find_counterparty_contact(
    db: Session, *, tenant_id: str, slug: str
) -> tuple[str | None, str | None]:
    cp = db.scalar(
        select(Counterparty).where(
            Counterparty.tenant_id == tenant_id,
            Counterparty.slug == slug,
        )
    )
    if cp is None:
        return None, None
    return cp.email, cp.phone


async def execute_action_plan_hitl(
    db: Session,
    *,
    tenant: Tenant,
    plan: ActionPlan,
    mcp_client: YooKassaMcpClient,
    memory_provider: MemoryProvider,
    verified_operator: str | None,
    confirm: bool,
) -> dict[str, Any]:
    """Validate PolicyGuard + HITL, acquire atomic DB lock, and call YooKassa MCP."""
    PolicyGuard.validate_hitl_approval(
        tenant=tenant,
        confirm=confirm,
        verified_operator=verified_operator,
    )

    items = list(
        db.scalars(
            select(ActionItem)
            .where(ActionItem.plan_id == plan.id, ActionItem.tenant_id == tenant.id)
            .order_by(ActionItem.id.asc())
        ).all()
    )

    # Idempotent early return if plan is already executed/closed and no queued items remain
    has_queued = any(it.selected and it.execution_status == "queued" for it in items)
    if plan.status in ("executed", "closed") and not has_queued:
        return {
            "plan_id": plan.id,
            "plan_status": plan.status,
            "approved_by": plan.approved_by,
            "executed_count": 0,
            "failed_count": 0,
            "items": [
                {
                    "id": it.id,
                    "counterparty_slug": it.counterparty_slug,
                    "action_kind": it.action_kind,
                    "mcp_object_id": it.mcp_object_id,
                    "payment_link": it.payment_link,
                    "execution_status": it.execution_status,
                    "error_message": it.error_message,
                }
                for it in items
            ],
        }

    plan.approved_by = verified_operator or "auto_policy_disabled"
    plan.approved_at = utc_now()
    plan.status = "approved"
    db.commit()

    executed_count = 0
    failed_count = 0
    item_results: list[dict[str, Any]] = []

    for item in items:
        if not item.selected:
            item.execution_status = "skipped"
            db.commit()
            continue

        # Atomic DB lock: transition queued -> executing prevents duplicate execution on retries
        lock_res = db.execute(
            update(ActionItem)
            .where(
                ActionItem.id == item.id,
                ActionItem.tenant_id == tenant.id,
                ActionItem.execution_status == "queued",
            )
            .values(execution_status="executing")
        )
        db.commit()
        locked_rows = int(getattr(lock_res, "rowcount", 0) or 0)
        if locked_rows == 0:
            item_results.append(
                {
                    "id": item.id,
                    "counterparty_slug": item.counterparty_slug,
                    "mcp_object_id": item.mcp_object_id,
                    "payment_link": item.payment_link,
                    "execution_status": item.execution_status,
                }
            )
            continue

        db.refresh(item)
        try:
            clean_desc = PolicyGuard.validate_description(item.description)
            PolicyGuard.validate_amount_bounds(item.final_amount, tenant=tenant)
            PolicyGuard.validate_discount(
                original_amount=item.original_amount,
                final_amount=item.final_amount,
                tenant=tenant,
                item_id=item.id,
            )
            PolicyGuard.validate_no_duplicate_action(
                db,
                tenant_id=tenant.id,
                dedup_key=item.dedup_key,
                exclude_item_id=item.id,
            )
            cp_email, cp_phone = _find_counterparty_contact(
                db, tenant_id=tenant.id, slug=item.counterparty_slug
            )
            rec_email, rec_phone = PolicyGuard.resolve_receipt_customer(
                tenant=tenant,
                counterparty_email=cp_email,
                counterparty_phone=cp_phone,
            )
            receipt = (
                build_receipt_54fz(
                    amount_value=item.final_amount,
                    currency=tenant.currency,
                    description=clean_desc,
                    customer_email=rec_email,
                    customer_phone=rec_phone,
                    tax_system_code=tenant.tax_system_code,
                    vat_code=tenant.default_vat_code,
                )
                if tenant.send_receipts
                else None
            )

            now_ts = utc_now()
            expires_dt = now_ts + timedelta(hours=item.expires_hours)
            if item.action_kind == "create_invoice":
                PolicyGuard.validate_expires_at(expires_dt, now=now_ts)
                cart = item.cart_json or [
                    {
                        "description": clean_desc,
                        "price": {
                            "value": f"{item.original_amount:.2f}",
                            "currency": tenant.currency,
                        },
                        "quantity": 1,
                    }
                ]
                try:
                    inv_resp = await mcp_client.create_invoice(
                        amount=item.final_amount,
                        cart=cart,
                        expires_at=expires_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                        currency=tenant.currency,
                        description=clean_desc,
                        receipt=receipt,
                    )
                    obj_id = str(inv_resp.get("id", "")).strip()
                    if not obj_id:
                        raise YooKassaMcpError(
                            "YooKassa MCP create_invoice returned empty object id."
                        )
                    link = str(inv_resp.get("url") or inv_resp.get("confirmation_url") or "")
                    item.mcp_object_id = obj_id
                    item.payment_link = link
                    item.execution_status = "created"
                    db.merge(
                        InvoiceCache(
                            tenant_id=tenant.id,
                            id=obj_id,
                            status=str(inv_resp.get("status", "pending")),
                            amount_value=item.final_amount,
                            original_amount_value=item.original_amount,
                            amount_currency=tenant.currency,
                            url=link,
                            description=clean_desc,
                            cart_json=cart,
                            expires_at=expires_dt,
                            counterparty_slug=item.counterparty_slug,
                            source_action_item_id=item.id,
                            created_at=utc_now(),
                            synced_at=utc_now(),
                        )
                    )
                except YooKassaMcpError as exc:
                    if not exc.is_forbidden:
                        raise
                    # Automatic test_fallback to create_payment on standard stores
                    tenant.store_mode = "test_fallback"
                    pay_resp = await mcp_client.create_payment(
                        amount=item.final_amount,
                        currency=tenant.currency,
                        description=clean_desc,
                        receipt=receipt,
                    )
                    obj_id = str(pay_resp.get("id", "")).strip()
                    if not obj_id:
                        raise YooKassaMcpError(
                            "YooKassa MCP create_payment fallback returned empty object id."
                        ) from exc
                    link = str(pay_resp.get("confirmation_url") or pay_resp.get("url") or "")
                    item.action_kind = "create_payment"
                    item.mcp_object_id = obj_id
                    item.payment_link = link
                    item.execution_status = "created"
                    db.merge(
                        PaymentCache(
                            tenant_id=tenant.id,
                            id=obj_id,
                            status=str(pay_resp.get("status", "pending")),
                            amount_value=item.final_amount,
                            amount_currency=tenant.currency,
                            description=clean_desc,
                            confirmation_url=link,
                            counterparty_slug=item.counterparty_slug,
                            source_action_item_id=item.id,
                            created_at=utc_now(),
                            synced_at=utc_now(),
                        )
                    )
            else:
                pay_resp = await mcp_client.create_payment(
                    amount=item.final_amount,
                    currency=tenant.currency,
                    description=clean_desc,
                    receipt=receipt,
                )
                obj_id = str(pay_resp.get("id", "")).strip()
                if not obj_id:
                    raise YooKassaMcpError(
                        "YooKassa MCP create_payment returned empty object id."
                    )
                link = str(pay_resp.get("confirmation_url") or pay_resp.get("url") or "")
                item.mcp_object_id = obj_id
                item.payment_link = link
                item.execution_status = "created"
                db.merge(
                    PaymentCache(
                        tenant_id=tenant.id,
                        id=obj_id,
                        status=str(pay_resp.get("status", "pending")),
                        amount_value=item.final_amount,
                        amount_currency=tenant.currency,
                        description=clean_desc,
                        confirmation_url=link,
                        counterparty_slug=item.counterparty_slug,
                        source_action_item_id=item.id,
                        created_at=utc_now(),
                        synced_at=utc_now(),
                    )
                )

            executed_count += 1
            db.commit()
        except (PolicyViolationError, YooKassaMcpError, ValueError) as exc:
            db.rollback()
            item = db.get(ActionItem, item.id) or item
            item.execution_status = "failed"
            item.error_message = str(exc)[:500]
            failed_count += 1
            db.commit()
        except Exception as exc:  # noqa: BLE001 — never leave item stuck in 'executing'
            logger.exception("Unexpected error executing ActionItem %s", item.id)
            db.rollback()
            item = db.get(ActionItem, item.id) or item
            item.execution_status = "failed"
            item.error_message = f"Unexpected execution error: {exc}"[:500]
            failed_count += 1
            db.commit()

        item_results.append(
            {
                "id": item.id,
                "counterparty_slug": item.counterparty_slug,
                "action_kind": item.action_kind,
                "mcp_object_id": item.mcp_object_id,
                "payment_link": item.payment_link,
                "execution_status": item.execution_status,
                "error_message": item.error_message,
            }
        )

    if executed_count > 0 and failed_count == 0:
        plan.status = "executed"
    elif executed_count > 0:
        plan.status = "partially_executed"
    elif failed_count > 0:
        plan.status = "failed"
    db.commit()

    if executed_count > 0:
        await memory_provider.memorize(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_ACTION_EPISODES,
            topic=plan.id[:12],
            text=(
                f"План {plan.id[:8]} одобрен ({plan.approved_by}): выставлено {executed_count} "
                f"ссылок через MCP ЮKassa на сумму {plan.expected_recovery_amount:.2f} "
                f"{tenant.currency}."
            ),
        )
        for item in items:
            if item.execution_status == "created" and item.description:
                cp_obj = db.scalar(
                    select(Counterparty).where(
                        Counterparty.tenant_id == tenant.id,
                        Counterparty.slug == item.counterparty_slug,
                    )
                )
                cp_label = cp_obj.name if cp_obj is not None else item.counterparty_slug
                await memory_provider.memorize(
                    tenant_workspace=tenant.workspace_path,
                    domain=DOMAIN_COUNTERPARTY,
                    topic=f"invoice_{item.counterparty_slug[:40]}",
                    text=(
                        f"Контрагент {cp_label} ({item.counterparty_slug}): "
                        f"назначение платежа «{item.description}», сумма "
                        f"{item.final_amount:.2f} {tenant.currency} "
                        f"(скидка {item.discount_pct:.0f}%)."
                    ),
                )

    return {
        "plan_id": plan.id,
        "plan_status": plan.status,
        "approved_by": plan.approved_by,
        "executed_count": executed_count,
        "failed_count": failed_count,
        "items": item_results,
    }


async def verify_action_plan_payments(
    db: Session,
    *,
    tenant: Tenant,
    plan: ActionPlan,
    mcp_client: YooKassaMcpClient,
    memory_provider: MemoryProvider,
) -> dict[str, Any]:
    """Poll get_invoice/get_payment + get_receipts for executed items and update memory."""
    items = list(
        db.scalars(
            select(ActionItem).where(
                ActionItem.plan_id == plan.id,
                ActionItem.tenant_id == tenant.id,
                ActionItem.execution_status == "created",
                ActionItem.mcp_object_id.is_not(None),
            )
        ).all()
    )

    newly_paid = 0
    recovered = Decimal("0.00")
    memory_updates: list[str] = []
    receipt_statuses: dict[str, str] = {}

    for item in items:
        obj_id = item.mcp_object_id
        if not obj_id:
            continue
        try:
            if item.action_kind == "create_invoice":
                data = await mcp_client.get_invoice(obj_id)
                status = str(data.get("status", "pending"))
                inv = db.get(InvoiceCache, (tenant.id, obj_id))
                if inv is not None:
                    inv.status = status
                    inv.synced_at = utc_now()
                    p_det = data.get("payment_details")
                    if isinstance(p_det, dict) and p_det.get("id"):
                        inv.linked_payment_id = str(p_det["id"])
                        inv.linked_payment_status = str(p_det.get("status", status))
                linked_pid = inv.linked_payment_id if inv else None
            else:
                data = await mcp_client.get_payment(obj_id)
                status = str(data.get("status", "pending"))
                pay = db.get(PaymentCache, (tenant.id, obj_id))
                if pay is not None:
                    pay.status = status
                    pay.synced_at = utc_now()
                linked_pid = obj_id
        except YooKassaMcpError as exc:
            logger.warning("Failed to poll status for %s: %s", obj_id, exc)
            continue

        if status == "succeeded":
            item.execution_status = "paid"
            newly_paid += 1
            recovered = q_money(recovered + item.final_amount)

            # Closed-loop: ensure realized succeeded PaymentCache exists with source_action_item_id
            # so cashflow B_0 and rescued_gmv_rub immediately reflect the paid invoice/link!
            realized_pid = linked_pid or (
                obj_id if item.action_kind != "create_invoice" else f"inv_pay_{obj_id}"
            )
            existing_pay = db.get(PaymentCache, (tenant.id, realized_pid))
            now_verified = utc_now()
            if existing_pay is None:
                db.add(
                    PaymentCache(
                        tenant_id=tenant.id,
                        id=realized_pid,
                        status="succeeded",
                        amount_value=item.final_amount,
                        amount_currency=tenant.currency,
                        description=item.description,
                        payment_method="sbp"
                        if item.candidate_source == "canceled_payment"
                        else "invoice",
                        confirmation_url=item.payment_link,
                        counterparty_slug=item.counterparty_slug,
                        source_action_item_id=item.id,
                        created_at=now_verified,
                        synced_at=now_verified,
                    )
                )
            else:
                existing_pay.status = "succeeded"
                existing_pay.amount_value = item.final_amount
                if not existing_pay.description and item.description:
                    existing_pay.description = item.description[:255]
                    n_desc, n_hash = normalize_description(existing_pay.description)
                    existing_pay.normalized_desc = n_desc
                    existing_pay.normalized_desc_hash = n_hash
                if existing_pay.source_action_item_id is None:
                    existing_pay.source_action_item_id = item.id
                if not existing_pay.counterparty_slug:
                    existing_pay.counterparty_slug = item.counterparty_slug
                existing_pay.synced_at = now_verified

            if linked_pid:
                try:
                    rec_data = await mcp_client.get_receipts(payment_id=linked_pid, limit=5)
                    rec_items = rec_data.get("items", [])
                    if isinstance(rec_items, list) and rec_items:
                        receipt_statuses[obj_id] = str(rec_items[0].get("status", "pending"))
                except YooKassaMcpError as exc:
                    logger.warning(
                        "Failed to fetch 54-FZ receipts for payment %s: %s", linked_pid, exc
                    )

            fact = (
                f"Контрагент {item.counterparty_slug} оплатил ссылку на "
                f"{item.final_amount:.2f} {tenant.currency} со скидкой {item.discount_pct:.2f}%."
            )
            await memory_provider.memorize(
                tenant_workspace=tenant.workspace_path,
                domain=DOMAIN_COUNTERPARTY,
                topic=item.counterparty_slug,
                text=fact,
            )
            memory_updates.append(fact)

    if newly_paid > 0:
        remaining = list(
            db.scalars(
                select(ActionItem).where(
                    ActionItem.plan_id == plan.id,
                    ActionItem.execution_status.in_(("queued", "created")),
                )
            ).all()
        )
        if not remaining:
            plan.status = "closed"

    db.commit()
    updated_fc = compute_cashflow_forecast(db, tenant=tenant, horizon_days=14)
    return {
        "newly_paid_count": newly_paid,
        "recovered_amount": f"{recovered:.2f}",
        "updated_forecast_has_gap": updated_fc.cash_gap_alert.has_gap,
        "receipt_statuses": receipt_statuses,
        "memory_updates": memory_updates,
    }
