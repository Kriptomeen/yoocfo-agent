"""Tests for interactive chat slash-invoice assist, DAGGER discount advice, draft & reject."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.db import InvoiceCache, PaymentCache, Tenant


def _make_client(tmp_path: Path) -> TestClient:
    settings = Settings(
        database_url=f"sqlite:///{(tmp_path / 'test_chat_inv.db').as_posix()}",
        data_dir=str(tmp_path / "data"),
        app_encryption_key=Fernet.generate_key().decode("ascii"),
        operator_session_secret="unit-test-session-secret-32-bytes!",
        memory_backend="sqlite",
        llm_provider="none",
        yookassa_shop_id="",
        yookassa_mcp_token="",
    )
    return TestClient(create_app(settings))


def _seed_tenant_with_counterparties(client: TestClient) -> tuple[str, str]:
    resp = client.post(
        "/api/v1/tenants",
        json={
            "name": "Test School",
            "shop_id": "1550099",
            "mcp_url": "https://mcp.yookassa.ru/hackathon",
            "mcp_token": "tok_test_1234567890",
            "starting_balance": "100000.00",
            "safety_buffer": "20000.00",
            "max_discount_pct": "10.00",
        },
    )
    assert resp.status_code == 201, resp.text
    tid = resp.json()["tenant"]["id"]

    for rule_text in (
        "Ученикам годовых VIP-пакетов не давать скидку — отправлять напоминание с 0%.",
        "Для клиентов с задержками оплаты максимальная скидка 7% при оплате в 48 часов.",
    ):
        r_rule = client.post(
            f"/api/v1/tenants/{tid}/rules",
            json={"rule_text": rule_text},
        )
        assert r_rule.status_code == 201, r_rule.text

    # Create two counterparties: reliable VIP & risky/late client
    r1 = client.post(
        f"/api/v1/tenants/{tid}/counterparties",
        json={
            "name": "ИП Смирнов (VIP)",
            "slug": "vip_smirnov",
            "role": "buyer",
            "email": "smirnov@example.ru",
        },
    )
    assert r1.status_code == 201, r1.text

    r2 = client.post(
        f"/api/v1/tenants/{tid}/counterparties",
        json={
            "name": "Пётр Волков",
            "slug": "student_petr",
            "role": "buyer",
            "email": "petr@example.ru",
        },
    )
    assert r2.status_code == 201, r2.text

    # Seed payment/invoice history directly in DB
    container = client.app.state.container  # type: ignore[attr-defined]
    now = datetime.now(UTC)
    with container.session_factory() as db:
        tenant = db.get(Tenant, tid)
        assert tenant is not None
        db.add(
            PaymentCache(
                tenant_id=tid,
                id="pay_ok_1",
                status="succeeded",
                amount_value=Decimal("65000.00"),
                amount_currency="RUB",
                description="Годовой VIP-курс Python Pro",
                counterparty_slug="vip_smirnov",
                created_at=now,
                synced_at=now,
            )
        )
        db.add(
            InvoiceCache(
                tenant_id=tid,
                id="inv_pending_1",
                status="pending",
                amount_value=Decimal("19900.00"),
                original_amount_value=Decimal("19900.00"),
                amount_currency="RUB",
                url="https://yoomoney.ru/checkout/inv_pending_1",
                description="Оплата курса Python Pro — Поток 12",
                counterparty_slug="student_petr",
                created_at=now,
                synced_at=now,
            )
        )
        db.commit()

    return tid, "vip_smirnov"


def test_invoice_assist_reliable_vs_late_payer(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        tid, _ = _seed_tenant_with_counterparties(client)

        # Reliable VIP payer -> 0% discount & purpose recalled
        res_ok = client.get(
            f"/api/v1/tenants/{tid}/chat/invoice-assist",
            params={"counterparty_slug": "vip_smirnov"},
        )
        assert res_ok.status_code == 200, res_ok.text
        data_ok = res_ok.json()
        assert data_ok["payment_discipline"] == "reliable"
        assert data_ok["recommended_discount_pct"] == "0.00"
        assert "Годовой VIP-курс Python Pro" in data_ok["suggested_purposes"]
        assert "скидка не нужна" in data_ok["discount_rationale"].lower()

        # Late/unpaid payer -> max discount from rules (7%) & purpose recalled
        res_late = client.get(
            f"/api/v1/tenants/{tid}/chat/invoice-assist",
            params={"counterparty_slug": "student_petr"},
        )
        assert res_late.status_code == 200, res_late.text
        data_late = res_late.json()
        assert data_late["payment_discipline"] == "late_or_risky"
        assert data_late["recommended_discount_pct"] == "7.00"
        assert "Оплата курса Python Pro — Поток 12" in data_late["suggested_purposes"]


def test_chat_invoice_draft_and_reject(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        tid, _ = _seed_tenant_with_counterparties(client)

        # Create draft via interactive endpoint
        draft_resp = client.post(
            f"/api/v1/tenants/{tid}/chat/invoice-draft",
            json={
                "counterparty_slug": "student_petr",
                "description": "Оплата курса Python Pro — Поток 12",
                "amount": "20000.00",
            },
        )
        assert draft_resp.status_code == 200, draft_resp.text
        body = draft_resp.json()
        draft = body["hitl_draft"]
        assert draft is not None
        assert draft["action_kind"] == "create_invoice"
        assert draft["counterparty"] == "student_petr"
        assert draft["discount_pct"] == "7.00"
        assert draft["amount"] == "18600.00"
        assert draft["policy_ok"] is True

        # Reject draft cleanly without hitting YooKassa
        rej = client.post(f"/api/v1/tenants/{tid}/action-plans/{draft['plan_id']}/reject")
        assert rej.status_code == 200, rej.text
        assert rej.json()["status"] == "rejected"


def test_chat_direct_slash_command_creates_invoice_draft(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        tid, _ = _seed_tenant_with_counterparties(client)

        chat_resp = client.post(
            f"/api/v1/tenants/{tid}/chat",
            json={"message": "Выстави счёт /ИП Смирнов [Годовой VIP-курс Python Pro] 45000"},
        )
        assert chat_resp.status_code == 200, chat_resp.text
        body = chat_resp.json()
        assert body["hitl_draft"] is not None
        assert body["hitl_draft"]["counterparty"] == "vip_smirnov"
        assert body["hitl_draft"]["description"] == "Годовой VIP-курс Python Pro"
        assert body["hitl_draft"]["amount"] == "45000.00"
        assert body["hitl_draft"]["discount_pct"] == "0.00"
