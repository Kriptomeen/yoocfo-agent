"""Strict Decimal tests for analytics, cash flow forecast, and CashGapDetector."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from app.finance_engine.analytics import compute_analytics_summary
from app.finance_engine.cashflow import compute_cashflow_forecast
from app.models.db import (
    ActionItem,
    ActionPlan,
    DdsCategory,
    InvoiceCache,
    PaymentCache,
    PlannedObligation,
    RefundCache,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
)


def test_analytics_exact_decimal_and_insufficient_funds_excluded_from_sbp() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)

    with factory() as db:
        tenant = Tenant(
            id="t-fin",
            name="Онлайн-школа Вектор",
            encrypted_mcp_token="enc",
            timezone="Europe/Moscow",
            opening_balance=Decimal("265000.00"),
            balance_as_of=date(2026, 12, 5),
            safety_buffer=Decimal("50000.00"),
            workspace_path="data/tenants/t-fin",
        )
        db.add(tenant)
        db.flush()

        cat = DdsCategory(tenant_id=tenant.id, code="courses", name="Курсы")
        db.add(cat)
        db.flush()

        db.add_all(
            [
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p1",
                    status="succeeded",
                    amount_value=Decimal("10000.33"),
                    payment_method="bank_card",
                    created_at=datetime(2026, 12, 4, 10, 0, tzinfo=UTC),
                    dds_category_id=cat.id,
                ),
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p2",
                    status="succeeded",
                    amount_value=Decimal("5000.67"),
                    payment_method="sbp",
                    source_action_item_id=7,
                    created_at=datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
                    dds_category_id=cat.id,
                ),
                # Recoverable card failure (3d_secure_failed)
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p3",
                    status="canceled",
                    amount_value=Decimal("12000.00"),
                    payment_method="bank_card",
                    cancellation_reason="3d_secure_failed",
                    created_at=datetime(2026, 12, 5, 11, 0, tzinfo=UTC),
                ),
                # Non-recoverable (insufficient_funds) — MUST NOT be in SBP recovery list
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p4",
                    status="canceled",
                    amount_value=Decimal("9000.00"),
                    payment_method="bank_card",
                    cancellation_reason="insufficient_funds",
                    created_at=datetime(2026, 12, 5, 11, 30, tzinfo=UTC),
                ),
                RefundCache(
                    tenant_id=tenant.id,
                    id="r1",
                    payment_id="p1",
                    status="succeeded",
                    amount_value=Decimal("1000.50"),
                    created_at=datetime(2026, 12, 5, 12, 0, tzinfo=UTC),
                ),
            ]
        )
        db.commit()

        summary = compute_analytics_summary(
            db, tenant=tenant, from_date=date(2026, 12, 1), to_date=date(2026, 12, 5)
        )
        assert summary.gross_revenue == Decimal("15001.00")
        assert summary.refunds_total == Decimal("1000.50")
        assert summary.net_revenue == Decimal("14000.50")
        assert summary.rescued_gmv_rub == Decimal("5000.67")
        assert summary.recoverable_declines_rub == Decimal("12000.00")
        assert [d.payment_id for d in summary.recoverable_declines] == ["p3"]


def test_cashflow_cash_gap_detection_no_double_refund_and_replaced_pending() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)

    as_of = date(2026, 12, 5)
    with factory() as db:
        tenant = Tenant(
            id="t-cf",
            name="Школа Вектор",
            encrypted_mcp_token="enc",
            timezone="Europe/Moscow",
            opening_balance=Decimal("200000.00"),
            balance_as_of=as_of,
            safety_buffer=Decimal("50000.00"),
            monthly_revenue_target=Decimal("1000000.00"),
            workspace_path="data/tenants/t-cf",
        )
        db.add(tenant)
        db.flush()

        # Seed 28 days of uniform 10,000 gross - 2,000 refund = 8,000 net per day
        # Verifies NO double deduction of refunds (daily_base_hist must stay 8,000.00, not 6,400!)
        for offset in range(1, 29):
            d = as_of - timedelta(days=offset)
            dt = datetime(d.year, d.month, d.day, 12, 0, tzinfo=UTC)
            db.add(
                PaymentCache(
                    tenant_id=tenant.id,
                    id=f"pay_{offset}",
                    status="succeeded",
                    amount_value=Decimal("10000.00"),
                    created_at=dt,
                )
            )
            db.add(
                RefundCache(
                    tenant_id=tenant.id,
                    id=f"ref_{offset}",
                    payment_id=f"pay_{offset}",
                    status="succeeded",
                    amount_value=Decimal("2000.00"),
                    created_at=dt,
                )
            )

        # Critical payroll obligation on Dec 10 creates a clear cash gap
        ob = PlannedObligation(
            tenant_id=tenant.id,
            title="ФОТ и налоги",
            category_name="ФОТ",
            amount_value=Decimal("300000.00"),
            due_date=date(2026, 12, 10),
            recurrence="once",
            is_critical=True,
            is_paid=False,
        )
        # Existing pending invoice worth 100,000 (weighted 65,000 in base on Dec 7)
        inv = InvoiceCache(
            tenant_id=tenant.id,
            id="inv_pending_1",
            status="pending",
            amount_value=Decimal("100000.00"),
            expires_at=datetime(2026, 12, 9, 12, 0, tzinfo=UTC),
        )
        plan = ActionPlan(
            id="plan-1",
            tenant_id=tenant.id,
            llm_summary="Закрытие разрыва",
        )
        db.add_all([ob, inv, plan])
        db.flush()

        # Action item replaces inv_pending_1 with 100,000 (0%): delta must be +35,000!
        db.add(
            ActionItem(
                plan_id=plan.id,
                tenant_id=tenant.id,
                selected=True,
                action_kind="create_invoice",
                candidate_source="pending_invoice",
                source_object_id="inv_pending_1",
                counterparty_slug="vip_client",
                original_amount=Decimal("100000.00"),
                discount_pct=Decimal("0.00"),
                final_amount=Decimal("100000.00"),
                expires_hours=24,
                description="Напоминание по пакету",
                message_draft="Напоминаем об оплате",
                dedup_key="t-cf:vip_client:inv_pending_1",
            )
        )
        db.commit()

        fc = compute_cashflow_forecast(
            db,
            tenant=tenant,
            horizon_days=14,
            as_of=as_of,
            include_action_plan_id="plan-1",
        )
        assert fc.sparse_history_fallback is False
        # Day 1 (Dec 6): base = 200,000 + 8,000 = 208,000 (proves no double refund deduction!)
        assert fc.series[0].base_balance == Decimal("208000.00")
        # Day 2 (Dec 7): base = 208,000 + 8,000 + 65,000 (weighted pending) = 281,000
        assert fc.series[1].base_balance == Decimal("281000.00")
        # Day 2 optimistic: base (281,000) + 100,000 (plan) - 65,000 (replaced pending) = 316,000!
        assert fc.series[1].optimistic_balance == Decimal("316000.00")

        # Day 5 (Dec 10): base = 281,000 + 3*8,000 - 300,000 = 5,000 (< 50,000 safety buffer!)
        assert fc.cash_gap_alert.has_gap is True
        assert fc.cash_gap_alert.first_gap_date == date(2026, 12, 10)
        assert fc.cash_gap_alert.min_base_balance == Decimal("5000.00")
        assert fc.cash_gap_alert.max_deficit_amount == Decimal("45000.00")
        assert fc.cash_gap_alert.target_recovery_amount == Decimal("49500.00")
        assert len(fc.cash_gap_alert.trigger_obligations) == 1
