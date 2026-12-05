"""Cursor-paginated sync worker for YooKassa MCP payments, refunds, and tracked invoices."""

from __future__ import annotations

import hashlib
import logging
import re
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.mcp_client.yookassa_mcp import YooKassaMcpClient, YooKassaMcpError
from app.models.db import (
    InvoiceCache,
    McpAuditLog,
    PaymentCache,
    RefundCache,
    Tenant,
    q_money,
    utc_now,
)

logger = logging.getLogger(__name__)

MAX_SYNC_PAGES = 25


class SyncResult(BaseModel):
    """Summary returned after syncing a tenant against YooKassa MCP."""

    payments_fetched: int = 0
    refunds_fetched: int = 0
    invoices_refreshed: int = 0
    store_mode: str = "unknown"
    duration_ms: int = 0


def normalize_description(description: str | None) -> tuple[str | None, str | None]:
    """Normalize payment description (mask numbers as <NUM>) and compute SHA-256 hash."""
    if not description or not description.strip():
        return None, None
    collapsed = " ".join(description.strip().lower().split())
    masked = re.sub(r"\d+", "<NUM>", collapsed)[:255]
    digest = hashlib.sha256(masked.encode("utf-8")).hexdigest()
    return masked, digest


def _parse_iso_dt(raw: Any) -> datetime:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo is not None else raw.replace(tzinfo=UTC)
    if isinstance(raw, str) and raw.strip():
        cleaned = raw.strip().replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(cleaned)
            return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
        except ValueError as exc:
            logger.warning(
                "Failed to parse ISO datetime %r; falling back to utc_now(): %s", raw, exc
            )
    return utc_now()


def _extract_payment_method(item: dict[str, Any]) -> tuple[str | None, str | None]:
    pm = item.get("payment_method")
    pm_id = item.get("payment_method_id")
    if isinstance(pm, dict):
        pm_type = pm.get("type")
        if not pm_id:
            pm_id = pm.get("id")
        return (str(pm_type) if pm_type else None, str(pm_id) if pm_id else None)
    if isinstance(pm, str):
        return pm, (str(pm_id) if pm_id else None)
    return None, (str(pm_id) if pm_id else None)


def _extract_cancellation_reason(item: dict[str, Any]) -> str | None:
    reason = item.get("cancellation_reason")
    if isinstance(reason, str) and reason.strip():
        return reason.strip()[:64]
    details = item.get("cancellation_details")
    if isinstance(details, dict):
        r = details.get("reason")
        if isinstance(r, str) and r.strip():
            return r.strip()[:64]
    return None


def _extract_confirmation_url(item: dict[str, Any]) -> str | None:
    direct = item.get("confirmation_url")
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    conf = item.get("confirmation")
    if isinstance(conf, dict):
        url = conf.get("confirmation_url")
        if isinstance(url, str) and url.strip():
            return url.strip()
    return None


def record_audit_log(
    db: Session,
    *,
    tenant_id: str,
    target: str,
    method_name: str,
    request_sanitized: dict[str, Any],
    response_summary: dict[str, Any] | None,
    is_error: bool,
    duration_ms: int,
) -> None:
    """Persist a sanitized audit entry for Live MCP Inspector."""
    db.add(
        McpAuditLog(
            tenant_id=tenant_id,
            target=target,
            method_name=method_name,
            request_sanitized_json=request_sanitized,
            response_summary_json=response_summary,
            is_error=is_error,
            duration_ms=duration_ms,
        )
    )


