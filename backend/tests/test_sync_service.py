"""Tests for cursor-paginated SyncService (3 pages, refunds, tracked invoices, audit logs)."""

from __future__ import annotations

import json
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import select

from app.mcp_client.yookassa_mcp import YooKassaMcpClient
from app.models.db import (
    InvoiceCache,
    McpAuditLog,
    PaymentCache,
    RefundCache,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
)
from app.services.sync_service import record_audit_log, sync_tenant_from_mcp


@pytest.mark.asyncio
async def test_sync_service_three_page_pagination_refunds_and_invoice_refresh() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)

    with factory() as db:
        tenant = Tenant(
            id="tenant-sync",
            name="Школа Вектор",
            encrypted_mcp_token="enc",
            workspace_path="data/tenants/tenant-sync",
        )
        inv = InvoiceCache(
            tenant_id=tenant.id,
            id="inv_00000000000000000000000000000000001",
            status="pending",
            amount_value=Decimal("25000.00"),
            amount_currency="RUB",
            description="Курс Python Pro",
        )
        db.add(tenant)
        db.flush()
        db.add(inv)
        db.commit()

    def handler(request: httpx.Request) -> httpx.Response:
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
                            {"name": "get_payments"},
                            {"name": "get_payment"},
                            {"name": "create_payment"},
                            {"name": "create_invoice"},
                            {"name": "get_invoice"},
                            {"name": "create_refund"},
                            {"name": "get_refunds"},
                            {"name": "get_refund"},
                            {"name": "get_receipts"},
                        ]
                    },
                },
            )
        if method == "tools/call":
            name = body["params"]["name"]
            args = body["params"]["arguments"]
            if name == "get_payments":
                cur = args.get("cursor")
                if cur is None:
                    items = [
                        {
                            "id": "p1",
                            "status": "succeeded",
                            "amount": {"value": "15000.00", "currency": "RUB"},
                            "description": "Оплата курса #101",
                            "payment_method": {"type": "bank_card", "id": "pm_saved_1"},
                            "created_at": "2026-12-03T10:00:00Z",
                        }
                    ]
                    nxt: str | None = "page2"
                elif cur == "page2":
                    items = [
                        {
                            "id": "p2",
                            "status": "canceled",
                            "amount": {"value": "18000.00", "currency": "RUB"},
                            "description": "Оплата курса #102",
                            "payment_method": {"type": "bank_card"},
                            "cancellation_details": {"reason": "3d_secure_failed"},
                            "created_at": "2026-12-04T11:00:00Z",
                        }
                    ]
                    nxt = "page3"
                else:
                    items = [
                        {
                            "id": "p3",
                            "status": "succeeded",
                            "amount": {"value": "12000.00", "currency": "RUB"},
                            "description": "Подписка SaaS #103",
                            "payment_method": {"type": "sbp"},
                            "created_at": "2026-12-05T08:00:00Z",
                        }
                    ]
                    nxt = None
                sc: dict[str, object] = {"items": items}
                if nxt:
                    sc["next_cursor"] = nxt
                return httpx.Response(
                    200,
                    json={"jsonrpc": "2.0", "id": req_id, "result": {"structuredContent": sc}},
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
                                        "id": "r1",
                                        "payment_id": "p1",
                                        "status": "succeeded",
                                        "amount": {"value": "3000.00", "currency": "RUB"},
                                        "description": "Частичный возврат",
                                        "created_at": "2026-12-04T12:00:00Z",
                                    }
                                ]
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
                                "id": args["id"],
                                "status": "succeeded",
                                "payment_details": {"id": "p_from_inv", "status": "succeeded"},
                            }
                        },
                    },
                )
        return httpx.Response(404)

    with factory() as db:
        t = db.get(Tenant, "tenant-sync")
        assert t is not None
        client = YooKassaMcpClient(
            mcp_url="https://mcp.yookassa.ru/hackathon",
            mcp_token="fixture_token",
            audit_callback=lambda m, req, res, err, ms: record_audit_log(
                db,
                tenant_id=t.id,
                target="yookassa_mcp",
                method_name=m,
                request_sanitized=req,
                response_summary=res,
                is_error=err,
                duration_ms=ms,
            ),
            transport=httpx.MockTransport(handler),
        )
        res = await sync_tenant_from_mcp(db, tenant=t, mcp_client=client, days_back=30)

        assert res.payments_fetched == 3
        assert res.refunds_fetched == 1
        assert res.invoices_refreshed == 1
        assert res.store_mode == "live_hackathon_full"

        p1 = db.get(PaymentCache, (t.id, "p1"))
        p2 = db.get(PaymentCache, (t.id, "p2"))
        assert p1 is not None and p1.payment_method_id == "pm_saved_1"
        assert p2 is not None and p2.cancellation_reason == "3d_secure_failed"
        assert p1.normalized_desc == "оплата курса #<NUM>"
        assert p1.normalized_desc_hash == p2.normalized_desc_hash

        ref = db.get(RefundCache, (t.id, "r1"))
        assert ref is not None and ref.amount_value == Decimal("3000.00")

        refreshed_inv = db.get(InvoiceCache, (t.id, "inv_00000000000000000000000000000000001"))
        assert refreshed_inv is not None
        assert refreshed_inv.status == "succeeded"
        assert refreshed_inv.linked_payment_id == "p_from_inv"

        logs = list(db.scalars(select(McpAuditLog).where(McpAuditLog.tenant_id == t.id)).all())
        assert len(logs) >= 5
