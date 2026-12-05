"""Tests for native MCP create_refund, 54-FZ receipt verification, PolicyGuard 422, and REST."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.security.vault import generate_fernet_key
from app.yookassa_rest.refunds_client import YooKassaRestRefundClient


def test_native_mcp_refund_preview_policy_guard_and_execution_with_receipt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "refunds.db"
    settings = Settings(
        database_url=f"sqlite:///{db_file.as_posix()}",
        app_encryption_key=generate_fernet_key(),
        operator_session_secret="refund-hmac-secret",
        memory_backend="sqlite",
        data_dir=tmp_path / "data",
    )
    app = create_app(settings)

    def mcp_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        method = body["method"]
        req_id = body["id"]
        if method == "tools/list":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {"name": "get_payment"},
                            {"name": "get_refunds"},
                            {"name": "create_refund"},
                            {"name": "get_receipts"},
                        ]
                    },
                },
            )
        if method == "tools/call":
            name = body["params"]["name"]
            args = body["params"]["arguments"]
            if name == "get_payment":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "id": args["id"],
                                "status": "succeeded",
                                "amount": {"value": "15000.00", "currency": "RUB"},
                            }
                        },
                    },
                )
            if name == "get_refunds":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "items": [
                                    {
                                        "id": "ref_prev",
                                        "status": "succeeded",
                                        "amount": {"value": "5000.00", "currency": "RUB"},
                                    }
                                ]
                            }
                        },
                    },
                )
            if name == "create_refund":
                assert "receipt" in args
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "id": "ref_new_001",
                                "payment_id": args["payment_id"],
                                "status": "succeeded",
                                "amount": args["amount"],
                            }
                        },
                    },
                )
            if name == "get_receipts":
                assert args.get("refund_id") == "ref_new_001"
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "items": [{"id": "rec_ref_1", "status": "succeeded"}]
                            }
                        },
                    },
                )
        return httpx.Response(404)

    monkeypatch.setattr(
        app.state.container,
        "build_mcp_client",
        lambda _db, _tenant: YooKassaMcpClient(
            mcp_url="https://mcp.yookassa.ru/hackathon",
            mcp_token="fixture_tok",
            transport=httpx.MockTransport(mcp_handler),
        ),
    )

    client = TestClient(app)
    created = client.post(
        "/api/v1/tenants",
        json={
            "name": "Школа Вектор",
            "mcp_token": "fixture_token_12345",
            "fallback_receipt_email": "checks@vector.test",
        },
    ).json()
    tid = created["tenant"]["id"]

    # 1. Preview shows 10,000.00 available (15,000 - 5,000)
    prev = client.post(
        f"/api/v1/tenants/{tid}/refund-requests",
        json={
            "payment_id": "2d8b1b1e-000f-5000-8000-000000000099",
            "amount_value": "4000.00",
            "reason": "Частичный возврат за модуль",
            "execute_now": False,
        },
    )
    assert prev.status_code == 200
    assert prev.json()["available_to_refund"] == "10000.00"
    assert prev.json()["channel_preview"] == "mcp"

    # 2. Requesting 10,000.01 -> HTTP 422 POLICY_REFUND_EXCEEDS_AVAILABLE
    over = client.post(
        f"/api/v1/tenants/{tid}/refund-requests",
        json={
            "payment_id": "2d8b1b1e-000f-5000-8000-000000000099",
            "amount_value": "10000.01",
            "reason": "Превышение остатка",
            "execute_now": False,
        },
    )
    assert over.status_code == 422
    assert over.json()["error"]["code"] == "POLICY_REFUND_EXCEEDS_AVAILABLE"

    # 3. Execute without HMAC session -> HTTP 422 POLICY_HITL_APPROVAL_REQUIRED
    no_auth = client.post(
        f"/api/v1/tenants/{tid}/refund-requests",
        json={
            "payment_id": "2d8b1b1e-000f-5000-8000-000000000099",
            "amount_value": "4000.00",
            "reason": "Без сессии",
            "execute_now": True,
            "confirm": True,
        },
    )
    assert no_auth.status_code == 422
    assert no_auth.json()["error"]["code"] == "POLICY_HITL_APPROVAL_REQUIRED"

    # 4. Execute with verified HMAC operator session -> native MCP create_refund + receipt check
    sess = client.post(
        "/api/v1/session", json={"operator_name": "CFO Анна", "tenant_id": tid}
    ).json()
    ok = client.post(
        f"/api/v1/tenants/{tid}/refund-requests",
        headers={"X-Operator-Session": sess["session_token"]},
        json={
            "payment_id": "2d8b1b1e-000f-5000-8000-000000000099",
            "amount_value": "4000.00",
            "reason": "Частичный возврат за модуль",
            "execute_now": True,
            "confirm": True,
        },
    )
    assert ok.status_code == 200
    data = ok.json()
    assert data["channel"] == "mcp"
    assert data["refund_id"] == "ref_new_001"
    assert data["receipt_status"] == "succeeded"
    assert data["approved_by"] == "CFO Анна"


@pytest.mark.asyncio
async def test_rest_refund_fallback_sends_idempotence_key() -> None:
    seen_headers: dict[str, str] = {}

    def rest_handler(request: httpx.Request) -> httpx.Response:
        seen_headers["Idempotence-Key"] = request.headers.get("Idempotence-Key", "")
        return httpx.Response(200, json={"id": "ref_rest_1", "status": "succeeded"})

    rest = YooKassaRestRefundClient(
        shop_id="1531801",
        secret_key="test_secret_key",
        transport=httpx.MockTransport(rest_handler),
    )
    res = await rest.create_refund(
        payment_id="p_1",
        amount=Decimal("500.00"),
        currency="RUB",
        description="Fallback test",
        idempotence_key="idem-uuid-123",
    )
    assert res["id"] == "ref_rest_1"
    assert seen_headers["Idempotence-Key"] == "idem-uuid-123"
