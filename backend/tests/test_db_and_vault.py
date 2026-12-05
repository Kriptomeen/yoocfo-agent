"""Unit tests for Fernet SecretVault, HMAC operator sessions, and SQLAlchemy models."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models.db import (
    ActionItem,
    ActionPlan,
    DdsCategory,
    PaymentCache,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
)
from app.models.schemas import TenantCreate, TenantOut
from app.security.vault import (
    SecretVault,
    SessionAuthError,
    VaultError,
    generate_fernet_key,
    mask_secret,
    sign_operator_session,
    verify_operator_session,
)


def test_fernet_vault_encrypt_decrypt_and_wrong_key() -> None:
    key1 = generate_fernet_key()
    key2 = generate_fernet_key()
    vault1 = SecretVault(key1)
    vault2 = SecretVault(key2)

    secret = "demo_mcp_token_fixture_value_999"
    enc = vault1.encrypt(secret)
    assert enc != secret
    assert secret not in enc
    assert vault1.decrypt(enc) == secret

    with pytest.raises(VaultError):
        vault2.decrypt(enc)

    assert mask_secret(secret) == "demo***_999"


def test_hmac_operator_session_sign_verify_and_idor_guard() -> None:
    secret = "super-test-hmac-secret"
    tok = sign_operator_session(operator_name="CFO Anna", secret=secret, tenant_id="tenant-a")
    assert verify_operator_session(tok, secret=secret, expected_tenant_id="tenant-a") == "CFO Anna"

    with pytest.raises(SessionAuthError):
        verify_operator_session(tok, secret=secret, expected_tenant_id="tenant-b")

    with pytest.raises(SessionAuthError):
        verify_operator_session(tok + "tampered", secret=secret, expected_tenant_id="tenant-a")


def test_sqlite_migrations_exact_decimal_and_tenant_isolation() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    session_factory = make_session_factory(engine)
    vault = SecretVault(generate_fernet_key())

    with session_factory() as db:
        t1 = Tenant(
            name="Онлайн-школа Вектор",
            encrypted_mcp_token=vault.encrypt("token-1"),
            opening_balance=Decimal("265000.15"),
            balance_as_of=date(2026, 12, 5),
            safety_buffer=Decimal("50000.00"),
            workspace_path="data/tenants/t1",
            fallback_receipt_email="receipts@vector.test",
        )
        t2 = Tenant(
            name="Студия Прогресс",
            encrypted_mcp_token=vault.encrypt("token-2"),
            opening_balance=Decimal("100000.00"),
            balance_as_of=date(2026, 12, 5),
            workspace_path="data/tenants/t2",
        )
        db.add_all([t1, t2])
        db.flush()

        cat = DdsCategory(tenant_id=t1.id, code="courses", name="Онлайн-курсы")
        db.add(cat)
        db.flush()

        p1 = PaymentCache(
            tenant_id=t1.id,
            id="2d8b1b1e-000f-5000-8000-000000000001",
            status="canceled",
            amount_value=Decimal("19999.99"),
            amount_currency="RUB",
            description="Оплата курса Python",
            payment_method="bank_card",
            payment_method_id="pm_123",
            cancellation_reason="3d_secure_failed",
            created_at=datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
            dds_category_id=cat.id,
        )
        plan = ActionPlan(
            tenant_id=t1.id,
            llm_summary="Закрытие разрыва 10 декабря",
            detected_deficit_amount=Decimal("115000.00"),
            target_recovery_amount=Decimal("126500.00"),
            expected_recovery_amount=Decimal("126500.00"),
        )
        db.add_all([p1, plan])
        db.flush()

        item = ActionItem(
            plan_id=plan.id,
            tenant_id=t1.id,
            action_kind="create_refund",
            candidate_source="refund_request",
            counterparty_slug="student_ivanov",
            original_amount=Decimal("19999.99"),
            discount_pct=Decimal("0.00"),
            final_amount=Decimal("19999.99"),
            description="Возврат по заявлению",
            message_draft="Оформляем возврат",
            dedup_key=f"{t1.id}:student_ivanov:p1",
            execution_status="queued",
        )
        db.add(item)
        db.commit()

        loaded_t1 = db.get(Tenant, t1.id)
        assert loaded_t1 is not None
        assert isinstance(loaded_t1.opening_balance, Decimal)
        assert loaded_t1.opening_balance == Decimal("265000.15")

        out = TenantOut.model_validate(loaded_t1)
        dumped = out.model_dump()
        assert dumped["opening_balance"] == "265000.15"
        assert "encrypted_mcp_token" not in dumped

        # Verify tenant isolation
        t2_payments = db.scalars(
            select(PaymentCache).where(PaymentCache.tenant_id == t2.id)
        ).all()
        assert t2_payments == []

        # Verify cascade delete removes child rows
        db.delete(loaded_t1)
        db.commit()
        assert db.scalars(select(PaymentCache)).all() == []
        assert db.scalars(select(ActionItem)).all() == []


def test_tenant_create_discount_bounds() -> None:
    ok = TenantCreate(name="Shop A", mcp_token="12345678", max_discount_pct=Decimal("5.00"))
    assert ok.max_discount_pct == Decimal("5.00")

    with pytest.raises(ValueError):
        TenantCreate(name="Shop B", mcp_token="12345678", max_discount_pct=Decimal("75.00"))
