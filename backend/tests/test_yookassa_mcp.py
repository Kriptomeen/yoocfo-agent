"""Tests for YooKassa Streamable HTTP MCP client, aliasing, SSE, and 54-FZ receipts."""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

import httpx
import pytest

from app.mcp_client.capabilities import build_receipt_54fz, detect_capabilities
from app.mcp_client.yookassa_mcp import YooKassaMcpClient, YooKassaMcpError


@pytest.mark.asyncio
async def test_mcp_client_sse_aliasing_and_audit_redaction() -> None:
    audit_events: list[tuple[str, dict[str, Any], dict[str, Any] | None, bool, int]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == "Bearer secret_fixture_token"
        assert request.headers["Mcp-Param-Gateway-Id"] == "gw-42"
        body = json.loads(request.content.decode("utf-8"))
        method = body["method"]
        req_id = body["id"]

        if method == "initialize":
            return httpx.Response(
                200,
                headers={"Content-Type": "application/json", "Mcp-Session-Id": "sid-1"},
                json={"jsonrpc": "2.0", "id": req_id, "result": {"serverInfo": {"name": "YK"}}},
            )
        if method == "tools/list":
            sse_payload = json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {"name": "create_payment"},
                            {"name": "get_payment"},
                            {"name": "get_payments_list"},
                            {"name": "create_invoice"},
                            {"name": "get_invoice"},
                            {"name": "create_refund"},
                            {"name": "get_refund"},
                            {"name": "get_refunds_list"},
                            {"name": "get_receipts"},
                        ]
                    },
                }
            )
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                text=f"event: message\ndata: {sse_payload}\n\n",
            )
        if method == "tools/call":
            name = body["params"]["name"]
            if name == "get_payments_list":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "structuredContent": {
                                "items": [{"id": "p1", "status": "succeeded"}],
                                "next_cursor": "cur_2",
                            }
                        },
                    },
                )
            if name == "create_invoice":
                return httpx.Response(
                    200,
                    json={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": True,
                            "content": [{"type": "text", "text": "forbidden: invoices disabled"}],
                        },
                    },
                )
        return httpx.Response(404)

    client = YooKassaMcpClient(
        mcp_url="https://mcp.yookassa.ru/hackathon",
        mcp_token="secret_fixture_token",
        gateway_id="gw-42",
        audit_callback=lambda m, req, res, err, ms: audit_events.append((m, req, res, err, ms)),
        transport=httpx.MockTransport(handler),
    )

    caps = await client.probe_capabilities()
    assert caps.store_mode == "live_hackathon_full"
    assert caps.has_invoices is True
    assert caps.has_mcp_refunds is True
    assert caps.has_receipts is True
    assert caps.resolved_names["get_payments"] == "get_payments_list"

    payments = await client.get_payments(limit=10)
    assert len(payments["items"]) == 1
    assert payments["next_cursor"] == "cur_2"

    with pytest.raises(YooKassaMcpError) as exc_info:
        await client.create_invoice(
            amount=Decimal("1000.00"),
            cart=[{"description": "Курс", "price": {"value": "1000.00", "currency": "RUB"}}],
            expires_at="2026-12-08T12:00:00Z",
        )
    assert exc_info.value.is_forbidden is True

    # Ensure token never appears in any audit payload
    assert "secret_fixture_token" not in json.dumps(audit_events)


@pytest.mark.asyncio
async def test_get_receipts_mutual_exclusivity() -> None:
    client = YooKassaMcpClient(mcp_url="https://mcp.yookassa.ru/hackathon", mcp_token="tok")
    with pytest.raises(ValueError, match="mutually exclusive|not both"):
        await client.get_receipts(payment_id="p1", refund_id="r1")


def test_build_receipt_54fz_exact_decimal_and_validation() -> None:
    receipt = build_receipt_54fz(
        amount_value=Decimal("14990.50"),
        description="  Курс Python   Pro  ",
        customer_email="student@example.com",
        tax_system_code=2,
        vat_code=1,
    )
    assert receipt["customer"] == {"email": "student@example.com"}
    assert receipt["internet"] is True
    assert receipt["items"][0]["amount"]["value"] == "14990.50"
    assert receipt["items"][0]["description"] == "Курс Python Pro"

    with pytest.raises(ValueError, match="email or phone"):
        build_receipt_54fz(amount_value=Decimal("100.00"), description="Test")

    caps_fallback = detect_capabilities(["create_payment", "get_payment", "get_payments"])
    assert caps_fallback.store_mode == "test_fallback"
    assert caps_fallback.has_invoices is False
