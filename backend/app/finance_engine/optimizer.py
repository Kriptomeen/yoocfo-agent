"""Margin-preserving Decimal receivables optimizer backed by tenant cognitive memory."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.finance_engine.analytics import is_recoverable_cancel_reason
from app.finance_engine.cashflow import compute_cashflow_forecast
from app.memory.protocol import (
    DOMAIN_CFO_CONSTITUTION,
    DOMAIN_COUNTERPARTY,
    MemoryProvider,
)
from app.models.db import (
    ActionItem,
    ActionPlan,
    InvoiceCache,
    PaymentCache,
    Tenant,
    q_money,
)

ZERO = Decimal("0.00")
HUNDRED = Decimal("100")
MAX_PLAN_ITEMS = 8


_CANCEL_REASON_RU: dict[str, str] = {
    "3d_secure_failed": "сбой 3-D Secure",
    "card_expired": "истёк срок карты",
    "issuer_unavailable": "банк временно недоступен",
    "call_issuer": "отклонено банком-эмитентом",
    "general_decline": "отказ банка по карте",
    "mcp_uncompleted_payment": "оплата картой не завершилась",
}


def _human_cancel_reason(code: str) -> str:
    return _CANCEL_REASON_RU.get(code.strip().lower(), "технический сбой карты")


def _compute_discounted_cart(
    *,
    description: str,
    original_amount: Decimal,
    discount_pct: Decimal,
    currency: str,
) -> tuple[Decimal, list[dict[str, object]]]:
    """Compute kopek-exact discounted amount and matching create_invoice cart[]."""
    orig = q_money(original_amount)
    pct = q_money(discount_pct)
    final_amt = q_money(orig * (Decimal("1.00") - (pct / HUNDRED)))
    item: dict[str, object] = {
        "description": " ".join(description.split())[:128] or "Оплата услуг",
        "price": {"value": f"{orig:.2f}", "currency": currency},
        "quantity": 1,
    }
    if final_amt < orig:
        item["discount_price"] = {"value": f"{final_amt:.2f}", "currency": currency}
    return final_amt, [item]


def _rule_forbids_discount(
    rules: list[str], counterparty_slug: str, description: str
) -> str | None:
    """Detect unstructured CFO_Constitution or profile rules forbidding discounts."""
    slug_low = counterparty_slug.lower()
    desc_low = description.lower()
    for rule in rules:
        low = rule.lower()
        no_disc = any(
            marker in low
            for marker in ("0%", "без скид", "не давать скид", "не предлагать скид", "no discount")
        )
        if not no_disc:
            continue
        # Match either counterparty mention, global ban, or keyword overlap
        if slug_low and slug_low in low:
            return rule
        if any(g in low for g in ("всем", "никому", "любым", "всегда без скид")):
            return rule
        for kw in ("вип", "vip", "годов", "пакет", "ретейнер", "курс", "подписк"):
            if kw in low and (kw in desc_low or kw in slug_low):
                return rule
    return None


async def generate_recovery_action_plan(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    horizon_days: int = 14,
    conversion_buffer_pct: Decimal = Decimal("0.10"),
    as_of: date | None = None,
    plan_status: str = "pending_approval",
) -> ActionPlan:
    """Build a margin-preserving recovery plan using Decimal forecast + MemoryProvider."""
    forecast = compute_cashflow_forecast(
        db,
        tenant=tenant,
        horizon_days=horizon_days,
        as_of=as_of,
        conversion_buffer_pct=conversion_buffer_pct,
    )
    today = forecast.as_of

    # Load all tenant CFO_Constitution rules in audit mode (never miss a ban!)
    const_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    const_rules = [h.text for h in const_hits]

    payments = list(
        db.scalars(select(PaymentCache).where(PaymentCache.tenant_id == tenant.id)).all()
    )
    invoices = list(
        db.scalars(select(InvoiceCache).where(InvoiceCache.tenant_id == tenant.id)).all()
    )
    # Exclude candidates that already have an active (executing/created) ActionItem
    active_dedup_keys = set(
        db.scalars(
            select(ActionItem.dedup_key).where(
                ActionItem.tenant_id == tenant.id,
                ActionItem.execution_status.in_(("executing", "created")),
            )
        ).all()
    )
    tz = ZoneInfo(tenant.timezone)

    # Track latest succeeded payment UTC timestamp per normalized_desc_hash
    latest_ok_by_hash: dict[str, datetime] = {}
    for p in payments:
        if p.status == "succeeded" and p.normalized_desc_hash:
            ts = (
                p.created_at
                if p.created_at.tzinfo is not None
                else p.created_at.replace(tzinfo=UTC)
            )
            prev = latest_ok_by_hash.get(p.normalized_desc_hash)
            if prev is None or ts > prev:
                latest_ok_by_hash[p.normalized_desc_hash] = ts

    candidates: list[dict[str, object]] = []

    # Class A: Open pending invoices
    for inv in invoices:
        if inv.status != "pending":
            continue
        cp = inv.counterparty_slug or "client_invoice"
        dkey = f"{tenant.id}:{cp}:{inv.id}"[:128]
        if dkey in active_dedup_keys:
            continue
        candidates.append(
            {
                "candidate_source": "pending_invoice",
                "action_kind": "create_invoice",
                "source_object_id": inv.id,
                "counterparty_slug": cp,
                "original_amount": inv.amount_value,
                "description": inv.description or f"Напоминание по счёту {inv.id[:12]}",
                "base_prob": Decimal("0.75"),
                "suggested_discount": Decimal("0.00"),
                "expires_hours": 24,
            }
        )

    # Class B: Unrecovered technical/card declined payments (3d_secure_failed, card_expired)
    # Explicitly excludes insufficient_funds!
    cutoff = today - timedelta(days=21)
    for p in payments:
        if p.status != "canceled":
            continue
        is_rec, reason = is_recoverable_cancel_reason(p.cancellation_reason)
        if not is_rec:
            continue
        p_ts = p.created_at if p.created_at.tzinfo is not None else p.created_at.replace(tzinfo=UTC)
        if p_ts.astimezone(tz).date() < cutoff:
            continue
        if (
            p.normalized_desc_hash
            and p.normalized_desc_hash in latest_ok_by_hash
            and latest_ok_by_hash[p.normalized_desc_hash] > p_ts
        ):
            continue
        cp = p.counterparty_slug or f"client_{p.id[:8]}"
        dkey = f"{tenant.id}:{cp}:{p.id}"[:128]
        if dkey in active_dedup_keys:
            continue
        reason_label = _human_cancel_reason(reason)
        base_desc = (p.description or f"заказ #{p.id[:8]}").strip()
        candidates.append(
            {
                "candidate_source": "canceled_payment",
                "action_kind": "create_payment",
                "source_object_id": p.id,
                "counterparty_slug": cp,
                "original_amount": p.amount_value,
                "description": f"Повторная оплата по СБП: {base_desc}"[:128],
                "base_prob": Decimal("0.80"),
                "suggested_discount": Decimal("0.00"),
                "expires_hours": 48,
                "cancel_reason": reason_label,
            }
        )

    # Enrich each candidate with tenant MemoryProvider (CFO_Constitution + Counterparty_Profile)
    scored_candidates: list[tuple[Decimal, dict[str, object]]] = []
    max_disc = q_money(tenant.max_discount_pct)
    for cand in candidates:
        cp = str(cand["counterparty_slug"])
        desc = str(cand["description"])
        orig = q_money(Decimal(str(cand["original_amount"])))

        cp_hits = await memory_provider.query(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_COUNTERPARTY,
            query=cp,
            top_k=3,
        )
        cp_rules = [h.text for h in cp_hits]
        all_rules = const_rules + cp_rules

        ban_rule = _rule_forbids_discount(all_rules, cp, desc)
        if ban_rule:
            disc = ZERO
            baseline_disc = min(Decimal("2.00"), max_disc)
            saved = q_money(orig * (baseline_disc / HUNDRED))
            badge = (
                f"Правило директора: скидка 0% — {ban_rule[:90]} "
                f"(сохранено ~{saved:.0f} ₽ маржи)"
            )
        elif cand["candidate_source"] == "canceled_payment":
            disc = ZERO
            reason_ru = str(cand.get("cancel_reason", "сбой 3-D Secure"))
            badge = (
                f"Дожим через СБП: {reason_ru} — "
                "отправим удобную ссылку без 3-D Secure"
            )
        else:
            disc = min(Decimal("2.00"), max_disc)
            badge = f"Точечная скидка {disc:.0f}% (в лимите политики ≤ {max_disc:.0f}%)"

        final_amt, cart = _compute_discounted_cart(
            description=desc,
            original_amount=orig,
            discount_pct=disc,
            currency=tenant.currency,
        )
        if final_amt > q_money(tenant.max_single_action_amount):
            continue

        base_prob = Decimal(str(cand["base_prob"]))
        priority = (Decimal("1.00") - disc / HUNDRED) * base_prob
        cand["discount_pct"] = disc
        cand["final_amount"] = final_amt
        cand["cart_json"] = cart
        cand["memory_badge_reason"] = badge[:255]
        scored_candidates.append((priority, cand))

    scored_candidates.sort(
        key=lambda pair: (pair[0], Decimal(str(pair[1]["final_amount"]))), reverse=True
    )

    target_recovery = forecast.cash_gap_alert.target_recovery_amount
    selected_cands: list[dict[str, object]] = []
    accum = ZERO
    for _prio, cand in scored_candidates[:MAX_PLAN_ITEMS]:
        selected_cands.append(cand)
        accum = q_money(accum + Decimal(str(cand["final_amount"])))
        if target_recovery > ZERO and accum >= target_recovery:
            break

    deficit = forecast.cash_gap_alert.max_deficit_amount
    gap_date = forecast.cash_gap_alert.first_gap_date
    if forecast.cash_gap_alert.has_gap and gap_date is not None:
        summary = (
            f"Обнаружен риск кассового разрыва {gap_date.isoformat()} "
            f"(дефицит {deficit:.2f} {tenant.currency}). "
            f"Подобрано {len(selected_cands)} действий на сумму {accum:.2f} {tenant.currency} "
            f"с учётом правил CFO и дожима технических отказов через СБП."
        )
    else:
        summary = (
            f"Кассового разрыва на горизонте {forecast.horizon_days} дн. нет. "
            f"Сформировано {len(selected_cands)} проактивных действий возврата выручки "
            f"на сумму {accum:.2f} {tenant.currency}."
        )

    plan = ActionPlan(
        id=str(uuid4()),
        tenant_id=tenant.id,
        plan_kind="cash_gap_recovery",
        status=plan_status,
        target_gap_date=gap_date,
        detected_deficit_amount=deficit,
        target_recovery_amount=target_recovery,
        expected_recovery_amount=accum,
        llm_summary=summary,
    )
    db.add(plan)
    db.flush()

    for cand in selected_cands:
        cp = str(cand["counterparty_slug"])
        src_id = str(cand["source_object_id"]) if cand.get("source_object_id") else "manual"
        orig = q_money(Decimal(str(cand["original_amount"])))
        disc = q_money(Decimal(str(cand["discount_pct"])))
        fin = q_money(Decimal(str(cand["final_amount"])))
        desc = str(cand["description"])[:128]
        exp_h = int(str(cand["expires_hours"]))
        if cand["candidate_source"] == "canceled_payment":
            msg = (
                f"Здравствуйте! Заметили, что оплата картой на {orig:.2f} {tenant.currency} "
                f"не прошла по технической причине. Отправляем удобную ссылку на оплату "
                f"через СБП (без 3-D Secure) с моментальным чеком 54-ФЗ."
            )
        elif disc == ZERO:
            msg = (
                f"Здравствуйте! Направляем ссылку на оплату {fin:.2f} {tenant.currency} "
                f"({desc}). Срок действия ссылки — {exp_h} ч."
            )
        else:
            msg = (
                f"Здравствуйте! При оплате в течение {exp_h} часов действует "
                f"скидка {disc:.0f}%: итого к оплате {fin:.2f} {tenant.currency} "
                f"вместо {orig:.2f} {tenant.currency}."
            )
        db.add(
            ActionItem(
                plan_id=plan.id,
                tenant_id=tenant.id,
                selected=True,
                action_kind=str(cand["action_kind"]),
                candidate_source=str(cand["candidate_source"]),
                source_object_id=src_id,
                counterparty_slug=cp,
                original_amount=orig,
                discount_pct=disc,
                final_amount=fin,
                expires_hours=exp_h,
                description=desc,
                cart_json=cand["cart_json"] if isinstance(cand["cart_json"], list) else None,
                message_draft=msg,
                memory_badge_reason=str(cand["memory_badge_reason"]),
                dedup_key=f"{tenant.id}:{cp}:{src_id}"[:128],
                idempotence_key=str(uuid4()),
                execution_status="queued",
            )
        )

    db.commit()
    db.refresh(plan)
    return plan
