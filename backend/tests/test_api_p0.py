"""End-to-end FastAPI P0 tests: health, onboarding, obligations 422, analytics, and forecast."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.security.vault import generate_fernet_key


def test_p0_fastapi_onboarding_obligations_policy_and_forecast(tmp_path: Path) -> None:
    db_file = tmp_path / "test_p0.db"
    settings = Settings(
        database_url=f"sqlite:///{db_file.as_posix()}",
        app_encryption_key=generate_fernet_key(),
        operator_session_secret="test-hmac-secret",
        memory_backend="sqlite",
        data_dir=tmp_path / "data",
    )
    app = create_app(settings)
    client = TestClient(app)

    # 1. Health & OpenAPI Swagger
    h = client.get("/api/v1/health")
    assert h.status_code == 200
    assert h.json()["status"] == "ok"
    assert h.json()["memory_backend"] == "sqlite"
    assert client.get("/openapi.json").status_code == 200

    # 2. Issue HMAC operator session
    sess = client.post("/api/v1/session", json={"operator_name": "Финдиректор Анна"})
    assert sess.status_code == 200
    assert "." in sess.json()["session_token"]

    # 3. 60-second merchant onboarding with 54-FZ settings, obligations & CFO rule
    raw_token = "fixture_secret_mcp_token_xyz123"
    create_res = client.post(
        "/api/v1/tenants",
        json={
            "name": "Онлайн-школа Вектор",
            "industry_preset": "edtech",
            "timezone": "Europe/Moscow",
            "mcp_token": raw_token,
            "send_receipts": True,
            "tax_system_code": 2,
            "default_vat_code": 1,
            "fallback_receipt_email": "checks@vector.test",
            "opening_balance": "265000.00",
            "balance_as_of": "2026-12-05",
            "safety_buffer": "50000.00",
            "monthly_revenue_target": "1500000.00",
            "constitution_rules": [
                "Ученикам годовых пакетов не давать скидку — напоминание с 0%."
            ],
            "seed_obligations": [
                {
                    "title": "ФОТ и налоги",
                    "category_name": "ФОТ",
                    "amount_value": "420000.00",
                    "due_date": "2026-12-10",
                    "recurrence": "monthly",
                    "is_critical": True,
                }
            ],
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    tid = created["tenant"]["id"]
    assert created["categories_created"] == 4
    assert created["obligations_created"] == 1
    assert created["memory_seeded_count"] == 1
    # Verify raw token never leaks in API response
    assert raw_token not in create_res.text
    assert created["tenant"]["masked_mcp_token"] == "fixt***z123"

    # 4. Critical obligation cannot be shifted -> HTTP 422 POLICY_CRITICAL_OBLIGATION_LOCKED
    obs = client.get(f"/api/v1/tenants/{tid}/obligations").json()["items"]
    assert len(obs) == 1
    ob_id = obs[0]["id"]
    shift_res = client.patch(
        f"/api/v1/tenants/{tid}/obligations/{ob_id}",
        json={"due_date": "2026-12-13"},
    )
    assert shift_res.status_code == 422
    assert shift_res.json()["error"]["code"] == "POLICY_CRITICAL_OBLIGATION_LOCKED"

    # 5. Forecast detects cash gap on Dec 10
    fc_res = client.get(
        f"/api/v1/tenants/{tid}/forecast",
        params={"horizon_days": 14, "as_of": date(2026, 12, 5).isoformat()},
    )
    assert fc_res.status_code == 200
    fc = fc_res.json()
    assert fc["cash_gap_alert"]["has_gap"] is True
    assert fc["cash_gap_alert"]["first_gap_date"] == "2026-12-10"
    assert fc["cash_gap_alert"]["min_base_balance"] == "-155000.00"
    assert fc["cash_gap_alert"]["max_deficit_amount"] == "205000.00"

    # 6. Rules persisted in tenant memory
    rules_res = client.get(f"/api/v1/tenants/{tid}/rules")
    assert rules_res.status_code == 200
    assert len(rules_res.json()["items"]) == 1
