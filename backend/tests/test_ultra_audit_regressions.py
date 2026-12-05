"""Ultra-Audit regression test suite covering P0/P1 security, closed-loop & edge-case fixes."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.finance_engine.cashflow import compute_cashflow_forecast
from app.main import create_app
from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION
from app.memory.sqlite_fallback import SqliteFtsMemoryProvider
from app.models.db import (
    ActionItem,
    ActionPlan,
    InvoiceCache,
    PaymentCache,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
    utc_now,
)
from app.security.pii import mask_pii_152fz
from app.security.policy_guard import PolicyGuard, PolicyViolationError
from app.security.vault import (
    SessionAuthError,
    generate_fernet_key,
    sign_operator_session,
    verify_operator_session,
)
from app.services.cash_guard_worker import execute_action_plan_hitl
from app.services.sync_service import sync_tenant_from_mcp


def _make_app(tmp_path: Path, name: str) -> tuple[Any, TestClient]:
    settings = Settings(
        database_url=f"sqlite:///{(tmp_path / f'{name}.db').as_posix()}",
        app_encryption_key=generate_fernet_key(),
        operator_session_secret=f"ua-secret-{name}",
        memory_backend="sqlite",
        gigachat_auth_key="",
        data_dir=tmp_path / f"data_{name}",
    )
    app = create_app(settings, auto_bootstrap=False)
    return app, TestClient(app)


def test_ua05_wildcard_hmac_session_and_non_ascii_token_rejected() -> None:
    """UA-05 & UA-19: tid=None token MUST fail closed on tenant routes; non-ASCII returns 401."""
    tok_wild = sign_operator_session(
        operator_name="CFO", secret="strong-secret", tenant_id=None
    )
    with pytest.raises(SessionAuthError):
        verify_operator_session(
            tok_wild, secret="strong-secret", expected_tenant_id="tenant-A"
        )

    with pytest.raises(SessionAuthError):
        verify_operator_session("не-ascii-токен", secret="strong-secret", expected_tenant_id="t1")

    with pytest.raises(SessionAuthError):
        sign_operator_session(operator_name="CFO", secret="   ", tenant_id="t1")


def test_ua06_ssrf_allowlist_blocks_arbitrary_mcp_and_gigachat_urls(tmp_path: Path) -> None:
    """UA-06: Reject non-allowlisted / internal SSRF URLs on probe-mcp, create_tenant, gigachat."""
    _, client = _make_app(tmp_path, "ssrf")

    r1 = client.post(
        "/api/v1/tenants/probe-mcp",
        json={"mcp_url": "http://169.254.169.254/latest/meta-data", "mcp_token": "tok_12345678"},
    )
    assert r1.status_code == 422
    assert r1.json()["error"]["code"] == "VALIDATION_ERROR"

    r2 = client.post(
        "/api/v1/tenants",
        json={
            "name": "Evil Tenant",
            "mcp_url": "https://evil.attacker.example/mcp",
            "mcp_token": "tok_12345678",
        },
    )
    assert r2.status_code == 422

    # Valid tenant creation, then test gigachat/probe SSRF rejection
    ok = client.post(
        "/api/v1/tenants",
        json={"name": "Valid Store", "mcp_token": "tok_valid_123456"},
    )
    assert ok.status_code == 201
    tid = ok.json()["tenant"]["id"]

    r3 = client.post(
        f"/api/v1/tenants/{tid}/gigachat/probe",
        json={"base_url": "http://127.0.0.1:8000/", "auth_key": "fake_key"},
    )
    assert r3.status_code == 422

    # Unconfigured GigaChat returns ok=False (HTTP 200), never 500
    r4 = client.post(f"/api/v1/tenants/{tid}/gigachat/probe", json={})
    assert r4.status_code == 200
    assert r4.json()["ok"] is False
    assert r4.json().get("error")


def test_ua04_policy_guard_duplicate_check_ignores_self_and_catches_other() -> None:
    """UA-04: validate_no_duplicate_action must not be fooled when self is first SQL match."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    with factory() as db:
        tenant = Tenant(
            id="t-dup",
            name="Dup Store",
            encrypted_mcp_token="enc",
            workspace_path="data/t-dup",
        )
        db.add(tenant)
        db.flush()
        plan = ActionPlan(id="p-dup", tenant_id="t-dup", llm_summary="dup")
        db.add(plan)
        db.flush()
        item1 = ActionItem(
            plan_id="p-dup",
            tenant_id="t-dup",
            action_kind="create_invoice",
            candidate_source="pending_invoice",
            counterparty_slug="c1",
            original_amount=Decimal("1000.00"),
            final_amount=Decimal("1000.00"),
            description="Test 1",
            message_draft="Hi",
            dedup_key="t-dup:c1:inv1",
            execution_status="executing",
        )
        item2 = ActionItem(
            plan_id="p-dup",
            tenant_id="t-dup",
            action_kind="create_invoice",
            candidate_source="pending_invoice",
            counterparty_slug="c1",
            original_amount=Decimal("1000.00"),
            final_amount=Decimal("1000.00"),
            description="Test 2",
            message_draft="Hi",
            dedup_key="t-dup:c1:inv1",
            execution_status="created",
        )
        db.add_all([item1, item2])
        db.commit()

        # Excluding item1 MUST still detect item2!
        with pytest.raises(PolicyViolationError) as exc:
            PolicyGuard.validate_no_duplicate_action(
                db, tenant_id="t-dup", dedup_key="t-dup:c1:inv1", exclude_item_id=item1.id
            )
        assert exc.value.code == "POLICY_DUPLICATE_ACTIVE_ACTION"


