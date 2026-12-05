"""HTTP Basic REST fallback client for YooKassa Refunds API (non-hackathon stores)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import httpx

from app.models.db import q_money


class YooKassaRestError(RuntimeError):
    """Raised when YooKassa REST API returns an error status."""


class YooKassaRestRefundClient:
    """Fallback client for POST /v3/refunds with mandatory Idempotence-Key."""

    def __init__(
        self,
        *,
        shop_id: str,
        secret_key: str,
        base_url: str = "https://api.yookassa.ru/v3",
        timeout_seconds: float = 20.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._shop_id = shop_id.strip()
        self._secret_key = secret_key.strip()
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout_seconds
        self._transport = transport

    async def create_refund(
        self,
        *,
        payment_id: str,
        amount: Decimal,
        currency: str,
        description: str,
        idempotence_key: str,
        receipt: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Execute POST /v3/refunds with HTTP Basic auth and Idempotence-Key."""
        if not self._shop_id or not self._secret_key:
            raise YooKassaRestError(
                "REST fallback requires api_shop_id and api_secret_key on the tenant."
            )
        payload: dict[str, Any] = {
            "payment_id": payment_id,
            "amount": {"value": f"{q_money(amount):.2f}", "currency": currency},
            "description": description[:250],
        }
        if receipt is not None:
            payload["receipt"] = receipt

        headers = {
            "Idempotence-Key": idempotence_key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        try:
            async with httpx.AsyncClient(
                auth=(self._shop_id, self._secret_key),
                timeout=self._timeout,
                transport=self._transport,
                follow_redirects=False,
            ) as client:
                resp = await client.post(
                    f"{self._base_url}/refunds",
                    headers=headers,
                    json=payload,
                )
        except httpx.HTTPError as exc:
            raise YooKassaRestError(
                f"Network error calling YooKassa REST /v3/refunds: {exc}"
            ) from exc

        if resp.status_code >= 400:
            err_detail = ""
            try:
                err_json = resp.json()
                if isinstance(err_json, dict):
                    err_detail = str(err_json.get("description") or err_json.get("code") or "")
            except ValueError:
                err_detail = resp.text[:160]
            suffix = f": {err_detail}" if err_detail else ""
            raise YooKassaRestError(f"YooKassa REST /v3/refunds HTTP {resp.status_code}{suffix}")
        try:
            data = resp.json()
        except ValueError as exc:
            raise YooKassaRestError("Invalid JSON response from /v3/refunds.") from exc
        if not isinstance(data, dict):
            raise YooKassaRestError("Unexpected non-object response from /v3/refunds.")
        return data
