"""Async Streamable HTTP JSON-RPC 2.0 client for YooKassa MCP server (all 9 tools)."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from decimal import Decimal
from typing import Any

import httpx

from app.mcp_client.capabilities import McpCapabilities, detect_capabilities
from app.models.db import q_money
from app.security.pii import mask_pii_152fz
from app.security.vault import DEFAULT_ALLOWED_MCP_HOSTS, validate_allowed_https_url

AuditCallback = Callable[[str, dict[str, Any], dict[str, Any] | None, bool, int], None]


class YooKassaMcpError(RuntimeError):
    """Raised when YooKassa MCP returns an HTTP, JSON-RPC, or tool-level error."""

    def __init__(
        self,
        message: str,
        *,
        tool_name: str = "",
        is_forbidden: bool = False,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.tool_name = tool_name
        self.is_forbidden = is_forbidden
        self.details = details or {}


_SECRET_KEY_MARKERS = (
    "authorization",
    "token",
    "secret",
    "password",
    "auth_key",
    "api_key",
    "bearer",
)
_PII_KEY_MARKERS = ("email", "phone")


def _sanitize_value(value: Any, *, key_hint: str = "") -> Any:
    """Recursively strip secrets and mask 152-FZ customer PII (email/phone) before audit logging."""
    kl = key_hint.lower()
    if any(marker in kl for marker in _SECRET_KEY_MARKERS):
        return "***REDACTED***"
    if isinstance(value, dict):
        return {k: _sanitize_value(v, key_hint=str(k)) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_value(item, key_hint=key_hint) for item in value]
    if isinstance(value, tuple):
        return [_sanitize_value(item, key_hint=key_hint) for item in value]
    if isinstance(value, str):
        if any(marker in kl for marker in _PII_KEY_MARKERS):
            return mask_pii_152fz(value) or "***PII***"
        return mask_pii_152fz(value) if ("@" in value and "." in value) else value
    return value


def _sanitize_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Strip any accidental token/secret keys and 152-FZ PII before audit logging."""
    sanitized = _sanitize_value(payload)
    return sanitized if isinstance(sanitized, dict) else {}


def _parse_mcp_body(response: httpx.Response, *, req_id: int | None = None) -> dict[str, Any]:
    """Parse either application/json or text/event-stream (SSE) Streamable HTTP responses."""
    text = response.text.strip()
    ctype = response.headers.get("content-type", "").lower()
    if "text/event-stream" in ctype or text.startswith("event:") or text.startswith("data:"):
        blocks = [b for b in text.replace("\r\n", "\n").split("\n\n") if b.strip()]
        parsed_events: list[dict[str, Any]] = []
        for block in blocks:
            data_parts = [
                line[5:].strip()
                for line in block.splitlines()
                if line.startswith("data:") and line[5:].strip()
            ]
            if not data_parts:
                continue
            raw_event = "\n".join(data_parts)
            try:
                obj = json.loads(raw_event)
            except json.JSONDecodeError as exc:
                raise YooKassaMcpError(
                    f"Malformed SSE JSON from YooKassa MCP: {exc}"
                ) from exc
            if isinstance(obj, dict):
                parsed_events.append(obj)
        if not parsed_events:
            raise YooKassaMcpError("Empty SSE response from YooKassa MCP.")
        if req_id is not None:
            for ev in reversed(parsed_events):
                if ev.get("id") == req_id:
                    return dict(ev)
        for ev in reversed(parsed_events):
            if "result" in ev or "error" in ev:
                return dict(ev)
        return dict(parsed_events[-1])
    try:
        parsed_json = response.json()
    except ValueError as exc:
        raise YooKassaMcpError(
            f"Non-JSON response from YooKassa MCP (HTTP {response.status_code})."
        ) from exc
    if not isinstance(parsed_json, dict):
        raise YooKassaMcpError("Unexpected non-object JSON payload from YooKassa MCP.")
    return parsed_json


