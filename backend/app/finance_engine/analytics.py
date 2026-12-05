"""Deterministic Decimal analytics engine (DDS breakdown, GMV recovery, SBP estimate)."""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.db import DdsCategory, PaymentCache, RefundCache, Tenant, q_money
from app.models.schemas import MoneyDecimal

ZERO = Decimal("0.00")
HUNDRED = Decimal("100")

# Technical / card failure reasons recoverable via alternative SBP payment link
# Explicitly excludes "insufficient_funds" where SBP does not solve the underlying issue.
RECOVERABLE_CANCEL_REASONS: frozenset[str] = frozenset(
    {
        "3d_secure_failed",
        "card_expired",
        "issuer_unavailable",
        "call_issuer",
        "general_decline",
    }
)


def is_recoverable_cancel_reason(raw_reason: str | None) -> tuple[bool, str]:
    """Check whether a canceled payment is eligible for SBP recovery.

    YooKassa MCP (/hackathon) omits `cancellation_details` on `get_payments`/`get_payment`,
    so an empty reason represents an uncompleted/abandoned checkout eligible for soft SBP
    follow-up unless already paid later. Explicit non-recoverable reasons like
    `insufficient_funds` or `fraud_suspected` remain strictly blocked.
    """
    reason = (raw_reason or "").strip().lower()
    if not reason:
        return True, "mcp_uncompleted_payment"
    return (reason in RECOVERABLE_CANCEL_REASONS), reason


class CategoryBreakdown(BaseModel):
    category_id: int | None
    code: str
    name: str
    amount: MoneyDecimal
    count: int
    share_pct: MoneyDecimal


class MethodBreakdown(BaseModel):
    method: str
    amount: MoneyDecimal
    count: int
    share_pct: MoneyDecimal


class DailyFlowPoint(BaseModel):
    date: date
    inflow: MoneyDecimal
    refunds: MoneyDecimal
    net: MoneyDecimal


class RecoverableDecline(BaseModel):
    payment_id: str
    amount_value: MoneyDecimal
    cancellation_reason: str
    description: str | None
    counterparty_slug: str | None
    created_at: datetime


class BenchmarkMetrics(BaseModel):
    manual_dds_hours_per_week: str = "3–4 ч/нед (150–300+ оп.)"
    automated_sync_seconds: str = "< 3 сек"
    manual_decline_reaction: str = "2–3 дня"
    agent_decline_reaction: str = "60 сек (СБП-ссылка)"
    rescued_gmv_rub: MoneyDecimal
    recoverable_pipeline_rub: MoneyDecimal
    integrator_subscription_rub: MoneyDecimal = Decimal("4900.00")


class AnalyticsSummary(BaseModel):
    from_date: date
    to_date: date
    currency: str
    gross_revenue: MoneyDecimal
    refunds_total: MoneyDecimal
    net_revenue: MoneyDecimal
    refund_rate_pct: MoneyDecimal
    conversion_rate_pct: MoneyDecimal
    pending_pipeline: MoneyDecimal
    sbp_share_pct: MoneyDecimal
    rescued_gmv_rub: MoneyDecimal
    recoverable_declines_rub: MoneyDecimal
    estimated_sbp_savings: MoneyDecimal
    by_dds_category: list[CategoryBreakdown] = Field(default_factory=list)
    by_payment_method: list[MethodBreakdown] = Field(default_factory=list)
    daily_series: list[DailyFlowPoint] = Field(default_factory=list)
    recoverable_declines: list[RecoverableDecline] = Field(default_factory=list)
    benchmark_metrics: BenchmarkMetrics


def _to_local_date(dt: datetime, tz: ZoneInfo) -> date:
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return aware.astimezone(tz).date()


