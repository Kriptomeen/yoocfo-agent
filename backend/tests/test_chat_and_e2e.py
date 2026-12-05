"""Tests for conversational AI treasurer chat with Tool Trace and immutable HITL draft."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.security.vault import generate_fernet_key


def test_chat_returns_tool_trace_and_immutable_hitl_draft(tmp_path: Path) -> None:
    db_file = tmp_path / "chat.db"
    settings = Settings(
        database_url=f"sqlite:///{db_file.as_posix()}",
        app_encryption_key=generate_fernet_key(),
        operator_session_secret="chat-hmac-secret",
        memory_backend="sqlite",
        gigachat_auth_key="",
        data_dir=tmp_path / "data",
    )
    app = create_app(settings, auto_bootstrap=False)
    client = TestClient(app)

    created = client.post(
        "/api/v1/tenants",
        json={
            "name": "Онлайн-школа Вектор",
            "mcp_token": "fixture_token_chat_123",
            "opening_balance": "120000.00",
            "safety_buffer": "50000.00",
            "fallback_receipt_email": "checks@vector.test",
            "constitution_rules": [
                "Ученикам годовых VIP-пакетов не давать скидку — 0%."
            ],
        },
    ).json()
    tid = created["tenant"]["id"]

    res = client.post(
        f"/api/v1/tenants/{tid}/chat",
        json={"message": "Закрой разрыв и выставь счёт на 45000 с учётом правил CFO"},
    )
    assert res.status_code == 200
    body = res.json()
    assert len(body["tool_trace"]) >= 3
    assert body["hitl_draft"] is not None
    assert body["hitl_draft"]["policy_ok"] is True
    assert body["hitl_draft"]["amount"] == "45000.00"
    assert body["hitl_draft"]["discount_pct"] == "0.00"
    assert len(body["memory_context_used"]) == 1
