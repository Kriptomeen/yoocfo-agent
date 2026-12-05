"""MCP capability detection, tool alias mapping, and 54-FZ receipt builder."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.models.db import q_money

StoreMode = Literal["live_hackathon_full", "live_full", "test_fallback", "unknown"]

CANONICAL_ALIASES: dict[str, tuple[str, ...]] = {
    "create_payment": ("create_payment",),
    "get_payment": ("get_payment",),
    "get_payments": ("get_payments", "get_payments_list"),
    "create_invoice": ("create_invoice",),
    "get_invoice": ("get_invoice",),
    "create_refund": ("create_refund",),
    "get_refund": ("get_refund",),
    "get_refunds": ("get_refunds", "get_refunds_list"),
    "get_receipts": ("get_receipts",),
}


class McpCapabilities(BaseModel):
    """Detected capabilities of a tenant's YooKassa MCP server."""

    store_mode: StoreMode = "unknown"
    available_tools: list[str] = Field(default_factory=list)
    resolved_names: dict[str, str] = Field(default_factory=dict)
    has_invoices: bool = False
    has_mcp_refunds: bool = False
    has_receipts: bool = False
    latency_ms: int = 0


def resolve_tool_aliases(tool_names: list[str]) -> dict[str, str]:
    """Map canonical internal names to exact tool names returned by tools/list."""
    available = set(tool_names)
    resolved: dict[str, str] = {}
    for canonical, candidates in CANONICAL_ALIASES.items():
        for name in candidates:
            if name in available:
                resolved[canonical] = name
                break
    return resolved


def detect_capabilities(
    tool_names: list[str],
    *,
    latency_ms: int = 0,
    invoices_forbidden: bool = False,
) -> McpCapabilities:
    """Build capability summary from tools/list output."""
    resolved = resolve_tool_aliases(tool_names)
    has_invoices = ("create_invoice" in resolved) and not invoices_forbidden
    has_mcp_refunds = "create_refund" in resolved
    has_receipts = "get_receipts" in resolved

    if has_invoices and has_mcp_refunds and has_receipts:
        mode: StoreMode = "live_hackathon_full"
    elif has_invoices:
        mode = "live_full"
    elif "create_payment" in resolved:
        mode = "test_fallback"
    else:
        mode = "unknown"

    return McpCapabilities(
        store_mode=mode,
        available_tools=sorted(tool_names),
        resolved_names=resolved,
        has_invoices=has_invoices,
        has_mcp_refunds=has_mcp_refunds,
        has_receipts=has_receipts,
        latency_ms=latency_ms,
    )


def build_receipt_54fz(
    *,
    amount_value: Decimal | str,
    currency: str = "RUB",
    description: str,
    customer_email: str | None = None,
    customer_phone: str | None = None,
    tax_system_code: int = 2,
    vat_code: int = 1,
    quantity: int = 1,
) -> dict[str, Any]:
    """Construct a valid 54-FZ receipt object with exact Decimal amount matching."""
    customer: dict[str, str] = {}
    if customer_email and "@" in customer_email.strip():
        customer["email"] = customer_email.strip()
    elif customer_phone and customer_phone.strip():
        digits = "".join(ch for ch in customer_phone if ch.isdigit())
        if len(digits) == 11 and digits.startswith("8"):
            digits = "7" + digits[1:]
        if 10 <= len(digits) <= 15:
            customer["phone"] = digits
    if not customer:
        raise ValueError("54-FZ receipt requires valid customer email or phone (E.164).")

    if quantity < 1:
        raise ValueError("Receipt item quantity must be >= 1.")

    total = q_money(amount_value)
    if total <= Decimal("0.00"):
        raise ValueError("Receipt amount must be strictly positive.")

    unit_price = q_money(total / Decimal(quantity))
    if q_money(unit_price * Decimal(quantity)) != total:
        # Keep quantity=1 so unit_price * quantity strictly matches total to the kopek
        quantity = 1
        unit_price = total

    clean_desc = " ".join(description.split())[:128] or "Оплата услуг"
    return {
        "customer": customer,
        "internet": True,
        "tax_system_code": tax_system_code,
        "items": [
            {
                "description": clean_desc,
                "quantity": quantity,
                "amount": {"value": f"{unit_price:.2f}", "currency": currency},
                "vat_code": vat_code,
                "payment_mode": "full_payment",
                "payment_subject": "service",
                "measure": "piece",
            }
        ],
    }