def compute_analytics_summary(
    db: Session,
    *,
    tenant: Tenant,
    from_date: date,
    to_date: date,
    shift_share: Decimal = Decimal("0.30"),
    card_fee_rate: Decimal = Decimal("0.025"),
    sbp_fee_rate: Decimal = Decimal("0.007"),
) -> AnalyticsSummary:
    """Compute kopek-exact Decimal DDS, conversion, and GMV recovery metrics."""
    tz = ZoneInfo(tenant.timezone)

    categories = {
        c.id: c
        for c in db.scalars(select(DdsCategory).where(DdsCategory.tenant_id == tenant.id)).all()
    }
    all_payments = list(
        db.scalars(select(PaymentCache).where(PaymentCache.tenant_id == tenant.id)).all()
    )
    all_refunds = list(
        db.scalars(select(RefundCache).where(RefundCache.tenant_id == tenant.id)).all()
    )

    payments = [p for p in all_payments if from_date <= _to_local_date(p.created_at, tz) <= to_date]
    refunds = [r for r in all_refunds if from_date <= _to_local_date(r.created_at, tz) <= to_date]

    gross = ZERO
    pending_pipe = ZERO
    n_succeeded = 0
    n_canceled = 0
    sbp_gross = ZERO
    card_gross = ZERO
    rescued_gmv = ZERO

    cat_totals: dict[int | None, tuple[Decimal, int]] = defaultdict(lambda: (ZERO, 0))
    method_totals: dict[str, tuple[Decimal, int]] = defaultdict(lambda: (ZERO, 0))
    daily_in: dict[date, Decimal] = defaultdict(lambda: ZERO)
    daily_ref: dict[date, Decimal] = defaultdict(lambda: ZERO)

    # Track latest succeeded payment per normalized_desc_hash to avoid flagging recovered cancels
    latest_succeeded_by_hash: dict[str, datetime] = {}
    for p in all_payments:
        if p.status == "succeeded" and p.normalized_desc_hash:
            prev = latest_succeeded_by_hash.get(p.normalized_desc_hash)
            if prev is None or p.created_at > prev:
                latest_succeeded_by_hash[p.normalized_desc_hash] = p.created_at

    recoverable_list: list[RecoverableDecline] = []
    recoverable_total = ZERO

    for p in payments:
        p_date = _to_local_date(p.created_at, tz)
        if p.status == "succeeded":
            n_succeeded += 1
            gross = q_money(gross + p.amount_value)
            daily_in[p_date] = q_money(daily_in[p_date] + p.amount_value)

            prev_c, cnt_c = cat_totals[p.dds_category_id]
            cat_totals[p.dds_category_id] = (q_money(prev_c + p.amount_value), cnt_c + 1)

            pm = p.payment_method or "other"
            prev_m, cnt_m = method_totals[pm]
            method_totals[pm] = (q_money(prev_m + p.amount_value), cnt_m + 1)

            if pm == "sbp":
                sbp_gross = q_money(sbp_gross + p.amount_value)
            elif pm == "bank_card":
                card_gross = q_money(card_gross + p.amount_value)

            if p.source_action_item_id is not None:
                rescued_gmv = q_money(rescued_gmv + p.amount_value)

        elif p.status in ("pending", "waiting_for_capture"):
            pending_pipe = q_money(pending_pipe + p.amount_value)
        elif p.status == "canceled":
            n_canceled += 1
            is_rec, display_reason = is_recoverable_cancel_reason(p.cancellation_reason)
            if is_rec:
                later_paid = (
                    p.normalized_desc_hash is not None
                    and p.normalized_desc_hash in latest_succeeded_by_hash
                    and latest_succeeded_by_hash[p.normalized_desc_hash] > p.created_at
                )
                if not later_paid:
                    recoverable_total = q_money(recoverable_total + p.amount_value)
                    recoverable_list.append(
                        RecoverableDecline(
                            payment_id=p.id,
                            amount_value=p.amount_value,
                            cancellation_reason=display_reason,
                            description=p.description,
                            counterparty_slug=p.counterparty_slug,
                            created_at=p.created_at,
                        )
                    )

    refunds_total = ZERO
    for r in refunds:
        if r.status == "succeeded":
            r_date = _to_local_date(r.created_at, tz)
            refunds_total = q_money(refunds_total + r.amount_value)
            daily_ref[r_date] = q_money(daily_ref[r_date] + r.amount_value)

    net_revenue = q_money(gross - refunds_total)
    refund_rate = q_money((refunds_total / gross) * HUNDRED) if gross > ZERO else ZERO
    denom = n_succeeded + n_canceled
    conv_rate = q_money((Decimal(n_succeeded) / Decimal(denom)) * HUNDRED) if denom > 0 else ZERO
    sbp_share = q_money((sbp_gross / gross) * HUNDRED) if gross > ZERO else ZERO

    clamped_shift = max(ZERO, min(Decimal("1.00"), shift_share))
    fee_diff = max(ZERO, card_fee_rate - sbp_fee_rate)
    est_sbp_savings = q_money(card_gross * clamped_shift * fee_diff)

    by_category: list[CategoryBreakdown] = []
    for cid, (amt, cnt) in sorted(cat_totals.items(), key=lambda kv: kv[1][0], reverse=True):
        cat_obj = categories.get(cid) if cid is not None else None
        share = q_money((amt / gross) * HUNDRED) if gross > ZERO else ZERO
        by_category.append(
            CategoryBreakdown(
                category_id=cid,
                code=cat_obj.code if cat_obj else "uncategorized",
                name=cat_obj.name if cat_obj else "Без категории",
                amount=amt,
                count=cnt,
                share_pct=share,
            )
        )

    by_method: list[MethodBreakdown] = []
    for m_name, (amt, cnt) in sorted(method_totals.items(), key=lambda kv: kv[1][0], reverse=True):
        share = q_money((amt / gross) * HUNDRED) if gross > ZERO else ZERO
        by_method.append(MethodBreakdown(method=m_name, amount=amt, count=cnt, share_pct=share))

    series: list[DailyFlowPoint] = []
    cur = from_date
    while cur <= to_date:
        inflow = daily_in[cur]
        ref_amt = daily_ref[cur]
        series.append(
            DailyFlowPoint(
                date=cur,
                inflow=inflow,
                refunds=ref_amt,
                net=q_money(inflow - ref_amt),
            )
        )
        cur += timedelta(days=1)

    return AnalyticsSummary(
        from_date=from_date,
        to_date=to_date,
        currency=tenant.currency,
        gross_revenue=gross,
        refunds_total=refunds_total,
        net_revenue=net_revenue,
        refund_rate_pct=refund_rate,
        conversion_rate_pct=conv_rate,
        pending_pipeline=pending_pipe,
        sbp_share_pct=sbp_share,
        rescued_gmv_rub=rescued_gmv,
        recoverable_declines_rub=recoverable_total,
        estimated_sbp_savings=est_sbp_savings,
        by_dds_category=by_category,
        by_payment_method=by_method,
        daily_series=series,
        recoverable_declines=recoverable_list,
        benchmark_metrics=BenchmarkMetrics(
            rescued_gmv_rub=rescued_gmv,
            recoverable_pipeline_rub=recoverable_total,
        ),
    )