def test_ua16_expires_hours_one_passes_with_shared_now() -> None:
    """UA-16: expires_hours=1 must not fail due to microsecond clock drift."""
    now = utc_now()
    PolicyGuard.validate_expires_at(now + timedelta(hours=1), now=now)


@pytest.mark.asyncio
async def test_ua08_unexpected_exception_never_leaves_item_stuck_in_executing() -> None:
    """UA-08: Unexpected runtime error during execution marks item 'failed', not 'executing'."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    memory = SqliteFtsMemoryProvider(factory)

    class _CrashingMcp:
        async def create_invoice(self, **kwargs: Any) -> dict[str, Any]:
            raise RuntimeError("boom unexpected")

    with factory() as db:
        tenant = Tenant(
            id="t-boom",
            name="Boom",
            encrypted_mcp_token="enc",
            send_receipts=False,
            workspace_path="data/t-boom",
        )
        db.add(tenant)
        db.flush()
        plan = ActionPlan(id="p-boom", tenant_id="t-boom", llm_summary="boom")
        db.add(plan)
        db.flush()
        item = ActionItem(
            plan_id="p-boom",
            tenant_id="t-boom",
            selected=True,
            action_kind="create_invoice",
            candidate_source="pending_invoice",
            counterparty_slug="c1",
            original_amount=Decimal("5000.00"),
            final_amount=Decimal("5000.00"),
            expires_hours=24,
            description="Test crash safety",
            message_draft="Hi",
            dedup_key="t-boom:c1:1",
            execution_status="queued",
        )
        db.add(item)
        db.commit()

        res = await execute_action_plan_hitl(
            db,
            tenant=tenant,
            plan=plan,
            mcp_client=_CrashingMcp(),  # type: ignore[arg-type]
            memory_provider=memory,
            verified_operator="CFO",
            confirm=True,
        )
        assert res["failed_count"] == 1
        assert res["plan_status"] == "failed"
        db.refresh(item)
        assert item.execution_status == "failed"
        assert "boom unexpected" in (item.error_message or "")


def test_ua15_ua17_ua27_api_guards_and_recurring_obligation_settlement(tmp_path: Path) -> None:
    """UA-15, UA-17, UA-27: Critical delete blocked, deliver IDOR 404, recurring paid advances."""
    _, client = _make_app(tmp_path, "guards")
    tid = client.post(
        "/api/v1/tenants",
        json={
            "name": "Guards Store",
            "mcp_token": "tok_guards_123456",
            "fallback_receipt_email": "orig@example.com",
        },
    ).json()["tenant"]["id"]

    # UA-17: Invalid timezone rejected; negative opening_balance rejected; clearing email works
    bad_tz = client.post(
        "/api/v1/tenants",
        json={"name": "Bad TZ", "mcp_token": "tok_badtz_123456", "timezone": "Mars/Phobos"},
    )
    assert bad_tz.status_code == 422

    bad_policy = client.patch(
        f"/api/v1/tenants/{tid}/policy",
        json={"max_discount_pct": "99.00"},
    )
    assert bad_policy.status_code == 422

    cleared = client.patch(
        f"/api/v1/tenants/{tid}/policy",
        json={"fallback_receipt_email": None},
    )
    assert cleared.status_code == 200
    assert cleared.json()["fallback_receipt_email"] is None

    # UA-15: Deliver for nonexistent/foreign invoice returns 404
    bad_deliver = client.post(
        f"/api/v1/tenants/{tid}/invoices/inv_foreign_999/deliver",
        json={"channel": "telegram", "target": "@demo", "message_text": "Hello"},
    )
    assert bad_deliver.status_code == 404

    # UA-15: Deleting unpaid critical obligation returns 422 POLICY_CRITICAL_OBLIGATION_LOCKED
    ob_crit = client.post(
        f"/api/v1/tenants/{tid}/obligations",
        json={
            "title": "ФОТ",
            "category_name": "ФОТ",
            "amount_value": "100000.00",
            "due_date": "2026-12-10",
            "recurrence": "monthly",
            "is_critical": True,
        },
    ).json()
    del_crit = client.delete(f"/api/v1/tenants/{tid}/obligations/{ob_crit['id']}")
    assert del_crit.status_code == 422
    assert del_crit.json()["error"]["code"] == "POLICY_CRITICAL_OBLIGATION_LOCKED"

    # UA-27: Marking monthly obligation paid settles current cycle and advances next cycle
    paid_res = client.patch(
        f"/api/v1/tenants/{tid}/obligations/{ob_crit['id']}",
        json={"is_paid": True},
    )
    assert paid_res.status_code == 200
    assert paid_res.json()["is_paid"] is False
    assert paid_res.json()["due_date"] == "2027-01-10"
    all_obs = client.get(f"/api/v1/tenants/{tid}/obligations").json()["items"]
    assert len(all_obs) == 2
    assert any(o["is_paid"] is True and o["due_date"] == "2026-12-10" for o in all_obs)


def test_ua15_edit_action_item_blocks_non_queued_with_409(tmp_path: Path) -> None:
    """UA-15: Editing an already created/executed action item returns 409."""
    app, client = _make_app(tmp_path, "edit409")
    tid = client.post(
        "/api/v1/tenants",
        json={"name": "Edit409", "mcp_token": "tok_edit409_123456"},
    ).json()["tenant"]["id"]

    with app.state.container.session_factory() as db:
        plan = ActionPlan(id="p-409", tenant_id=tid, llm_summary="test")
        db.add(plan)
        db.flush()
        item = ActionItem(
            plan_id="p-409",
            tenant_id=tid,
            action_kind="create_invoice",
            candidate_source="pending_invoice",
            counterparty_slug="c1",
            original_amount=Decimal("10000.00"),
            final_amount=Decimal("10000.00"),
            description="Created invoice",
            message_draft="Hi",
            dedup_key=f"{tid}:c1:1",
            execution_status="created",
        )
        db.add(item)
        db.commit()
        item_id = item.id

    res = client.patch(
        f"/api/v1/tenants/{tid}/action-plans/p-409/items/{item_id}",
        json={"discount_pct": "2.00"},
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "ACTION_ITEM_NOT_EDITABLE"


def test_ua26_advisor_readonly_question_does_not_create_action_plan(tmp_path: Path) -> None:
    """UA-26: Read-only analytics question MUST NOT create ActionPlan rows."""
    _, client = _make_app(tmp_path, "chat_ro")
    tid = client.post(
        "/api/v1/tenants",
        json={"name": "Chat RO", "mcp_token": "tok_chatro_123456"},
    ).json()["tenant"]["id"]

    r = client.post(
        f"/api/v1/tenants/{tid}/chat",
        json={"message": "Сколько у нас открытых счетов и какой план выручки на 2026 год?"},
    )
    assert r.status_code == 200
    assert r.json()["hitl_draft"] is None
    plans = client.get(f"/api/v1/tenants/{tid}/action-plans").json()["items"]
    assert plans == []

    # Action prompt mentioning year 2026 extracts real amount 45000, NOT 2026!
    r2 = client.post(
        f"/api/v1/tenants/{tid}/chat",
        json={"message": "Выставь счёт за 2026 год на 45000 ₽"},
    )
    assert r2.status_code == 200
    assert r2.json()["hitl_draft"] is not None
    assert r2.json()["hitl_draft"]["amount"] == "45000.00"


def test_ua11_cashflow_no_double_count_for_created_invoice_in_plan() -> None:
    """UA-11: Executed ActionItem (mcp_object_id in InvoiceCache) is not double-counted."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    as_of = date(2026, 12, 5)
    with factory() as db:
        tenant = Tenant(
            id="t-nodbl",
            name="NoDbl",
            encrypted_mcp_token="enc",
            opening_balance=Decimal("100000.00"),
            balance_as_of=as_of,
            safety_buffer=Decimal("20000.00"),
            workspace_path="data/t-nodbl",
        )
        db.add(tenant)
        db.flush()
        plan = ActionPlan(id="p-nodbl", tenant_id="t-nodbl", llm_summary="test")
        db.add(plan)
        db.flush()
        item = ActionItem(
            plan_id="p-nodbl",
            tenant_id="t-nodbl",
            selected=True,
            action_kind="create_invoice",
            candidate_source="chat_request",
            counterparty_slug="c1",
            original_amount=Decimal("100000.00"),
            final_amount=Decimal("100000.00"),
            expires_hours=24,
            description="New invoice",
            message_draft="Hi",
            dedup_key="t-nodbl:c1:1",
            execution_status="created",
            mcp_object_id="inv_new_1",
        )
        inv = InvoiceCache(
            tenant_id="t-nodbl",
            id="inv_new_1",
            status="pending",
            amount_value=Decimal("100000.00"),
            expires_at=datetime(2026, 12, 8, 12, 0, tzinfo=UTC),
        )
        db.add_all([item, inv])
        db.commit()

        fc = compute_cashflow_forecast(
            db, tenant=tenant, horizon_days=7, as_of=as_of, include_action_plan_id="p-nodbl"
        )
        # Day 2 optimistic balance must be exactly 100k (opening) + 100k (invoice) = 200k, NOT 265k!
        assert fc.series[1].optimistic_balance == Decimal("200000.00")


