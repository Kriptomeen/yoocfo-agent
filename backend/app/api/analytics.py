"""Sync, DDS analytics, transactions ledger, 1-click retag, and Live MCP Inspector endpoints."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import AppContainer, get_container, get_db, get_tenant_or_404
from app.finance_engine.analytics import AnalyticsSummary, compute_analytics_summary
from app.llm.classifier import classify_untagged_payments, retag_payment_and_memorize
from app.models.db import DdsCategory, McpAuditLog, PaymentCache, RefundCache, Tenant, q_money
from app.models.schemas import McpAuditLogOut
from app.services.sync_service import sync_tenant_from_mcp

router = APIRouter(prefix="/api/v1", tags=["analytics"])


class SyncRequest(BaseModel):
    days_back: int = Field(default=30, ge=1, le=90)
    run_llm_classify: bool = True


class RetagPaymentRequest(BaseModel):
    dds_category_id: int | None = None
    apply_to_similar: bool = True
    counterparty_slug: str | None = Field(default=None, max_length=128)


@router.post("/tenants/{tenant_id}/sync")
async def sync_tenant(
    payload: SyncRequest | None = None,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """Run full MCP -> Cache -> Memory -> DDS classification pipeline."""
    req = payload or SyncRequest()
    mcp_client = container.build_mcp_client(db, tenant)
    sync_res = await sync_tenant_from_mcp(
        db, tenant=tenant, mcp_client=mcp_client, days_back=req.days_back
    )
    llm_client = container.build_llm_client(tenant) if req.run_llm_classify else None
    cls_stats = await classify_untagged_payments(
        db,
        tenant=tenant,
        memory_provider=container.memory,
        llm_client=llm_client,
        run_llm=req.run_llm_classify,
    )
    return {
        "payments_fetched": sync_res.payments_fetched,
        "refunds_fetched": sync_res.refunds_fetched,
        "invoices_refreshed": sync_res.invoices_refreshed,
        "store_mode": sync_res.store_mode,
        "newly_classified": cls_stats.newly_classified,
        "memory_hits_used": cls_stats.memory_hits_used,
        "llm_classified": cls_stats.llm_classified,
        "duration_ms": sync_res.duration_ms,
    }


@router.get("/tenants/{tenant_id}/analytics/summary", response_model=AnalyticsSummary)
def get_analytics_summary(
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    shift_share: Decimal = Query(default=Decimal("0.30"), ge=0.0, le=1.0),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> AnalyticsSummary:
    """Return exact Decimal DDS, conversion, and GMV recovery KPIs."""
    end = to_date or datetime.now(ZoneInfo(tenant.timezone)).date()
    start = from_date or (end - timedelta(days=29))
    if start > end:
        raise HTTPException(
            status_code=422,
            detail={
                "error": {
                    "code": "INVALID_DATE_RANGE",
                    "message": "Параметр from_date не может быть позже to_date.",
                    "details": {"from_date": start.isoformat(), "to_date": end.isoformat()},
                }
            },
        )
    return compute_analytics_summary(
        db, tenant=tenant, from_date=start, to_date=end, shift_share=shift_share
    )


@router.get("/tenants/{tenant_id}/categories")
def list_dds_categories(
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[dict[str, Any]]]:
    """Return per-tenant DDS taxonomy categories."""
    cats = list(
        db.scalars(
            select(DdsCategory)
            .where(DdsCategory.tenant_id == tenant.id)
            .order_by(DdsCategory.id.asc())
        ).all()
    )
    return {
        "items": [
            {
                "id": c.id,
                "code": c.code,
                "name": c.name,
                "direction": c.direction,
                "is_default": c.is_default,
            }
            for c in cats
        ]
    }


@router.get("/tenants/{tenant_id}/transactions")
def list_transactions(
    status: str | None = Query(default=None),
    dds_category_id: int | None = Query(default=None),
    payment_method: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return paginated tenant payment ledger with DDS category and refunded totals."""
    base_stmt = select(PaymentCache).where(PaymentCache.tenant_id == tenant.id)
    if status:
        base_stmt = base_stmt.where(PaymentCache.status == status)
    if dds_category_id is not None:
        base_stmt = base_stmt.where(PaymentCache.dds_category_id == dds_category_id)
    if payment_method:
        base_stmt = base_stmt.where(PaymentCache.payment_method == payment_method)
    if search and search.strip():
        needle = f"%{search.strip()}%"
        base_stmt = base_stmt.where(
            or_(
                PaymentCache.description.ilike(needle),
                PaymentCache.counterparty_slug.ilike(needle),
                PaymentCache.id.ilike(needle),
            )
        )

    total = int(db.scalar(select(func.count()).select_from(base_stmt.subquery())) or 0)
    page_rows = list(
        db.scalars(
            base_stmt.order_by(PaymentCache.created_at.desc()).limit(limit).offset(offset)
        ).all()
    )

    cats = {
        c.id: c.name
        for c in db.scalars(select(DdsCategory).where(DdsCategory.tenant_id == tenant.id)).all()
    }
    page_ids = [p.id for p in page_rows]
    refunded_by_pay: dict[str, Decimal] = {}
    if page_ids:
        refunds = list(
            db.scalars(
                select(RefundCache).where(
                    RefundCache.tenant_id == tenant.id,
                    RefundCache.payment_id.in_(page_ids),
                    RefundCache.status.in_(("succeeded", "pending")),
                )
            ).all()
        )
        for r in refunds:
            prev = refunded_by_pay.get(r.payment_id, Decimal("0.00"))
            refunded_by_pay[r.payment_id] = q_money(prev + r.amount_value)

    items = [
        {
            "id": p.id,
            "created_at": p.created_at.isoformat(),
            "status": p.status,
            "amount_value": f"{p.amount_value:.2f}",
            "amount_currency": p.amount_currency,
            "description": p.description,
            "payment_method": p.payment_method,
            "payment_method_id": p.payment_method_id,
            "cancellation_reason": p.cancellation_reason,
            "dds_category_id": p.dds_category_id,
            "dds_category_name": cats.get(p.dds_category_id, "Без категории")
            if p.dds_category_id is not None
            else "Без категории",
            "counterparty_slug": p.counterparty_slug,
            "classified_by": p.classified_by,
            "refunded_amount": f"{refunded_by_pay.get(p.id, Decimal('0.00')):.2f}",
        }
        for p in page_rows
    ]
    return {"total": total, "items": items}


@router.patch("/tenants/{tenant_id}/payments/{payment_id}/category")
async def retag_payment(
    payment_id: str,
    payload: RetagPaymentRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    """1-click CFO DDS retag with permanent rule learning into tenant MemoryProvider."""
    try:
        res = await retag_payment_and_memorize(
            db,
            tenant=tenant,
            memory_provider=container.memory,
            payment_id=payment_id,
            dds_category_id=payload.dds_category_id,
            apply_to_similar=payload.apply_to_similar,
            counterparty_slug=payload.counterparty_slug,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return res.model_dump()


@router.get("/tenants/{tenant_id}/mcp-logs")
def list_mcp_logs(
    limit: int = Query(default=30, ge=1, le=200),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[McpAuditLogOut]]:
    """Return recent sanitized MCP/integration calls for Live MCP Inspector."""
    rows = list(
        db.scalars(
            select(McpAuditLog)
            .where(McpAuditLog.tenant_id == tenant.id)
            .order_by(McpAuditLog.id.desc())
            .limit(limit)
        ).all()
    )
    return {"items": [McpAuditLogOut.model_validate(r) for r in rows]}
