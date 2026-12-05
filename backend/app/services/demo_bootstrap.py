"""Non-destructive startup bootstrap for initial YooKassa tenant workspaces from .env."""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.api.deps import AppContainer
from app.api.tenants import INDUSTRY_PRESETS
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION
from app.models.db import Counterparty, DdsCategory, PlannedObligation, Tenant

logger = logging.getLogger(__name__)


async def bootstrap_default_tenants_if_empty(container: AppContainer) -> int:
    """Create initial tenant(s) strictly from environment variables when DB has zero tenants."""
    cfg = container.settings
    if not cfg.enable_demo_bootstrap or not cfg.yookassa_mcp_token:
        return 0

    with container.session_factory() as db:
        existing_count = db.scalar(select(func.count()).select_from(Tenant)) or 0
        if existing_count > 0:
            return 0

        today = datetime.now(ZoneInfo("Europe/Moscow")).date()
        created_tenants: list[tuple[Tenant, list[str]]] = []

        # Tenant 1: Primary Hackathon Store (#1550007)
        t1_id = str(uuid4())
        t1 = Tenant(
            id=t1_id,
            name=f"Онлайн-школа «Вектор» (#{cfg.yookassa_shop_id or 'hackathon'})",
            industry_preset="edtech",
            timezone="Europe/Moscow",
            currency="RUB",
            mcp_url=cfg.yookassa_mcp_url,
            encrypted_mcp_token=container.vault.encrypt(cfg.yookassa_mcp_token),
            gateway_id=cfg.yookassa_gateway_id or None,
            send_receipts=cfg.yookassa_send_receipts,
            tax_system_code=cfg.yookassa_tax_system_code,
            default_vat_code=cfg.yookassa_default_vat_code,
            fallback_receipt_email=cfg.yookassa_fallback_receipt_email,
            encrypted_api_shop_id=container.vault.encrypt(cfg.yookassa_shop_id)
            if cfg.yookassa_shop_id
            else None,
            encrypted_api_secret_key=container.vault.encrypt(cfg.yookassa_secret_key)
            if cfg.yookassa_secret_key
            else None,
            opening_balance=Decimal("265000.00"),
            balance_as_of=today,
            safety_buffer=Decimal("50000.00"),
            monthly_revenue_target=Decimal("1500000.00"),
            max_discount_pct=Decimal("5.00"),
            max_single_action_amount=Decimal("500000.00"),
            require_human_approval=True,
            workspace_path=str(cfg.data_dir / "tenants" / t1_id),
        )
        db.add(t1)
        db.flush()

        for code, name, kw, is_def in INDUSTRY_PRESETS["edtech"]:
            db.add(
                DdsCategory(
                    tenant_id=t1.id,
                    code=code,
                    name=name,
                    keywords_hint=kw or None,
                    is_default=is_def,
                )
            )
        db.add_all(
            [
                PlannedObligation(
                    tenant_id=t1.id,
                    title="ФОТ преподавателей и налоги УСН",
                    category_name="ФОТ",
                    amount_value=Decimal("420000.00"),
                    due_date=date(today.year, today.month, min(28, today.day + 5))
                    if today.day <= 22
                    else today + timedelta(days=5),
                    recurrence="monthly",
                    is_critical=True,
                ),
                PlannedObligation(
                    tenant_id=t1.id,
                    title="Облачные серверы и LMS-платформа",
                    category_name="Сервисы",
                    amount_value=Decimal("38000.00"),
                    due_date=today + timedelta(days=7),
                    recurrence="monthly",
                    is_critical=False,
                ),
            ]
        )
        db.add_all(
            [
                Counterparty(
                    tenant_id=t1.id,
                    slug="vip_anna",
                    name="Анна Соколова (Годовой VIP-пакет)",
                    role="buyer",
                    email="anna.sokolova@example.com",
                    default_discount_pct=Decimal("0.00"),
                ),
                Counterparty(
                    tenant_id=t1.id,
                    slug="student_petr",
                    name="Пётр Волков (Поток Python Pro)",
                    role="buyer",
                    email="petr.volkov@example.com",
                    default_discount_pct=Decimal("0.00"),
                ),
            ]
        )
        created_tenants.append(
            (
                t1,
                [
                    "Ученикам годовых VIP-пакетов не давать скидку — отправлять напоминание с 0%.",
                    (
                        "При техническом отказе карты (3d_secure_failed, card_expired) "
                        "предлагать ссылку СБП."
                    ),
                ],
            )
        )

        # Optional Tenant 2: Secondary Demo Store (#1531801) for Track 2 portability showcase
        if cfg.secondary_yookassa_mcp_token:
            t2_id = str(uuid4())
            t2 = Tenant(
                id=t2_id,
                name=f"Студия «Прогресс» (#{cfg.secondary_yookassa_shop_id or 'store2'})",
                industry_preset="agency",
                timezone="Europe/Moscow",
                currency="RUB",
                mcp_url=cfg.secondary_yookassa_mcp_url,
                encrypted_mcp_token=container.vault.encrypt(cfg.secondary_yookassa_mcp_token),
                send_receipts=False,
                tax_system_code=2,
                default_vat_code=1,
                fallback_receipt_email=cfg.yookassa_fallback_receipt_email,
                opening_balance=Decimal("185000.00"),
                balance_as_of=today,
                safety_buffer=Decimal("40000.00"),
                monthly_revenue_target=Decimal("900000.00"),
                max_discount_pct=Decimal("4.00"),
                max_single_action_amount=Decimal("300000.00"),
                require_human_approval=True,
                workspace_path=str(cfg.data_dir / "tenants" / t2_id),
            )
            db.add(t2)
            db.flush()
            for code, name, kw, is_def in INDUSTRY_PRESETS["agency"]:
                db.add(
                    DdsCategory(
                        tenant_id=t2.id,
                        code=code,
                        name=name,
                        keywords_hint=kw or None,
                        is_default=is_def,
                    )
                )
            db.add(
                PlannedObligation(
                    tenant_id=t2.id,
                    title="Аренда студии и подрядчики",
                    category_name="Аренда",
                    amount_value=Decimal("140000.00"),
                    due_date=today + timedelta(days=6),
                    recurrence="monthly",
                    is_critical=True,
                )
            )
            created_tenants.append(
                (
                    t2,
                    [
                        "Клиентам на абонентском ретейнере максимальная скидка 2% "
                        "только при предоплате."
                    ],
                )
            )

        db.commit()

    for tenant_obj, rules in created_tenants:
        for rule in rules:
            await container.memory.memorize(
                tenant_workspace=tenant_obj.workspace_path,
                domain=DOMAIN_CFO_CONSTITUTION,
                topic="bootstrap",
                text=rule,
            )

    logger.info(
        "Bootstrapped %d initial tenant workspace(s) from environment",
        len(created_tenants),
    )
    return len(created_tenants)