async def sync_tenant_from_mcp(
    db: Session,
    *,
    tenant: Tenant,
    mcp_client: YooKassaMcpClient,
    days_back: int = 30,
) -> SyncResult:
    """Sync payments, refunds, and pending tracked invoices for a single tenant."""
    started = time.perf_counter()
    since_iso = (utc_now() - timedelta(days=max(1, days_back))).strftime("%Y-%m-%dT%H:%M:%SZ")

    # 1. Probe capabilities & refresh store mode
    caps = await mcp_client.probe_capabilities()
    tenant.store_mode = caps.store_mode
    tenant.mcp_capabilities_json = caps.available_tools

    # 2. Cursor-paginated payments sync
    # Preload invoice -> (source_action_item_id, counterparty_slug, description) map
    linked_inv_rows = list(
        db.scalars(
            select(InvoiceCache).where(
                InvoiceCache.tenant_id == tenant.id,
                InvoiceCache.linked_payment_id.is_not(None),
            )
        ).all()
    )
    inv_attr_by_pid: dict[str, tuple[int | None, str | None, str | None]] = {
        inv.linked_payment_id: (inv.source_action_item_id, inv.counterparty_slug, inv.description)
        for inv in linked_inv_rows
        if inv.linked_payment_id
    }

    payments_count = 0
    cursor: str | None = None
    seen_cursors: set[str] = set()
    seen_payments: dict[str, PaymentCache] = {}
    for _ in range(MAX_SYNC_PAGES):
        page = await mcp_client.get_payments(created_at_gte=since_iso, limit=100, cursor=cursor)
        items = page.get("items", [])
        if not isinstance(items, list):
            break
        for raw in items:
            if not isinstance(raw, dict) or not raw.get("id"):
                continue
            pid = str(raw["id"])
            amt_obj = raw.get("amount") or {}
            amt_val = q_money(Decimal(str(amt_obj.get("value", "0.00"))))
            amt_cur = str(amt_obj.get("currency", tenant.currency))[:3]
            inv_action_id, inv_cp_slug, inv_desc = inv_attr_by_pid.get(pid, (None, None, None))
            desc_raw = str(raw["description"])[:255] if raw.get("description") else None
            desc = desc_raw or (inv_desc[:255] if inv_desc else None)
            norm_desc, norm_hash = normalize_description(desc)
            pm_type, pm_id = _extract_payment_method(raw)
            cancel_reason = _extract_cancellation_reason(raw)
            conf_url = _extract_confirmation_url(raw)
            created_at = _parse_iso_dt(raw.get("created_at"))

            existing = seen_payments.get(pid) or db.get(PaymentCache, (tenant.id, pid))
            if existing is None:
                obj = PaymentCache(
                    tenant_id=tenant.id,
                    id=pid,
                    status=str(raw.get("status", "pending")),
                    amount_value=amt_val,
                    amount_currency=amt_cur,
                    description=desc,
                    normalized_desc=norm_desc,
                    normalized_desc_hash=norm_hash,
                    payment_method=pm_type,
                    payment_method_id=pm_id,
                    cancellation_reason=cancel_reason,
                    confirmation_url=conf_url,
                    counterparty_slug=inv_cp_slug,
                    source_action_item_id=inv_action_id,
                    created_at=created_at,
                    synced_at=utc_now(),
                )
                db.add(obj)
                seen_payments[pid] = obj
            else:
                existing.status = str(raw.get("status", existing.status))
                existing.amount_value = amt_val
                if not existing.description and desc:
                    existing.description = desc
                    existing.normalized_desc = norm_desc
                    existing.normalized_desc_hash = norm_hash
                existing.payment_method = pm_type or existing.payment_method
                existing.payment_method_id = pm_id or existing.payment_method_id
                existing.cancellation_reason = cancel_reason or existing.cancellation_reason
                existing.confirmation_url = conf_url or existing.confirmation_url
                if existing.source_action_item_id is None and inv_action_id is not None:
                    existing.source_action_item_id = inv_action_id
                if not existing.counterparty_slug and inv_cp_slug:
                    existing.counterparty_slug = inv_cp_slug
                existing.synced_at = utc_now()
                seen_payments[pid] = existing
            payments_count += 1

        next_cur = page.get("next_cursor")
        if not next_cur or not isinstance(next_cur, str) or next_cur in seen_cursors:
            break
        seen_cursors.add(next_cur)
        cursor = next_cur

    # 3. Cursor-paginated refunds sync (gracefully skipped if store lacks permission)
    refunds_count = 0
    if "get_refunds" in caps.resolved_names:
        r_cursor: str | None = None
        seen_r_cursors: set[str] = set()
        seen_refunds: dict[str, RefundCache] = {}
        for _ in range(MAX_SYNC_PAGES):
            try:
                r_page = await mcp_client.get_refunds(
                    created_at_gte=since_iso, limit=100, cursor=r_cursor
                )
            except YooKassaMcpError as exc:
                if exc.is_forbidden:
                    logger.info(
                        "Tenant %s lacks get_refunds scope; skipping refunds sync", tenant.id
                    )
                    break
                raise

            r_items = r_page.get("items", [])
            if not isinstance(r_items, list):
                break
            for raw in r_items:
                if not isinstance(raw, dict) or not raw.get("id"):
                    continue
                rid = str(raw["id"])
                amt_obj = raw.get("amount") or {}
                amt_val = q_money(Decimal(str(amt_obj.get("value", "0.00"))))
                amt_cur = str(amt_obj.get("currency", tenant.currency))[:3]
                existing_r = seen_refunds.get(rid) or db.get(RefundCache, (tenant.id, rid))
                if existing_r is None:
                    r_obj = RefundCache(
                        tenant_id=tenant.id,
                        id=rid,
                        payment_id=str(raw.get("payment_id", "")),
                        status=str(raw.get("status", "pending")),
                        amount_value=amt_val,
                        amount_currency=amt_cur,
                        description=str(raw["description"])[:250]
                        if raw.get("description")
                        else None,
                        created_at=_parse_iso_dt(raw.get("created_at")),
                        synced_at=utc_now(),
                    )
                    db.add(r_obj)
                    seen_refunds[rid] = r_obj
                else:
                    existing_r.status = str(raw.get("status", existing_r.status))
                    existing_r.synced_at = utc_now()
                    seen_refunds[rid] = existing_r
                refunds_count += 1

            next_rc = r_page.get("next_cursor")
            if not next_rc or not isinstance(next_rc, str) or next_rc in seen_r_cursors:
                break
            seen_r_cursors.add(next_rc)
            r_cursor = next_rc

    # 4. Refresh active pending invoices via get_invoice (no get_invoices_list in MCP)
    invoices_refreshed = 0
    if "get_invoice" in caps.resolved_names:
        pending_invoices = list(
            db.scalars(
                select(InvoiceCache).where(
                    InvoiceCache.tenant_id == tenant.id,
                    InvoiceCache.status == "pending",
                )
            ).all()
        )
        for inv in pending_invoices:
            try:
                inv_data = await mcp_client.get_invoice(inv.id)
            except YooKassaMcpError as exc:
                if exc.is_forbidden:
                    break
                logger.warning("Failed to refresh invoice %s: %s", inv.id, exc)
                continue
            inv.status = str(inv_data.get("status", inv.status))
            if inv_data.get("url"):
                inv.url = str(inv_data["url"])
            p_details = inv_data.get("payment_details")
            if isinstance(p_details, dict):
                if p_details.get("id"):
                    inv.linked_payment_id = str(p_details["id"])
                if p_details.get("status"):
                    inv.linked_payment_status = str(p_details["status"])
            inv.synced_at = utc_now()
            invoices_refreshed += 1

    # 5. Backfill invoice description / counterparty / action attribution onto linked PaymentCache
    all_linked_invoices = list(
        db.scalars(
            select(InvoiceCache).where(
                InvoiceCache.tenant_id == tenant.id,
                InvoiceCache.linked_payment_id.is_not(None),
            )
        ).all()
    )
    for inv in all_linked_invoices:
        if not inv.linked_payment_id:
            continue
        linked_pay = seen_payments.get(inv.linked_payment_id) or db.get(
            PaymentCache, (tenant.id, inv.linked_payment_id)
        )
        if linked_pay is None:
            continue
        if not linked_pay.description and inv.description:
            linked_pay.description = inv.description[:255]
            n_desc, n_hash = normalize_description(linked_pay.description)
            linked_pay.normalized_desc = n_desc
            linked_pay.normalized_desc_hash = n_hash
        if not linked_pay.counterparty_slug and inv.counterparty_slug:
            linked_pay.counterparty_slug = inv.counterparty_slug
        if linked_pay.source_action_item_id is None and inv.source_action_item_id is not None:
            linked_pay.source_action_item_id = inv.source_action_item_id

    tenant.last_synced_at = utc_now()
    db.commit()

    elapsed = int((time.perf_counter() - started) * 1000)
    return SyncResult(
        payments_fetched=payments_count,
        refunds_fetched=refunds_count,
        invoices_refreshed=invoices_refreshed,
        store_mode=caps.store_mode,
        duration_ms=elapsed,
    )
