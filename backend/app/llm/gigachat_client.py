"""Async GigaChat OAuth2 + structured JSON chat completions client."""

from __future__ import annotations

import logging
import time
from typing import Any, TypeVar
from uuid import uuid4

import httpx
from pydantic import BaseModel, ValidationError

from app.llm.prompts import strip_json_fences

logger = logging.getLogger(__name__)

TModel = TypeVar("TModel", bound=BaseModel)


class GigaChatError(RuntimeError):
    """Raised when GigaChat OAuth or completions request fails."""


class GigaChatClient:
    """Async client for Sber GigaChat with 29-min OAuth token caching and Pydantic parsing."""

    def __init__(
        self,
        *,
        auth_key: str,
        base_url: str = "https://api.giga.chat/",
        auth_url: str = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
        model: str = "GigaChat-3-Ultra",
        scope: str = "GIGACHAT_API_PERS",
        ssl_verify: bool = True,
        ca_bundle: str = "",
        timeout_seconds: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._auth_key = auth_key.strip()
        self._base_url = base_url.rstrip("/")
        self._auth_url = auth_url
        self._model = model
        self._scope = scope
        self._verify: bool | str = ca_bundle.strip() if ca_bundle.strip() else ssl_verify
        self._timeout = timeout_seconds
        self._transport = transport
        self._access_token: str | None = None
        self._token_expires_at: float = 0.0

    @property
    def is_configured(self) -> bool:
        return bool(self._auth_key)

    @property
    def model(self) -> str:
        return self._model

    async def _get_access_token(self) -> str:
        now = time.time()
        if self._access_token and now < self._token_expires_at:
            return self._access_token

        if not self._auth_key:
            raise GigaChatError("GIGACHAT_AUTH_KEY is not configured.")

        headers = {
            "Authorization": f"Basic {self._auth_key}",
            "RqUID": str(uuid4()),
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        }
        async with httpx.AsyncClient(
            verify=self._verify, timeout=self._timeout, transport=self._transport
        ) as client:
            resp = await client.post(
                self._auth_url,
                headers=headers,
                data={"scope": self._scope},
            )
        if resp.status_code >= 400:
            raise GigaChatError(f"GigaChat OAuth HTTP {resp.status_code}")

        body = resp.json()
        token = body.get("access_token")
        if not isinstance(token, str) or not token:
            raise GigaChatError("GigaChat OAuth response missing access_token.")

        self._access_token = token
        # Cache for 29 minutes (tokens expire after 30 minutes)
        self._token_expires_at = now + 29 * 60
        return token

    async def complete_text(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float = 0.1,
        max_tokens: int = 1200,
    ) -> str:
        """Execute a GigaChat chat/completions request and return assistant content."""
        token = await self._get_access_token()
        url = f"{self._base_url}/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        payload: dict[str, Any] = {
            "model": self._model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        async with httpx.AsyncClient(
            verify=self._verify, timeout=self._timeout, transport=self._transport
        ) as client:
            resp = await client.post(url, headers=headers, json=payload)

        if resp.status_code == 401:
            # Force one token refresh on expiry race
            self._access_token = None
            token = await self._get_access_token()
            headers["Authorization"] = f"Bearer {token}"
            async with httpx.AsyncClient(
                verify=self._verify, timeout=self._timeout, transport=self._transport
            ) as client:
                resp = await client.post(url, headers=headers, json=payload)

        if resp.status_code >= 400:
            raise GigaChatError(f"GigaChat completions HTTP {resp.status_code}")

        data = resp.json()
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            raise GigaChatError("GigaChat returned empty choices.")
        content = choices[0].get("message", {}).get("content", "")
        return str(content)

    async def complete_json(
        self,
        messages: list[dict[str, str]],
        schema_cls: type[TModel],
        *,
        temperature: float = 0.1,
    ) -> TModel:
        """Call GigaChat and strictly validate JSON output against Pydantic v2 schema."""
        last_err: Exception | None = None
        for attempt in range(2):
            raw = await self.complete_text(messages, temperature=temperature)
            cleaned = strip_json_fences(raw)
            try:
                return schema_cls.model_validate_json(cleaned)
            except ValidationError as exc:
                last_err = exc
                logger.warning("GigaChat JSON validation attempt %d failed: %s", attempt + 1, exc)
        raise GigaChatError(f"GigaChat structured output failed validation: {last_err}")

    async def probe(self) -> dict[str, Any]:
        """Verify OAuth credentials and measure latency."""
        started = time.perf_counter()
        await self._get_access_token()
        elapsed = int((time.perf_counter() - started) * 1000)
        return {"ok": True, "model": self._model, "latency_ms": elapsed}
