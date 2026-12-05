"""E2E tests for receivables optimizer, Cash-Guard SBP recovery, PolicyGuard, and HITL execution."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest

from app.finance_engine.optimizer import generate_recovery_action_plan
from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION
from app.memory.sqlite_fallback import SqliteFtsMemoryProvider
from app.models.db import (
    InvoiceCache,
    PaymentCache,
    PlannedObligation,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
)
from app.security.policy_guard import PolicyViolationError
from app.services.cash_guard_worker import (
    execute_action_plan_hitl,
    verify_action_plan_payments,
)


@pytest.mark.asyncio
async def test_generate_edit_approve_execute_and_verify_with_receipts_and_fallback() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    memory = SqliteFtsMemoryProvider(factory)

    mcp_calls: list[tuple[str, dict[str, Any]]] = []

    def mcp_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        method = body["method"]
        req_id = body["id"]
        if method == "initialize":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": req_id, "result": {}})
        if method == "tools/list":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {"name": "create_payment"},
                            {"name": "get_payment"},
                            {"name": "create_invoice"},
                            {"name": "get_invoice"},
                            {"name": "get_receipts"},
                        ]
                    },
                },
            )
        if method == "tools/call":
            name = body["params"]["name"]
            args = body["params"]["arguments"]
            mcp_calls.append((name, args))
            if name == "create_invoice":
                # Verify 54-FZ receipt attached automatically
                assert "receipt" in args
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "id": "inv_live_001",
                                "status": "pending",
                                "url": "https://yookassa.ru/invoices/inv_live_001",
                            }
                        },
                    },
                )
            if name == "create_payment":
                assert "receipt" in args
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "id": "pay_sbp_001",
                                "status": "pending",
                                "confirmation_url": "https://yookassa.ru/checkout/pay_sbp_001",
                            }
                        },
                    },
                )
            if name == "get_invoice":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "id": "inv_live_001",
                                "status": "succeeded",
                                "payment_details": {
                                    "id": "pay_from_inv_001",
                                    "status": "succeeded",
                                },
                            }
                        },
                    },
                )
            if name == "get_payment":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {"id": "pay_sbp_001", "status": "succeeded"}
                        },
                    },
                )
            if name == "get_receipts":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "items": [{"id": "rec_1", "status": "succeeded"}]
                            }
                        },
                    },
                )
        return httpx.Response(404)

    with factory() as db:
        tenant = Tenant(
            id="t-agent",
            name="Онлайн-школа Вектор",
            encrypted_mcp_token="enc",
            send_receipts=True,
            tax_system_code=2,
            default_vat_code=1,
            fallback_receipt_email="checks@vector.test",
            opening_balance=Decimal("100000.00"),
            balance_as_of=date(2026, 12, 5),
            safety_buffer=Decimal("50000.00"),
            max_discount_pct=Decimal("5.00"),
            require_human_approval=True,
            workspace_path="data/tenants/t-agent",
        )
        db.add(tenant)
        db.flush()

        # Critical obligation creates cash gap on Dec 10
        db.add(
            PlannedObligation(
                tenant_id=tenant.id,
                title="ФОТ и налоги",
                category_name="ФОТ",
                amount_value=Decimal("200000.00"),
                due_date=date(2026, 12, 10),
                is_critical=True,
            )
        )
        # Candidate 1: pending invoice for VIP annual package (CFO rule -> 0% discount!)
        db.add(
            InvoiceCache(
                tenant_id=tenant.id,
                id="inv_vip_open",
                status="pending",
                amount_value=Decimal("90000.00"),
                description="Годовой пакет VIP обучения",
                counterparty_slug="vip_anna",
                expires_at=datetime(2026, 12, 9, 12, 0, tzinfo=UTC),
            )
        )
        # Candidate 2: technical card failure (3d_secure_failed) -> SBP recovery
        db.add(
            PaymentCache(
                tenant_id=tenant.id,
                id="pay_failed_3ds",
                status="canceled",
                amount_value=Decimal("45000.00"),
                description="Курс Python поток 12",
                payment_method="bank_card",
                cancellation_reason="3d_secure_failed",
                counterparty_slug="student_petr",
                created_at=datetime(2026, 12, 4, 15, 0, tzinfo=UTC),
            )
        )
        # Candidate 3: insufficient_funds -> MUST be ignored!
        db.add(
            PaymentCache(
                tenant_id=tenant.id,
                id="pay_insuff",
                status="canceled",
                amount_value=Decimal("30000.00"),
                description="Курс дизайн",
                payment_method="bank_card",
                cancellation_reason="insufficient_funds",
                counterparty_slug="student_oleg",
                created_at=datetime(2026, 12, 4, 16, 0, tzinfo=UTC),
            )
        )
        db.commit()

        await memory.memorize(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_CFO_CONSTITUTION,
            text="Ученикам годовых VIP пакетов не давать скидку — напоминание с 0%.",
        )

        plan = await generate_recovery_action_plan(
            db,
            tenant=tenant,
            memory_provider=memory,
            as_of=date(2026, 12, 5),
        )
        assert len(plan.items) == 2
        assert all(it.source_object_id != "pay_insuff" for it in plan.items)
        vip_item = next(it for it in plan.items if it.counterparty_slug == "vip_anna")
        assert vip_item.discount_pct == Decimal("0.00")
        assert "0%" in (vip_item.memory_badge_reason or "")

        client = YooKassaMcpClient(
            mcp_url="https://mcp.yookassa.ru/hackathon",
            mcp_token="fixture_tok",
            transport=httpx.MockTransport(mcp_handler),
        )

        # Missing verified operator -> blocked by PolicyGuard HITL
        with pytest.raises(PolicyViolationError) as hitl_err:
            await execute_action_plan_hitl(
                db,
                tenant=tenant,
                plan=plan,
                mcp_client=client,
                memory_provider=memory,
                verified_operator=None,
                confirm=True,
            )
        assert hitl_err.value.code == "POLICY_HITL_APPROVAL_REQUIRED"

        # Execute with verified server-side operator
        exec_res = await execute_action_plan_hitl(
            db,
            tenant=tenant,
            plan=plan,
            mcp_client=client,
            memory_provider=memory,
            verified_operator="CFO Анна",
            confirm=True,
        )
        assert exec_res["executed_count"] == 2
        assert exec_res["failed_count"] == 0
        assert exec_res["plan_status"] == "executed"

        # Verify idempotency lock: re-running execute does NOT call MCP a second time!
        calls_before_retry = len(mcp_calls)
        retry_res = await execute_action_plan_hitl(
            db,
            tenant=tenant,
            plan=plan,
            mcp_client=client,
            memory_provider=memory,
            verified_operator="CFO Анна",
            confirm=True,
        )
        assert retry_res["executed_count"] == 0
        assert len(mcp_calls) == calls_before_retry

        # Verify payment polling + 54-FZ receipt verification + memory update
        ver_res = await verify_action_plan_payments(
            db,
            tenant=tenant,
            plan=plan,
            mcp_client=client,
            memory_provider=memory,
        )
        assert ver_res["newly_paid_count"] == 2
        assert ver_res["recovered_amount"] == "135000.00"
        assert ver_res["receipt_statuses"]["inv_live_001"] == "succeeded"
        assert ver_res["receipt_statuses"]["pay_sbp_001"] == "succeeded"
        assert len(ver_res["memory_updates"]) == 2
        _ = timedelta  # keep import used if needed
