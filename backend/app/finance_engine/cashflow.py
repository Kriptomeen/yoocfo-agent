"""3-scenario Decimal Cash Flow forecast and CashGapDetector (no float arithmetic)."""

from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.db import (
    ActionItem,
    InvoiceCache,
    PaymentCache,
    PlannedObligation,
    RefundCache,
    Tenant,
    q_money,
)
from app.models.schemas import MoneyDecimal

ZERO = Decimal("0.00")
DEFAULT_PENDING_PROB = Decimal("0.65")
PESSIMISTIC_STABILITY = Decimal("0.85")
SPARSE_WEEKEND_FACTOR = Decimal("0.35")
DEFAULT_CONVERSION_BUFFER = Decimal("0.10")


class TriggerObligation(BaseModel):
    id: int
    title: str
    due_date: date
    amount_value: MoneyDecimal
    is_critical: bool


class RevenuePlanProgress(BaseModel):
    target_amount: MoneyDecimal
    actual_net_to_date: MoneyDecimal
    completion_pct: MoneyDecimal
    required_daily_net: MoneyDecimal
    historical_daily_run_rate: MoneyDecimal
    projected_month_end_net: MoneyDecimal
    projected_gap_to_target: MoneyDecimal


class CashGapAlert(BaseModel):
    has_gap: bool
    first_gap_date: date | None = None
    worst_gap_date: date | None = None
    min_base_balance: MoneyDecimal
    max_deficit_amount: MoneyDecimal
    target_recovery_amount: MoneyDecimal
    trigger_obligations: list[TriggerObligation] = Field(default_factory=list)


class CashFlowPoint(BaseModel):
    date: date
    opening_balance: MoneyDecimal = ZERO
    expected_inflows: MoneyDecimal = ZERO
    plan_inflows: MoneyDecimal = ZERO
    pessimistic_balance: MoneyDecimal
    base_balance: MoneyDecimal
    optimistic_balance: MoneyDecimal
    scheduled_outflows: MoneyDecimal


class ForecastOut(BaseModel):
    as_of: date
    horizon_days: int
    currency: str
    starting_balance: MoneyDecimal
    safety_buffer: MoneyDecimal
    sparse_history_fallback: bool
    revenue_plan: RevenuePlanProgress
    cash_gap_alert: CashGapAlert
    series: list[CashFlowPoint] = Field(default_factory=list)


def _to_local_date(dt: datetime, tz: ZoneInfo) -> date:
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return aware.astimezone(tz).date()


def _median_decimal(values: list[Decimal]) -> Decimal:
    if not values:
        return ZERO
    s = sorted(values)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return q_money(s[mid])
    return q_money((s[mid - 1] + s[mid]) / Decimal("2"))