def _extract_tool_data(result: dict[str, Any]) -> dict[str, Any]:
    """Extract structuredContent or first JSON text block from a tools/call result."""
    structured = result.get("structuredContent")
    if isinstance(structured, dict):
        return structured
    content = result.get("content")
    if isinstance(content, list):
        fallback_texts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                raw_text = str(item.get("text", "")).strip()
                if raw_text.startswith("{"):
                    try:
                        parsed = json.loads(raw_text)
                        if isinstance(parsed, dict):
                            return parsed
                    except json.JSONDecodeError:
                        pass
                if raw_text:
                    fallback_texts.append(raw_text)
        if fallback_texts:
            return {"text": "\n".join(fallback_texts)}
    return result


class YooKassaMcpClient:
    """Streamable HTTP client supporting both hackathon (/hackathon) and standard YooKassa MCP."""

    def __init__(
        self,
        *,
        mcp_url: str,
        mcp_token: str,
        gateway_id: str | None = None,
        timeout_seconds: float = 20.0,
        audit_callback: AuditCallback | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        allowed_hosts: set[str] | frozenset[str] | None = None,
    ) -> None:
        self._mcp_url = validate_allowed_https_url(
            mcp_url,
            allowed_hosts=allowed_hosts or DEFAULT_ALLOWED_MCP_HOSTS,
            label="YooKassa MCP URL",
        )
        self._mcp_token = mcp_token
        self._gateway_id = gateway_id
        self._timeout = timeout_seconds
        self._audit_callback = audit_callback
        self._transport = transport
        self._session_id: str | None = None
        self._initialized = False
        self._req_id = 0
        self._resolved_tools: dict[str, str] = {}

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self._mcp_token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self._gateway_id:
            headers["Mcp-Param-Gateway-Id"] = self._gateway_id
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        return headers

    def _emit_audit(
        self,
        method_name: str,
        request_args: dict[str, Any],
        response_summary: dict[str, Any] | None,
        is_error: bool,
        duration_ms: int,
    ) -> None:
        if self._audit_callback is not None:
            safe_resp = (
                _sanitize_payload(response_summary) if response_summary is not None else None
            )
            self._audit_callback(
                method_name,
                _sanitize_payload(request_args),
                safe_resp,
                is_error,
                duration_ms,
            )

    async def _rpc(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        *,
        audit_name: str | None = None,
        audit_args: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._req_id += 1
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": self._req_id,
            "method": method,
        }
        if params is not None:
            payload["params"] = params

        started = time.perf_counter()
        try:
            async with httpx.AsyncClient(
                timeout=self._timeout,
                transport=self._transport,
                follow_redirects=False,
            ) as client:
                resp = await client.post(self._mcp_url, json=payload, headers=self._headers())
        except httpx.HTTPError as exc:
            elapsed = int((time.perf_counter() - started) * 1000)
            self._emit_audit(
                audit_name or method, audit_args or {}, {"error": str(exc)}, True, elapsed
            )
            raise YooKassaMcpError(
                f"Network error calling YooKassa MCP ({method}): {exc}",
                tool_name=audit_name or method,
            ) from exc

        elapsed = int((time.perf_counter() - started) * 1000)
        sid = resp.headers.get("Mcp-Session-Id")
        if sid:
            self._session_id = sid

        if resp.status_code >= 400:
            is_forb = resp.status_code == 403
            self._emit_audit(
                audit_name or method,
                audit_args or {},
                {"http_status": resp.status_code},
                True,
                elapsed,
            )
            raise YooKassaMcpError(
                f"YooKassa MCP HTTP {resp.status_code} on {method}",
                tool_name=audit_name or method,
                is_forbidden=is_forb,
                details={"http_status": resp.status_code},
            )

        try:
            body = _parse_mcp_body(resp, req_id=self._req_id)
        except YooKassaMcpError as exc:
            self._emit_audit(
                audit_name or method, audit_args or {}, {"parse_error": str(exc)}, True, elapsed
            )
            raise

        if "error" in body and body["error"] is not None:
            err = body["error"]
            msg = str(err.get("message", err)) if isinstance(err, dict) else str(err)
            self._emit_audit(
                audit_name or method, audit_args or {}, {"rpc_error": msg}, True, elapsed
            )
            raise YooKassaMcpError(
                f"JSON-RPC error on {method}: {msg}",
                tool_name=audit_name or method,
                is_forbidden="forbidden" in msg.lower(),
                details={"rpc_error": err},
            )

        result = body.get("result")
        if not isinstance(result, dict):
            self._emit_audit(
                audit_name or method,
                audit_args or {},
                {"error": "Missing result object"},
                True,
                elapsed,
            )
            raise YooKassaMcpError(f"Missing result object from YooKassa MCP on {method}")

        if method == "tools/call" and result.get("isError") is True:
            data = _extract_tool_data(result)
            err_text = str(data.get("text") or data.get("description") or data)
            is_forb = "forbidden" in err_text.lower() or "denied" in err_text.lower()
            self._emit_audit(
                audit_name or method,
                audit_args or {},
                {"isError": True, "message": err_text[:200]},
                True,
                elapsed,
            )
            raise YooKassaMcpError(
                f"Tool '{audit_name}' returned error: {err_text}",
                tool_name=audit_name or "",
                is_forbidden=is_forb,
                details=data,
            )

        return result

    async def initialize(self) -> dict[str, Any]:
        """Perform MCP initialize handshake."""
        res = await self._rpc(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "yoocfo-agent", "version": "0.1.0"},
            },
        )
        self._initialized = True
        return res

    async def list_tools(self) -> list[dict[str, Any]]:
        """List all tools exposed by the connected YooKassa MCP endpoint."""
        started = time.perf_counter()
        result = await self._rpc("tools/list", {})
        elapsed = int((time.perf_counter() - started) * 1000)
        raw_tools = result.get("tools", [])
        tools = [t for t in raw_tools if isinstance(t, dict) and "name" in t]
        caps = detect_capabilities([str(t["name"]) for t in tools], latency_ms=elapsed)
        self._resolved_tools = caps.resolved_names
        self._emit_audit(
            "tools/list", {}, {"tools_count": len(tools), "mode": caps.store_mode}, False, elapsed
        )
        return tools

    async def probe_capabilities(self) -> McpCapabilities:
        """Initialize session, list tools, and detect exact store mode & latency."""
        started = time.perf_counter()
        await self.initialize()
        tools = await self.list_tools()
        elapsed = int((time.perf_counter() - started) * 1000)
        names = [str(t["name"]) for t in tools]
        caps = detect_capabilities(names, latency_ms=elapsed)
        self._resolved_tools = caps.resolved_names
        return caps

    async def _resolve_name(self, canonical: str) -> str:
        if not self._initialized and self._transport is None:
            await self.initialize()
        if not self._resolved_tools:
            await self.list_tools()
        return self._resolved_tools.get(canonical, canonical)

    async def call_tool(self, canonical_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """Invoke a YooKassa MCP tool using its dynamically resolved server name."""
        tool_name = await self._resolve_name(canonical_name)
        started = time.perf_counter()
        result = await self._rpc(
            "tools/call",
            {"name": tool_name, "arguments": arguments},
            audit_name=tool_name,
            audit_args=arguments,
        )
        elapsed = int((time.perf_counter() - started) * 1000)
        data = _extract_tool_data(result)
        summary: dict[str, Any] = {}
        if "items" in data and isinstance(data["items"], list):
            summary["count"] = len(data["items"])
            summary["has_next"] = bool(data.get("next_cursor"))
        else:
            for key in ("id", "status", "url", "confirmation_url"):
                if key in data:
                    summary[key] = data[key]
        self._emit_audit(tool_name, arguments, summary, False, elapsed)
        return data

    # --- 9 typed tool wrappers ---

    async def get_payments(
        self,
        *,
        created_at_gte: str | None = None,
        created_at_lte: str | None = None,
        payment_method: str | None = None,
        status: str | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """List payments with cursor pagination (aliases get_payments / get_payments_list)."""
        args: dict[str, Any] = {"limit": max(1, min(limit, 100))}
        if created_at_gte:
            args["created_at_gte"] = created_at_gte
        if created_at_lte:
            args["created_at_lte"] = created_at_lte
        if payment_method:
            args["payment_method"] = payment_method
        if status:
            args["status"] = status
        if cursor:
            args["cursor"] = cursor
        return await self.call_tool("get_payments", args)

    async def get_payment(self, payment_id: str) -> dict[str, Any]:
        """Fetch a single payment by UUID (bypasses list indexing lag)."""
        return await self.call_tool("get_payment", {"id": payment_id})

    async def create_payment(
        self,
        *,
        amount: Decimal | str,
        currency: str = "RUB",
        description: str | None = None,
        receipt: dict[str, Any] | None = None,
        save_payment_method: str | None = None,
        payment_method_id: str | None = None,
    ) -> dict[str, Any]:
        """Create a payment link or recurring charge (with optional 54-FZ receipt)."""
        args: dict[str, Any] = {
            "amount": {"value": f"{q_money(amount):.2f}", "currency": currency},
        }
        if description:
            args["description"] = description[:128]
        if receipt is not None:
            args["receipt"] = receipt
        if save_payment_method:
            args["save_payment_method"] = save_payment_method
        if payment_method_id:
            args["payment_method_id"] = payment_method_id
        return await self.call_tool("create_payment", args)

    async def create_invoice(
        self,
        *,
        amount: Decimal | str,
        cart: list[dict[str, Any]],
        expires_at: str,
        currency: str = "RUB",
        description: str | None = None,
        receipt: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Create an invoice with cart items, expiry, and optional 54-FZ receipt."""
        args: dict[str, Any] = {
            "amount": {"value": f"{q_money(amount):.2f}", "currency": currency},
            "cart": cart,
            "expires_at": expires_at,
        }
        if description:
            args["description"] = description[:128]
        if receipt is not None:
            args["receipt"] = receipt
        return await self.call_tool("create_invoice", args)

    async def get_invoice(self, invoice_id: str) -> dict[str, Any]:
        """Poll a tracked invoice by ID."""
        return await self.call_tool("get_invoice", {"id": invoice_id})

    async def create_refund(
        self,
        *,
        payment_id: str,
        amount: Decimal | str,
        currency: str = "RUB",
        description: str | None = None,
        receipt: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Execute a native MCP refund (full or partial) with optional 54-FZ receipt."""
        args: dict[str, Any] = {
            "payment_id": payment_id,
            "amount": {"value": f"{q_money(amount):.2f}", "currency": currency},
        }
        if description:
            args["description"] = description[:250]
        if receipt is not None:
            args["receipt"] = receipt
        return await self.call_tool("create_refund", args)

    async def get_refunds(
        self,
        *,
        created_at_gte: str | None = None,
        created_at_lte: str | None = None,
        payment_id: str | None = None,
        status: str | None = None,
        limit: int = 100,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """List refunds with cursor pagination (aliases get_refunds / get_refunds_list)."""
        args: dict[str, Any] = {"limit": max(1, min(limit, 100))}
        if created_at_gte:
            args["created_at_gte"] = created_at_gte
        if created_at_lte:
            args["created_at_lte"] = created_at_lte
        if payment_id:
            args["payment_id"] = payment_id
        if status:
            args["status"] = status
        if cursor:
            args["cursor"] = cursor
        return await self.call_tool("get_refunds", args)

    async def get_refund(self, refund_id: str) -> dict[str, Any]:
        """Fetch a single refund by UUID."""
        return await self.call_tool("get_refund", {"id": refund_id})

    async def get_receipts(
        self,
        *,
        payment_id: str | None = None,
        refund_id: str | None = None,
        status: str | None = None,
        created_at_gte: str | None = None,
        limit: int = 50,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """Fetch 54-FZ fiscal receipts (payment_id and refund_id are mutually exclusive)."""
        if payment_id and refund_id:
            raise ValueError("get_receipts accepts either payment_id OR refund_id, not both.")
        args: dict[str, Any] = {"limit": max(1, min(limit, 100))}
        if payment_id:
            args["payment_id"] = payment_id
        if refund_id:
            args["refund_id"] = refund_id
        if status:
            args["status"] = status
        if created_at_gte:
            args["created_at_gte"] = created_at_gte
        if cursor:
            args["cursor"] = cursor
        return await self.call_tool("get_receipts", args)
