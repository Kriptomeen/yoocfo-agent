"""Fernet encryption vault, SSRF URL allowlist validator, and HMAC operator sessions."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import time
from typing import Any
from urllib.parse import urlparse

from cryptography.fernet import Fernet, InvalidToken

DEFAULT_ALLOWED_MCP_HOSTS: frozenset[str] = frozenset({"mcp.yookassa.ru"})
DEFAULT_ALLOWED_GIGACHAT_HOSTS: frozenset[str] = frozenset(
    {"api.giga.chat", "gigachat.devices.sberbank.ru", "ngw.devices.sberbank.ru"}
)


class VaultError(RuntimeError):
    """Raised when encryption/decryption or key validation fails."""


class SessionAuthError(ValueError):
    """Raised when an operator HMAC session token is invalid, expired, or mismatched."""


def validate_allowed_https_url(
    raw_url: str,
    *,
    allowed_hosts: set[str] | frozenset[str],
    label: str = "URL",
) -> str:
    """Enforce HTTPS and strict host allowlist to block SSRF and plaintext secret leakage."""
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"{label} должен использовать протокол HTTPS.")
    if parsed.username or parsed.password:
        raise ValueError(f"{label} не должен содержать учётные данные в URL.")
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError(f"{label} не содержит корректный хост.")
    try:
        ipaddress.ip_address(host)
        raise ValueError(f"{label} не может указывать на прямой IP-адрес (защита от SSRF).")
    except ValueError as exc:
        if "SSRF" in str(exc):
            raise
    if host not in allowed_hosts:
        allowed_str = ", ".join(sorted(allowed_hosts))
        raise ValueError(
            f"Хост '{host}' не разрешён для {label}. Разрешённые хосты: {allowed_str}."
        )
    return url


def generate_fernet_key() -> str:
    """Generate a URL-safe base64-encoded 32-byte Fernet key."""
    return Fernet.generate_key().decode("ascii")


def mask_secret(secret: str | None, *, visible_prefix: int = 4, visible_suffix: int = 4) -> str:
    """Return a masked representation of a secret suitable for logs and UI."""
    if not secret:
        return ""
    if len(secret) <= visible_prefix + visible_suffix:
        return "*" * max(4, len(secret))
    return f"{secret[:visible_prefix]}***{secret[-visible_suffix:]}"


class SecretVault:
    """Symmetric Fernet vault for encrypting per-tenant API and MCP credentials at rest."""

    def __init__(self, key: str) -> None:
        if not key:
            raise VaultError("APP_ENCRYPTION_KEY must be configured before using SecretVault.")
        try:
            self._fernet = Fernet(key.encode("ascii"))
        except Exception as exc:
            raise VaultError("Invalid Fernet key format for APP_ENCRYPTION_KEY.") from exc

    def encrypt(self, plaintext: str) -> str:
        """Encrypt plaintext string into a UTF-8 Fernet token."""
        if not plaintext:
            return ""
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, ciphertext: str) -> str:
        """Decrypt a Fernet token back into plaintext UTF-8 string."""
        if not ciphertext:
            return ""
        try:
            return self._fernet.decrypt(ciphertext.encode("ascii")).decode("utf-8")
        except (InvalidToken, UnicodeEncodeError, ValueError) as exc:
            raise VaultError("Failed to decrypt secret: invalid token or mismatched key.") from exc


def sign_operator_session(
    *,
    operator_name: str,
    secret: str,
    tenant_id: str | None = None,
    ttl_seconds: int = 86_400,
) -> str:
    """Create an HMAC-SHA256 signed operator session token for server-side HITL attribution."""
    if not secret or not secret.strip():
        raise SessionAuthError("Operator session secret is not configured.")
    if not operator_name.strip():
        raise SessionAuthError("Operator name must not be empty.")
    payload: dict[str, Any] = {
        "op": operator_name.strip()[:120],
        "tid": tenant_id,
        "exp": int(time.time()) + ttl_seconds,
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_operator_session(
    token: str | None,
    *,
    secret: str,
    expected_tenant_id: str | None = None,
) -> str:
    """Verify an HMAC-signed operator session and return the trusted operator name.

    Prevents spoofing `approved_by` and strictly enforces tenant_id binding (fail-closed).
    """
    if not secret or not secret.strip():
        raise SessionAuthError("Operator session secret is not configured.")
    if not token or "." not in token:
        raise SessionAuthError("Missing or malformed X-Operator-Session header.")
    b64, sig = token.rsplit(".", 1)
    try:
        expected_sig = hmac.new(
            secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256
        ).hexdigest()
    except UnicodeEncodeError as exc:
        raise SessionAuthError("Malformed non-ASCII operator session header.") from exc

    if not hmac.compare_digest(sig, expected_sig):
        raise SessionAuthError("Invalid operator session signature.")

    padding = "=" * (-len(b64) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode((b64 + padding).encode("ascii")))
    except Exception as exc:
        raise SessionAuthError("Corrupted operator session payload.") from exc

    if not isinstance(payload, dict) or not payload.get("op"):
        raise SessionAuthError("Operator session missing operator identity.")

    try:
        exp = int(payload.get("exp", 0))
    except (TypeError, ValueError) as exc:
        raise SessionAuthError("Invalid operator session expiration.") from exc
    if exp < int(time.time()):
        raise SessionAuthError("Operator session has expired.")

    token_tid = payload.get("tid")
    if expected_tenant_id and token_tid != expected_tenant_id:
        raise SessionAuthError("Operator session is not authorized for this tenant.")

    return str(payload["op"])