@pytest.mark.asyncio
async def test_ua23_sync_deduplicates_duplicate_payment_id_across_pages() -> None:
    """UA-23: Duplicate payment IDs across cursor pages must not raise IntegrityError."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        body = request.read().decode("utf-8")
        if '"tools/list"' in body:
            return httpx.Response(
                200,
                json={"jsonrpc": "2.0", "id": 1, "result": {"tools": [{"name": "get_payments"}]}},
            )
        calls += 1
        if calls == 1:
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": 2,
                    "result": {
                        "structuredContent": {
                            "items": [
                                {
                                    "id": "pay_dup_1",
                                    "status": "pending",
                                    "amount": {"value": "1000.00", "currency": "RUB"},
                                    "created_at": "2026-12-05T10:00:00Z",
                                }
                            ],
                            "next_cursor": "c2",
                        }
                    },
                },
            )
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": 3,
                "result": {
                    "structuredContent": {
                        "items": [
                            {
                                "id": "pay_dup_1",
                                "status": "succeeded",
                                "amount": {"value": "1000.00", "currency": "RUB"},
                                "created_at": "2026-12-05T10:00:00Z",
                            }
                        ],
                    }
                },
            },
        )

    with factory() as db:
        tenant = Tenant(
            id="t-syncdup",
            name="SyncDup",
            encrypted_mcp_token="enc",
            workspace_path="data/t-syncdup",
        )
        db.add(tenant)
        db.commit()

        mcp = YooKassaMcpClient(
            mcp_url="https://mcp.yookassa.ru/hackathon",
            mcp_token="tok_sync",
            transport=httpx.MockTransport(handler),
        )
        await sync_tenant_from_mcp(db, tenant=tenant, mcp_client=mcp, days_back=7)
        row = db.get(PaymentCache, ("t-syncdup", "pay_dup_1"))
        assert row is not None
        assert row.status == "succeeded"
        # UA-18: UTCDateTime restores timezone-aware UTC datetime from SQLite
        assert row.created_at.tzinfo is not None


@pytest.mark.asyncio
async def test_ua28_ua32_memory_forget_and_pii_card_regex() -> None:
    """UA-28 & UA-32: forget('cfo') keeps unrelated domain rows; card regex preserves tail."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    with factory() as db:
        db.add(
            Tenant(
                id="t-mem",
                name="Mem Store",
                encrypted_mcp_token="enc",
                workspace_path="data/tenants/t-mem",
            )
        )
        db.commit()
    mem = SqliteFtsMemoryProvider(factory)

    await mem.memorize(
        tenant_workspace="data/tenants/t-mem",
        domain=DOMAIN_CFO_CONSTITUTION,
        topic="rule1",
        text="VIP клиентам 0% скидки",
    )
    await mem.forget(tenant_workspace="data/tenants/t-mem", query="cfo")
    hits = await mem.query(
        tenant_workspace="data/tenants/t-mem",
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    assert len(hits) == 1

    masked = mask_pii_152fz("Оплата картой 4276 3800 1234 5678 за курс")
    assert "<CARD> за курс" in masked


def test_counterparty_linking_and_revenue_plan_in_advisor(tmp_path: Path) -> None:
    """Counterparty-only PATCH works and advisor cites monthly revenue plan metrics."""
    app, client = _make_app(tmp_path, "cp_plan")
    tid = client.post(
        "/api/v1/tenants",
        json={
            "name": "Plan & CP Store",
            "mcp_token": "tok_cpplan_123456",
            "opening_balance": "200000.00",
            "monthly_revenue_target": "1500000.00",
        },
    ).json()["tenant"]["id"]

    with app.state.container.session_factory() as db:
        db.add(
            PaymentCache(
                tenant_id=tid,
                id="pay_cp_1",
                status="succeeded",
                amount_value=Decimal("65000.00"),
                description="Оплата пакета VIP",
                created_at=utc_now(),
            )
        )
        db.commit()

    retag = client.patch(
        f"/api/v1/tenants/{tid}/payments/pay_cp_1/category",
        json={"counterparty_slug": "vip_anna", "apply_to_similar": True},
    )
    assert retag.status_code == 200
    txs = client.get(f"/api/v1/tenants/{tid}/transactions").json()["items"]
    assert txs[0]["counterparty_slug"] == "vip_anna"

    chat = client.post(
        f"/api/v1/tenants/{tid}/chat",
        json={"message": "Как мы идём по месячному плану выручки?"},
    )
    assert chat.status_code == 200
    body = chat.json()
    assert body["hitl_draft"] is None
    assert "1500000.00" in body["answer_markdown"]


def test_new_store_same_day_payments_compute_mtd_run_rate() -> None:
    """When all payments occurred today (new store), run_rate uses MTD pace instead of 0."""
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    as_of = date(2026, 12, 5)
    with factory() as db:
        tenant = Tenant(
            id="t-mtd",
            name="Fresh Store",
            encrypted_mcp_token="enc",
            opening_balance=Decimal("100000.00"),
            balance_as_of=as_of,
            safety_buffer=Decimal("20000.00"),
            monthly_revenue_target=Decimal("1500000.00"),
            workspace_path="data/t-mtd",
        )
        db.add(tenant)
        db.flush()
        db.add(
            PaymentCache(
                tenant_id="t-mtd",
                id="p_today",
                status="succeeded",
                amount_value=Decimal("161000.00"),
                created_at=datetime(2026, 12, 5, 12, 0, tzinfo=UTC),
            )
        )
        db.commit()

        fc = compute_cashflow_forecast(db, tenant=tenant, horizon_days=14, as_of=as_of)
        assert fc.revenue_plan.actual_net_to_date == Decimal("161000.00")
        assert fc.revenue_plan.historical_daily_run_rate == Decimal("32200.00")
        assert fc.revenue_plan.projected_month_end_net == Decimal("998200.00")
