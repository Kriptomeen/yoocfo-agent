"""Deterministic PolicyGuard enforcing HTTP 422 business, HITL, and 54-FZ invariants."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.db import ActionItem, InvoiceCache, PlannedObligation, Tenant, q_money, utc_now

MIN_ACTION_AMOUNT = Decimal("1.00")
MAX_DESC_LENGTH = 128
HUNDRED = Decimal("100")


class PolicyViolationError(Exception):
    """Deterministic business or safety violation mapped to HTTP 422."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        details: dict[str, Any] | None = None,
        http_status: int = 422,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}
        self.http_status = http_status


class PolicyGuard:
    """Server-side guard executed before every mutating MCP call or obligation shift."""

    @staticmethod
    def validate_description(description: str) -> str:
        """Normalize whitespace and enforce YooKassa 1..128 character limit."""
        normalized = " ".join(description.split())
        if not normalized or len(normalized) > MAX_DESC_LENGTH:
            raise PolicyViolationError(
                "POLICY_DESC_TOO_LONG",
                f"Описание должно содержать от 1 до {MAX_DESC_LENGTH} символов.",
                details={"length": len(normalized), "max_length": MAX_DESC_LENGTH},
            )
        return normalized

    @staticmethod
    def validate_expires_at(expires_at: datetime, *, now: datetime | None = None) -> None:
        """Enforce YooKassa invoice expiry bounds: [now + 1h, now + 29d 23h]."""
        if now is not None:
            ref = now if now.tzinfo is not None else now.replace(tzinfo=UTC)
        else:
            ref = utc_now()
        exp = expires_at if expires_at.tzinfo is not None else expires_at.replace(tzinfo=UTC)
        min_exp = ref + timedelta(hours=1)
        max_exp = ref + timedelta(days=29, hours=23)
        if exp < min_exp or exp > max_exp:
            raise PolicyViolationError(
                "POLICY_EXPIRES_OUT_OF_RANGE",
                "Срок действия счёта должен быть в диапазоне от 1 часа до 29 дней 23 часов.",
                details={"expires_at": exp.isoformat(), "min": min_exp.isoformat()},
            )

    @staticmethod
    def validate_discount(
        *,
        original_amount: Decimal,
        final_amount: Decimal,
        tenant: Tenant,
        item_id: int | None = None,
    ) -> Decimal:
        """Validate discount percentage strictly against tenant.max_discount_pct."""
        orig = q_money(original_amount)
        fin = q_money(final_amount)
        if orig <= Decimal("0.00") or fin > orig:
            raise PolicyViolationError(
                "POLICY_AMOUNT_OUT_OF_BOUNDS",
                "Итоговая сумма не может превышать базовую сумму счёта.",
                details={"original_amount": f"{orig:.2f}", "final_amount": f"{fin:.2f}"},
            )
        pct = q_money(((orig - fin) / orig) * HUNDRED)
        max_allowed = q_money(tenant.max_discount_pct)
        if pct > max_allowed:
            raise PolicyViolationError(
                "POLICY_MAX_DISCOUNT_EXCEEDED",
                f"Скидка {pct:.2f}% превышает лимит компании ({max_allowed:.2f}%).",
                details={
                    "requested_pct": f"{pct:.2f}",
                    "max_allowed_pct": f"{max_allowed:.2f}",
                    "item_id": item_id,
                },
            )
        return pct

    @staticmethod
    def validate_amount_bounds(amount: Decimal, *, tenant: Tenant) -> Decimal:
        """Validate lower (1.00) and upper (tenant.max_single_action_amount) limits."""
        val = q_money(amount)
        upper = q_money(tenant.max_single_action_amount)
        if val < MIN_ACTION_AMOUNT or val > upper:
            raise PolicyViolationError(
                "POLICY_AMOUNT_OUT_OF_BOUNDS",
                f"Сумма {val:.2f} выходит за пределы [{MIN_ACTION_AMOUNT:.2f}, {upper:.2f}].",
                details={"amount": f"{val:.2f}", "max_allowed": f"{upper:.2f}"},
            )
        return val

    @staticmethod
    def validate_no_duplicate_action(
        db: Session,
        *,
        tenant_id: str,
        dedup_key: str,
        exclude_item_id: int | None = None,
    ) -> None:
        """Block duplicate active actions or pending invoices (SQL-filtered self-exclusion)."""
        stmt = select(ActionItem).where(
            ActionItem.tenant_id == tenant_id,
            ActionItem.dedup_key == dedup_key,
            ActionItem.execution_status.in_(("executing", "created")),
        )
        if exclude_item_id is not None:
            stmt = stmt.where(ActionItem.id != exclude_item_id)
        existing = db.scalars(stmt).first()
        if existing is not None:
            raise PolicyViolationError(
                "POLICY_DUPLICATE_ACTIVE_ACTION",
                "Активная ссылка или операция с таким ключом дедупликации уже существует.",
                details={
                    "dedup_key": dedup_key,
                    "existing_item_id": existing.id,
                    "existing_link": existing.payment_link,
                },
            )

        inv_stmt = (
            select(InvoiceCache)
            .join(ActionItem, InvoiceCache.source_action_item_id == ActionItem.id)
            .where(
                InvoiceCache.tenant_id == tenant_id,
                InvoiceCache.status == "pending",
                ActionItem.dedup_key == dedup_key,
            )
        )
        if exclude_item_id is not None:
            inv_stmt = inv_stmt.where(InvoiceCache.source_action_item_id != exclude_item_id)
        pending_inv = db.scalars(inv_stmt).first()
        if pending_inv is not None:
            raise PolicyViolationError(
                "POLICY_DUPLICATE_ACTIVE_ACTION",
                "По контрагенту уже выставлен неоплаченный счёт.",
                details={"invoice_id": pending_inv.id, "existing_link": pending_inv.url},
            )

    @staticmethod
    def validate_hitl_approval(
        *,
        tenant: Tenant,
        confirm: bool,
        verified_operator: str | None,
    ) -> None:
        """Require verified server-side operator identity and explicit confirm=True."""
        if tenant.require_human_approval and (not confirm or not verified_operator):
            raise PolicyViolationError(
                "POLICY_HITL_APPROVAL_REQUIRED",
                "Операция требует явного подтверждения человеком (HITL) с валидной сессией.",
                details={"confirm": confirm, "has_operator": bool(verified_operator)},
            )

    @staticmethod
    def validate_refund_available(
        *,
        paid_amount: Decimal,
        already_refunded: Decimal,
        requested_refund: Decimal,
    ) -> Decimal:
        """Block refunds exceeding remaining refundable balance."""
        paid = q_money(paid_amount)
        refunded = q_money(already_refunded)
        req = q_money(requested_refund)
        available = q_money(paid - refunded)
        if req <= Decimal("0.00") or req > available:
            raise PolicyViolationError(
                "POLICY_REFUND_EXCEEDS_AVAILABLE",
                f"Запрошенный возврат {req:.2f} превышает доступный остаток {available:.2f}.",
                details={
                    "paid_amount": f"{paid:.2f}",
                    "already_refunded": f"{refunded:.2f}",
                    "available_to_refund": f"{available:.2f}",
                    "requested_refund": f"{req:.2f}",
                },
            )
        return available

    @staticmethod
    def normalize_e164_phone(raw_phone: str | None) -> str | None:
        """Normalize Russian/international phone into digits-only E.164 (8XXXXXXXXXX -> 7...)."""
        if not raw_phone:
            return None
        digits = "".join(ch for ch in raw_phone if ch.isdigit())
        if len(digits) == 11 and digits.startswith("8"):
            digits = "7" + digits[1:]
        if 10 <= len(digits) <= 15:
            return digits
        return None

    @staticmethod
    def resolve_receipt_customer(
        *,
        tenant: Tenant,
        counterparty_email: str | None = None,
        counterparty_phone: str | None = None,
    ) -> tuple[str | None, str | None]:
        """Resolve 54-FZ receipt contact with deterministic fallback before calling MCP."""
        if not tenant.send_receipts:
            return None, None
        if counterparty_email and "@" in counterparty_email.strip():
            return counterparty_email.strip(), None
        norm_phone = PolicyGuard.normalize_e164_phone(counterparty_phone)
        if norm_phone:
            return None, norm_phone
        if tenant.fallback_receipt_email and "@" in tenant.fallback_receipt_email.strip():
            return tenant.fallback_receipt_email.strip(), None
        raise PolicyViolationError(
            "POLICY_RECEIPT_CUSTOMER_REQUIRED",
            "Для формирования чека 54-ФЗ требуется email/телефон клиента или fallback-email кассы.",
            details={"tenant_id": tenant.id},
        )

    @staticmethod
    def validate_obligation_shift(obligation: PlannedObligation, new_due_date: Any) -> None:
        """Forbid rescheduling critical obligations (payroll, taxes, rent)."""
        if (
            obligation.is_critical
            and new_due_date is not None
            and new_due_date != obligation.due_date
        ):
            raise PolicyViolationError(
                "POLICY_CRITICAL_OBLIGATION_LOCKED",
                f"Критичное обязательство «{obligation.title}» нельзя переносить автоматически.",
                details={"obligation_id": obligation.id, "category": obligation.category_name},
            )

    @staticmethod
    def validate_obligation_delete(obligation: PlannedObligation) -> None:
        """Block deleting unpaid critical obligations (payroll, taxes) via PolicyGuard."""
        if obligation.is_critical and not obligation.is_paid:
            raise PolicyViolationError(
                "POLICY_CRITICAL_OBLIGATION_LOCKED",
                f"Неоплаченное критичное обязательство «{obligation.title}» защищено PolicyGuard "
                "от удаления — сначала отметьте его оплаченным.",
                details={"obligation_id": obligation.id, "category": obligation.category_name},
            )
