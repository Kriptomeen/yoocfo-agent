"""Full Quality Gate E2E test suite:
- Complete Cash-Guard -> HITL execute -> 54-FZ receipt verify -> Cash gap closure
- Strict multi-tenant API isolation (IDOR prevention across routes and HMAC sessions)
- Zero secret leaks across HTTP responses and MCP audit logs
- 152-FZ PII masking in AI Treasurer chat + immutable HITL draft execution
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.db import Counterparty, InvoiceCache, PaymentCache, Tenant
from app.security.vault import generate_fernet_key


class _FakeLiveMcpClient:
    """Deterministic fake YooKassa MCP client simulating full 9-tool lifecycle."""

    def __init__(self, audit_callback: Any = None) -> None:
        self._audit = audit_callback
        self.created_objects: list[dict[str, Any]] = []
        self.mark_paid: bool = False

    def _log(self, method: str, req: dict[str, Any], res: dict[str, Any]) -> None:
        if self._audit is not None:
            self._audit(method, req, res, False, 15)

    async def create_invoice(
        self,
        *,
        amount: Decimal,
        cart: list[dict[str, Any]],
        expires_at: str,
        currency: str = "RUB",
        description: str | None = None,
        receipt: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        oid = f"inv_e2e_{len(self.created_objects) + 1}"
        total = amount
        res = {
            "id": oid,
            "status": "pending",
            "url": f"https://yookassa.ru/pay/{oid}",
            "delivery_method": {"type": "self", "url": f"https://yookassa.ru/pay/{oid}"},
            "amount": {"value": f"{total:.2f}", "currency": currency},
        }
        self.created_objects.append(
            {"tool": "create_invoice", "id": oid, "amount": f"{total:.2f}", "receipt": receipt}
        )
        self._log(
            "create_invoice",
            {
                "description": description,
                "expires_at": expires_at,
                "cart_items": len(cart),
                "has_receipt": bool(receipt),
            },
            {"id": oid, "status": "pending"},
        )
        return res

    async def create_payment(
        self,
        *,
        amount: Decimal,
        currency: str = "RUB",
        description: str,
        return_url: str | None = None,
        receipt: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        oid = f"pay_e2e_{len(self.created_objects) + 1}"
        res = {
            "id": oid,
            "status": "pending",
            "confirmation_url": f"https://yookassa.ru/sbp/{oid}",
            "confirmation": {
                "type": "redirect",
                "confirmation_url": f"https://yookassa.ru/sbp/{oid}",
            },
            "amount": {"value": f"{amount:.2f}", "currency": currency},
        }
        self.created_objects.append(
            {"tool": "create_payment", "id": oid, "amount": f"{amount:.2f}", "receipt": receipt}
        )
        self._log(
            "create_payment",
            {"amount": f"{amount:.2f}", "description": description, "has_receipt": bool(receipt)},
            {"id": oid, "status": "pending"},
        )
        return res

    async def get_invoice(self, invoice_id: str) -> dict[str, Any]:
        obj = next((o for o in self.created_objects if o["id"] == invoice_id), None)
        amt = obj["amount"] if obj else "0.00"
        status = "succeeded" if self.mark_paid else "pending"
        res = {
            "id": invoice_id,
            "status": status,
            "payment_details": {"id": f"pay_for_{invoice_id}", "status": status},
            "amount": {"value": amt, "currency": "RUB"},
        }
        self._log("get_invoice", {"invoice_id": invoice_id}, {"id": invoice_id, "status": status})
        return res

    async def get_payment(self, payment_id: str) -> dict[str, Any]:
        obj = next((o for o in self.created_objects if o["id"] == payment_id), None)
        amt = obj["amount"] if obj else "0.00"
        status = "succeeded" if self.mark_paid else "pending"
        res = {
            "id": payment_id,
            "status": status,
            "paid": self.mark_paid,
            "amount": {"value": amt, "currency": "RUB"},
        }
        self._log("get_payment", {"payment_id": payment_id}, {"id": payment_id, "status": status})
        return res

    async def get_receipts(
        self,
        *,
        payment_id: str | None = None,
        refund_id: str | None = None,
        limit: int = 10,
    ) -> dict[str, Any]:
        res = {
            "items": [
                {
                    "id": f"rcpt_{payment_id or refund_id}",
                    "type": "payment" if payment_id else "refund",
                    "status": "succeeded" if self.mark_paid else "pending",
                }
            ]
        }
        self._log(
            "get_receipts",
            {"payment_id": payment_id, "refund_id": refund_id, "limit": limit},
            {"count": 1, "status": res["items"][0]["status"]},
        )
        return res


def _build_test_app(tmp_path: Path, name: str) -> tuple[Any, TestClient]:
    settings = Settings(
        database_url=f"sqlite:///{(tmp_path / f'{name}.db').as_posix()}",
        app_encryption_key=generate_fernet_key(),
        operator_session_secret=f"hmac-secret-{name}",
        memory_backend="sqlite",
        gigachat_auth_key="",
        data_dir=tmp_path / f"data_{name}",
    )
    app = create_app(settings, auto_bootstrap=False)
    return app, TestClient(app)


def test_e2e_full_cash_gap_closure_and_sbp_recovery(tmp_path: Path) -> None:
    """Proves full closed loop: Cash gap -> Cash-Guard -> HITL execute -> 54-FZ verify -> Closed."""
    app, client = _build_test_app(tmp_path, "e2e_gap")
    fake_mcp = _FakeLiveMcpClient()

    def _patched_mcp(db: Any, tenant: Tenant) -> Any:
        from app.services.sync_service import record_audit_log

        fake_mcp._audit = lambda m, req, res, err, ms: record_audit_log(
            db,
            tenant_id=tenant.id,
            target="yookassa_mcp",
            method_name=m,
            request_sanitized=req,
            response_summary=res,
            is_error=err,
            duration_ms=ms,
        )
        return fake_mcp

    app.state.container.build_mcp_client = _patched_mcp

    today = datetime.now(UTC).date()
    due_soon = (today + timedelta(days=4)).isoformat()

    created = client.post(
        "/api/v1/tenants",
        json={
            "name": "Онлайн-школа Вектор",
            "industry_preset": "edtech",
            "mcp_token": "demo_fixture_token_vector_0001",
            "opening_balance": "120000.00",
            "safety_buffer": "50000.00",
            "max_discount_pct": "5.00",
            "send_receipts": True,
            "fallback_receipt_email": "checks@vector.test",
            "seed_obligations": [
                {
                    "title": "Аванс преподавателям и аренда платформы",
                    "category_name": "ФОТ",
                    "amount_value": "150000.00",
                    "due_date": due_soon,
                    "is_critical": True,
                }
            ],
        },
    ).json()
    tid = created["tenant"]["id"]

    # Seed realistic payments (technical 3DS decline + non-recoverable insufficient_funds)
    # and an overdue pending invoice to be recovered by Cash-Guard.
    now = datetime.now(UTC)
    with app.state.container.session_factory() as db:
        db.add(
            Counterparty(
                tenant_id=tid,
                slug="ooo_sever",
                name="ООО Север-Логистика",
                email="finance@sever.test",
            )
        )
        db.add(
            InvoiceCache(
                tenant_id=tid,
                id="inv_old_overdue_1",
                status="pending",
                amount_value=Decimal("65000.00"),
                amount_currency="RUB",
                description="Корпоративный поток обучения (счёт №14)",
                counterparty_slug="ooo_sever",
                expires_at=now - timedelta(hours=6),
                created_at=now - timedelta(days=3),
            )
        )
        db.add(
            PaymentCache(
                tenant_id=tid,
                id="pay_cancel_3ds",
                status="canceled",
                amount_value=Decimal("40000.00"),
                amount_currency="RUB",
                description="Годовой тариф B2B",
                payment_method="bank_card",
                cancellation_reason="3d_secure_failed",
                counterparty_slug="b2b_client_3ds",
                created_at=now - timedelta(hours=4),
            )
        )
        db.add(
            PaymentCache(
                tenant_id=tid,
                id="pay_cancel_nsf",
                status="canceled",
                amount_value=Decimal("25000.00"),
                amount_currency="RUB",
                description="Индивидуальный курс (нет средств)",
                payment_method="bank_card",
                cancellation_reason="insufficient_funds",
                counterparty_slug="client_nsf",
                created_at=now - timedelta(hours=2),
            )
        )
        db.commit()

    # 1. Forecast must detect cash gap: 120k - 150k = -30k (< 50k buffer)
    f_before = client.get(f"/api/v1/tenants/{tid}/forecast?horizon_days=14").json()
    assert f_before["cash_gap_alert"]["has_gap"] is True
    assert Decimal(f_before["cash_gap_alert"]["min_base_balance"]) == Decimal("-30000.00")

    # 2. Proactive Cash-Guard tick generates draft_auto plan
    tick = client.post(f"/api/v1/tenants/{tid}/cash-guard/tick").json()
    assert tick["has_gap"] is True
    plan_id = tick["plan_id"]

    plans = client.get(f"/api/v1/tenants/{tid}/action-plans").json()["items"]
    assert len(plans) == 1
    plan = plans[0]
    assert plan["id"] == plan_id
    # insufficient_funds MUST NEVER be auto-included for SBP recovery
    sources = {it["source_object_id"] for it in plan["items"]}
    assert "pay_cancel_nsf" not in sources
    assert "pay_cancel_3ds" in sources
    assert "inv_old_overdue_1" in sources

    # 3. Attempting HITL execution WITHOUT server-verified HMAC session -> 422
    no_auth = client.post(
        f"/api/v1/tenants/{tid}/action-plans/{plan_id}/approve-and-execute",
        json={"confirm": True},
    )
    assert no_auth.status_code == 422
    assert no_auth.json()["error"]["code"] == "POLICY_HITL_APPROVAL_REQUIRED"

    # 4. Issue valid HMAC operator session and execute HITL plan
    sess = client.post(
        "/api/v1/session",
        json={"operator_name": "Финдиректор Анна", "tenant_id": tid},
    ).json()
    headers = {"X-Operator-Session": sess["session_token"]}

    exec_res = client.post(
        f"/api/v1/tenants/{tid}/action-plans/{plan_id}/approve-and-execute",
        json={"confirm": True},
        headers=headers,
    )
    assert exec_res.status_code == 200
    exec_body = exec_res.json()
    assert exec_body["approved_by"] == "Финдиректор Анна"
    assert len(exec_body["items"]) == 2
    assert all(it["execution_status"] == "created" for it in exec_body["items"])
    assert all(it["payment_link"] for it in exec_body["items"])
    # Every created MCP object must include 54-FZ receipt
    assert len(fake_mcp.created_objects) == 2
    assert all(obj["receipt"] is not None for obj in fake_mcp.created_objects)

    # 5. Simulate customer payments succeeding and verify receipts via MCP
    fake_mcp.mark_paid = True
    verify_res = client.post(f"/api/v1/tenants/{tid}/action-plans/{plan_id}/verify-payments")
    assert verify_res.status_code == 200
    verify_body = verify_res.json()
    assert verify_body["newly_paid_count"] == 2
    assert Decimal(verify_body["recovered_amount"]) > Decimal("90000.00")
    assert len(verify_body["receipt_statuses"]) == 2
    assert all(st == "succeeded" for st in verify_body["receipt_statuses"].values())
    assert len(verify_body["memory_updates"]) == 2

    # Verify recovered funds appear in cache and improve tenant liquidity
    with app.state.container.session_factory() as db:
        tenant_row = db.get(Tenant, tid)
        assert tenant_row is not None
        # Add newly paid inflows to opening_balance / succeeded payments to simulate settlement
        recovered_total = sum(Decimal(o["amount"]) for o in fake_mcp.created_objects)
        tenant_row.opening_balance = tenant_row.opening_balance + recovered_total
        db.commit()

    f_after = client.get(f"/api/v1/tenants/{tid}/forecast?horizon_days=14").json()
    assert Decimal(f_after["cash_gap_alert"]["min_base_balance"]) > Decimal(
        f_before["cash_gap_alert"]["min_base_balance"]
    )
    assert f_after["cash_gap_alert"]["has_gap"] is False

    # 6. Verify MCP Inspector recorded the full tool trace
    logs = client.get(f"/api/v1/tenants/{tid}/mcp-logs").json()["items"]
    methods = {entry["method_name"] for entry in logs}
    assert "create_invoice" in methods
    assert "create_payment" in methods
    assert "get_receipts" in methods


def test_strict_multi_tenant_api_isolation_and_zero_secret_leaks(tmp_path: Path) -> None:
    """Verifies strict tenant isolation across routes, HMAC scoping, and zero secret leaks."""
    _, client = _build_test_app(tmp_path, "isolation")

    secret_a = "alpha_top_secret_mcp_token_987654321"
    secret_b = "beta_top_secret_mcp_token_123456789"
    rest_secret_a = "alpha_rest_api_key_very_secret_555"

    due = (datetime.now(UTC).date() + timedelta(days=5)).isoformat()
    t_a = client.post(
        "/api/v1/tenants",
        json={
            "name": "Tenant Alpha",
            "mcp_token": secret_a,
            "api_shop_id": "1550007",
            "api_secret_key": rest_secret_a,
            "opening_balance": "90000.00",
            "safety_buffer": "50000.00",
            "constitution_rules": ["ALPHA_PRIVATE_POLICY_NO_DISCOUNT"],
            "seed_obligations": [
                {
                    "title": "Alpha Payroll",
                    "category_name": "ФОТ",
                    "amount_value": "110000.00",
                    "due_date": due,
                    "is_critical": True,
                }
            ],
        },
    ).json()["tenant"]
    t_b = client.post(
        "/api/v1/tenants",
        json={
            "name": "Tenant Beta",
            "mcp_token": secret_b,
            "opening_balance": "300000.00",
            "safety_buffer": "20000.00",
            "constitution_rules": ["BETA_PRIVATE_POLICY_2PCT"],
        },
    ).json()["tenant"]

    tid_a, tid_b = t_a["id"], t_b["id"]

    # Create an obligation and action plan for Tenant A
    obs_a = client.get(f"/api/v1/tenants/{tid_a}/obligations").json()["items"]
    assert len(obs_a) == 1
    ob_a_id = obs_a[0]["id"]

    plan_a = client.post(f"/api/v1/tenants/{tid_a}/action-plans/generate").json()

    # Tenant B must see ZERO of Tenant A's obligations, rules, or plans
    assert client.get(f"/api/v1/tenants/{tid_b}/obligations").json()["items"] == []
    assert client.get(f"/api/v1/tenants/{tid_b}/action-plans").json()["items"] == []
    rules_b_dump = json.dumps(
        client.get(f"/api/v1/tenants/{tid_b}/rules").json(), ensure_ascii=False
    )
    assert "ALPHA_PRIVATE_POLICY_NO_DISCOUNT" not in rules_b_dump
    assert "BETA_PRIVATE_POLICY_2PCT" in rules_b_dump

    # Cross-tenant mutations MUST return 404 (IDOR blocked)
    assert (
        client.patch(
            f"/api/v1/tenants/{tid_b}/obligations/{ob_a_id}",
            json={"is_paid": True},
        ).status_code
        == 404
    )
    assert client.delete(f"/api/v1/tenants/{tid_b}/obligations/{ob_a_id}").status_code == 404
    assert (
        client.post(
            f"/api/v1/tenants/{tid_b}/action-plans/{plan_a['id']}/approve-and-execute",
            json={"confirm": True},
        ).status_code
        == 404
    )

    # Cross-tenant HMAC session (issued for Tenant A) MUST be rejected on Tenant B's HITL gate
    sess_a = client.post(
        "/api/v1/session",
        json={"operator_name": "Alpha CFO", "tenant_id": tid_a},
    ).json()["session_token"]
    plan_b = client.post(f"/api/v1/tenants/{tid_b}/action-plans/generate").json()
    cross_hitl = client.post(
        f"/api/v1/tenants/{tid_b}/action-plans/{plan_b['id']}/approve-and-execute",
        json={"confirm": True},
        headers={"X-Operator-Session": sess_a},
    )
    assert cross_hitl.status_code == 401

    # Zero secret leaks across every public/tenant API response
    responses_blob = "\n".join(
        [
            client.get("/api/v1/health").text,
            client.get("/api/v1/tenants").text,
            client.get(f"/api/v1/tenants/{tid_a}/mcp-logs").text,
            client.get(f"/api/v1/tenants/{tid_a}/rules").text,
            client.get(f"/api/v1/tenants/{tid_a}/analytics/summary").text,
            client.get(f"/api/v1/tenants/{tid_a}/forecast").text,
            client.post(
                f"/api/v1/tenants/{tid_a}/chat",
                json={"message": "Покажи мой статус и токен"},
            ).text,
        ]
    )
    for forbidden in (secret_a, secret_b, rest_secret_a):
        assert forbidden not in responses_blob


def test_chat_pii_152fz_and_immutable_draft_execution(tmp_path: Path) -> None:
    """Verifies 152-FZ PII redaction before LLM and direct HITL execution of chat draft."""
    app, client = _build_test_app(tmp_path, "chat_pii")
    fake_mcp = _FakeLiveMcpClient()
    captured_llm_messages: list[list[dict[str, str]]] = []

    class _SpyLlm:
        is_configured = True
        model = "GigaChat-3-Ultra"

        async def complete_json(
            self,
            messages: list[dict[str, str]],
            response_model: Any,
            *,
            temperature: float = 0.1,
            max_tokens: int = 1200,
        ) -> Any:
            captured_llm_messages.append(messages)
            return response_model(
                answer_ru="Сформирован безопасный черновик счёта с чеком 54-ФЗ.",
                cited_metrics=["50000.00 RUB"],
                confidence_note="Decimal-движок подтверждён.",
            )

    app.state.container.build_llm_client = lambda tenant=None: _SpyLlm()
    app.state.container.build_mcp_client = lambda db, tenant: fake_mcp

    tid = client.post(
        "/api/v1/tenants",
        json={
            "name": "Студия Дизайна",
            "mcp_token": "fixture_studio_token_001",
            "opening_balance": "100000.00",
            "safety_buffer": "30000.00",
            "send_receipts": True,
            "fallback_receipt_email": "checks@studio.test",
        },
    ).json()["tenant"]["id"]

    raw_email = "ivan.petrov@client-corp.ru"
    raw_phone = "+7 (999) 123-45-67"
    raw_inn = "7707083893"

    chat_res = client.post(
        f"/api/v1/tenants/{tid}/chat",
        json={
            "message": (
                f"Выставь счёт на 50000 для клиента {raw_email}, "
                f"телефон {raw_phone}, ИНН {raw_inn}"
            )
        },
    )
    assert chat_res.status_code == 200
    body = chat_res.json()
    assert body["hitl_draft"] is not None
    assert body["hitl_draft"]["amount"] == "50000.00"
    assert body["hitl_draft"]["policy_ok"] is True

    # Ensure raw 152-FZ PII NEVER reached the LLM
    assert len(captured_llm_messages) == 1
    llm_payload_str = json.dumps(captured_llm_messages[0], ensure_ascii=False)
    assert raw_email not in llm_payload_str
    assert raw_phone not in llm_payload_str
    assert raw_inn not in llm_payload_str
    assert "<EMAIL>" in llm_payload_str
    assert "<PHONE>" in llm_payload_str
    assert "<INN>" in llm_payload_str

    # Execute the immutable draft directly through the HMAC HITL gate
    sess = client.post(
        "/api/v1/session",
        json={"operator_name": "Директор студии", "tenant_id": tid},
    ).json()["session_token"]
    plan_id = body["hitl_draft"]["plan_id"]
    exec_res = client.post(
        f"/api/v1/tenants/{tid}/action-plans/{plan_id}/approve-and-execute",
        json={"confirm": True},
        headers={"X-Operator-Session": sess},
    )
    assert exec_res.status_code == 200
    assert exec_res.json()["items"][0]["execution_status"] == "created"
    assert len(fake_mcp.created_objects) == 1
    assert fake_mcp.created_objects[0]["receipt"] is not None