def _p25_decimal(values: list[Decimal]) -> Decimal:
    if not values:
        return ZERO
    s = sorted(values)
    idx = min(len(s) - 1, max(0, (len(s) - 1) // 4))
    return q_money(s[idx] * PESSIMISTIC_STABILITY)


def _expand_obligations_in_horizon(
    obligations: list[PlannedObligation],
    start_date: date,
    end_date: date,
) -> dict[date, list[PlannedObligation]]:
    """Expand one-off, weekly, and monthly unpaid obligations across [start_date, end_date]."""
    by_date: dict[date, list[PlannedObligation]] = defaultdict(list)
    for ob in obligations:
        if ob.is_paid:
            continue
        cur = ob.due_date
        if ob.recurrence == "once":
            if start_date <= cur <= end_date:
                by_date[cur].append(ob)
        elif ob.recurrence == "weekly":
            if cur < start_date:
                weeks_skip = ((start_date - cur).days + 6) // 7
                cur += timedelta(days=weeks_skip * 7)
            while cur <= end_date:
                by_date[cur].append(ob)
                cur += timedelta(days=7)
        elif ob.recurrence == "monthly":
            y, m, d = cur.year, cur.month, cur.day
            if (y, m) < (start_date.year, start_date.month):
                y, m = start_date.year, start_date.month
            while True:
                last_day = calendar.monthrange(y, m)[1]
                occ = date(y, m, min(d, last_day))
                if occ > end_date:
                    break
                if occ >= start_date:
                    by_date[occ].append(ob)
                m += 1
                if m > 12:
                    m = 1
                    y += 1
    return by_date


def compute_cashflow_forecast(
    db: Session,
    *,
    tenant: Tenant,
    horizon_days: int = 14,
    as_of: date | None = None,
    include_action_plan_id: str | None = None,
    conversion_buffer_pct: Decimal = DEFAULT_CONVERSION_BUFFER,
) -> ForecastOut:
    """Build 3-scenario Decimal Cash Flow forecast and detect cash gaps."""
    tz = ZoneInfo(tenant.timezone)
    today = as_of or datetime.now(tz).date()
    horizon = max(7, min(30, int(horizon_days)))

    payments = list(
        db.scalars(select(PaymentCache).where(PaymentCache.tenant_id == tenant.id)).all()
    )
    refunds = list(db.scalars(select(RefundCache).where(RefundCache.tenant_id == tenant.id)).all())
    invoices = list(
        db.scalars(select(InvoiceCache).where(InvoiceCache.tenant_id == tenant.id)).all()
    )
    obligations = list(
        db.scalars(select(PlannedObligation).where(PlannedObligation.tenant_id == tenant.id)).all()
    )

    # 1. Daily historical net inflows F(d) = max(0, payments_succeeded(d) - refunds_succeeded(d))
    daily_pay: dict[date, Decimal] = defaultdict(lambda: ZERO)
    daily_ref: dict[date, Decimal] = defaultdict(lambda: ZERO)
    for p in payments:
        if p.status == "succeeded":
            d = _to_local_date(p.created_at, tz)
            daily_pay[d] = q_money(daily_pay[d] + p.amount_value)
    for r in refunds:
        if r.status == "succeeded":
            d = _to_local_date(r.created_at, tz)
            daily_ref[d] = q_money(daily_ref[d] + r.amount_value)

    def net_flow(d: date) -> Decimal:
        diff = q_money(daily_pay[d] - daily_ref[d])
        return diff if diff > ZERO else ZERO

    # 2. Anchor starting balance B_0 on as_of (include realized flows on [balance_as_of, today])
    b0 = q_money(tenant.opening_balance)
    if today >= tenant.balance_as_of:
        cur_d = tenant.balance_as_of
        while cur_d <= today:
            b0 = q_money(b0 + daily_pay[cur_d] - daily_ref[cur_d])
            cur_d += timedelta(days=1)
        for ob in obligations:
            if ob.is_paid and tenant.balance_as_of <= ob.due_date <= today:
                b0 = q_money(b0 - ob.amount_value)

    # 3. 28-day weekday profile (NO double deduction of refunds — already subtracted in F(d))
    hist_start = today - timedelta(days=28)
    by_weekday: dict[int, list[Decimal]] = defaultdict(list)
    non_zero_days = 0
    total_28d_net = ZERO
    cur_h = hist_start
    while cur_h < today:
        f_val = net_flow(cur_h)
        by_weekday[cur_h.weekday()].append(f_val)
        if f_val > ZERO:
            non_zero_days += 1
            total_28d_net = q_money(total_28d_net + f_val)
        cur_h += timedelta(days=1)

    sparse_fallback = non_zero_days < 7
    global_daily_avg = q_money(total_28d_net / Decimal("28")) if total_28d_net > ZERO else ZERO

    daily_base_hist: dict[int, Decimal] = {}
    daily_pess_hist: dict[int, Decimal] = {}
    for w in range(7):
        if sparse_fallback:
            factor = SPARSE_WEEKEND_FACTOR if w >= 5 else Decimal("1.00")
            base_w = q_money(global_daily_avg * factor)
            daily_base_hist[w] = base_w
            daily_pess_hist[w] = q_money(base_w * Decimal("0.70"))
        else:
            daily_base_hist[w] = _median_decimal(by_weekday[w])
            daily_pess_hist[w] = _p25_decimal(by_weekday[w])

    # 4. Open pending invoices (excluding those replaced by the evaluated action plan)
    plan_items: list[ActionItem] = []
    replaced_invoice_ids: set[str] = set()
    if include_action_plan_id:
        plan_items = list(
            db.scalars(
                select(ActionItem).where(
                    ActionItem.tenant_id == tenant.id,
                    ActionItem.plan_id == include_action_plan_id,
                    ActionItem.selected.is_(True),
                    ActionItem.execution_status.in_(("queued", "created")),
                )
            ).all()
        )
        for item in plan_items:
            if item.candidate_source == "pending_invoice" and item.source_object_id:
                replaced_invoice_ids.add(item.source_object_id)
            if item.mcp_object_id:
                replaced_invoice_ids.add(item.mcp_object_id)

    weighted_pending: dict[date, Decimal] = defaultdict(lambda: ZERO)
    replaced_pending: dict[date, Decimal] = defaultdict(lambda: ZERO)
    for inv in invoices:
        if inv.status != "pending":
            continue
        exp_date = (
            _to_local_date(inv.expires_at, tz)
            if inv.expires_at
            else (today + timedelta(days=2))
        )
        if exp_date <= today:
            continue
        expected_arrival = min(exp_date, today + timedelta(days=2))
        weighted = q_money(inv.amount_value * DEFAULT_PENDING_PROB)
        weighted_pending[expected_arrival] = q_money(weighted_pending[expected_arrival] + weighted)
        if inv.id in replaced_invoice_ids:
            replaced_pending[expected_arrival] = q_money(
                replaced_pending[expected_arrival] + weighted
            )

    plan_inflow: dict[date, Decimal] = defaultdict(lambda: ZERO)
    for item in plan_items:
        if item.action_kind in ("create_refund", "rest_refund"):
            continue
        arrival = today + timedelta(days=1 if item.expires_hours <= 48 else 2)
        plan_inflow[arrival] = q_money(plan_inflow[arrival] + item.final_amount)

    # 5. Recurrence over t = 1..horizon
    start_h = today + timedelta(days=1)
    end_h = today + timedelta(days=horizon)
    obligations_by_day = _expand_obligations_in_horizon(obligations, start_h, end_h)

    b_pess = b0
    b_base = b0
    cum_opt_delta = ZERO
    series: list[CashFlowPoint] = []

    min_base = b0
    min_gap_balance: Decimal | None = None
    first_gap_date: date | None = None
    worst_gap_date: date | None = None
    safety = q_money(tenant.safety_buffer)

    for step in range(1, horizon + 1):
        d_t = today + timedelta(days=step)
        w = d_t.weekday()
        day_opening = b_base
        expected_in_t = q_money(daily_base_hist[w] + weighted_pending[d_t])
        plan_delta_t = q_money(plan_inflow[d_t] - replaced_pending[d_t])
        outflow_t = q_money(sum((ob.amount_value for ob in obligations_by_day[d_t]), ZERO))

        b_pess = q_money(b_pess + daily_pess_hist[w] - outflow_t)
        b_base = q_money(b_base + expected_in_t - outflow_t)
        cum_opt_delta = q_money(cum_opt_delta + plan_delta_t)
        b_opt = q_money(b_base + cum_opt_delta)

        if step == 1 or b_base < min_base:
            min_base = b_base
        if b_base < safety:
            if first_gap_date is None:
                first_gap_date = d_t
            if min_gap_balance is None or b_base < min_gap_balance:
                min_gap_balance = b_base
                worst_gap_date = d_t

        series.append(
            CashFlowPoint(
                date=d_t,
                opening_balance=day_opening,
                expected_inflows=expected_in_t,
                plan_inflows=plan_delta_t,
                pessimistic_balance=b_pess,
                base_balance=b_base,
                optimistic_balance=b_opt,
                scheduled_outflows=outflow_t,
            )
        )

    has_gap = first_gap_date is not None
    max_deficit = q_money(safety - min_base) if has_gap else ZERO
    target_recovery = (
        q_money(max_deficit * (Decimal("1.00") + conversion_buffer_pct)) if has_gap else ZERO
    )

    trigger_obs: list[TriggerObligation] = []
    if has_gap and worst_gap_date is not None:
        for d_check, obs in sorted(obligations_by_day.items()):
            if d_check <= worst_gap_date:
                for ob in obs:
                    trigger_obs.append(
                        TriggerObligation(
                            id=ob.id,
                            title=ob.title,
                            due_date=d_check,
                            amount_value=ob.amount_value,
                            is_critical=ob.is_critical,
                        )
                    )

    # 6. Monthly revenue plan progress
    month_start = today.replace(day=1)
    days_in_month = calendar.monthrange(today.year, today.month)[1]
    actual_mtd = ZERO
    cur_m = month_start
    while cur_m <= today:
        actual_mtd = q_money(actual_mtd + daily_pay[cur_m] - daily_ref[cur_m])
        cur_m += timedelta(days=1)

    target = q_money(tenant.monthly_revenue_target)
    completion_pct = q_money((actual_mtd / target) * Decimal("100")) if target > ZERO else ZERO
    remaining_days = max(1, days_in_month - today.day)
    rem_needed = max(ZERO, q_money(target - actual_mtd))
    required_daily = q_money(rem_needed / Decimal(remaining_days))
    if global_daily_avg > ZERO:
        run_rate = global_daily_avg
    elif actual_mtd > ZERO:
        # New store / same-day payments: use honest MTD daily pace (actual_mtd / days elapsed)
        run_rate = q_money(actual_mtd / Decimal(max(1, today.day)))
    else:
        run_rate = ZERO
    projected_eom = q_money(actual_mtd + run_rate * Decimal(days_in_month - today.day))
    projected_gap = q_money(projected_eom - target)

    return ForecastOut(
        as_of=today,
        horizon_days=horizon,
        currency=tenant.currency,
        starting_balance=b0,
        safety_buffer=safety,
        sparse_history_fallback=sparse_fallback,
        revenue_plan=RevenuePlanProgress(
            target_amount=target,
            actual_net_to_date=actual_mtd,
            completion_pct=completion_pct,
            required_daily_net=required_daily,
            historical_daily_run_rate=run_rate,
            projected_month_end_net=projected_eom,
            projected_gap_to_target=projected_gap,
        ),
        cash_gap_alert=CashGapAlert(
            has_gap=has_gap,
            first_gap_date=first_gap_date,
            worst_gap_date=worst_gap_date,
            min_base_balance=min_base,
            max_deficit_amount=max_deficit,
            target_recovery_amount=target_recovery,
            trigger_obligations=trigger_obs,
        ),
        series=series,
    )
