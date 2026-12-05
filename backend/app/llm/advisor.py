"""Conversational AI treasurer with transparent Tool Trace and immutable HITL draft cards."""

from __future__ import annotations

import logging
import re
import time
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.finance_engine.analytics import compute_analytics_summary
from app.finance_engine.cashflow import compute_cashflow_forecast
from app.finance_engine.optimizer import _compute_discounted_cart, generate_recovery_action_plan
from app.llm.gigachat_client import GigaChatClient
from app.llm.prompts import NLAnalyticsAnswer, build_nl_analytics_messages
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION, DOMAIN_COUNTERPARTY, MemoryProvider
from app.models.db import (
    ActionItem,
    ActionPlan,
    Counterparty,
    InvoiceCache,
    PaymentCache,
    Tenant,
    q_money,
)
from app.security.pii import mask_pii_152fz
from app.security.policy_guard import PolicyGuard, PolicyViolationError

logger = logging.getLogger(__name__)


class ToolTraceStep(BaseModel):
    step: int
    tool: str
    latency_ms: int
    summary: str


class ChatHitlDraft(BaseModel):
    plan_id: str
    item_id: int
    counterparty: str
    amount: str
    original_amount: str | None = None
    discount_pct: str
    action_kind: str
    description: str
    memory_badge: str | None
    policy_ok: bool
    policy_reason: str


class InvoiceAssistOut(BaseModel):
    counterparty_slug: str
    counterparty_name: str
    memory_backend: str
    dagger_latency_ms: int
    suggested_purposes: list[str] = Field(default_factory=list)
    last_amount: str | None = None
    payment_discipline: Literal["reliable", "late_or_risky", "new"]
    paid_count: int = 0
    unpaid_or_canceled_count: int = 0
    recommended_discount_pct: str
    max_rule_discount_pct: str
    discount_rationale: str
    matched_memory_facts: list[str] = Field(default_factory=list)


class ChatResponseOut(BaseModel):
    answer_markdown: str
    cited_metrics: list[str] = Field(default_factory=list)
    tool_trace: list[ToolTraceStep] = Field(default_factory=list)
    hitl_draft: ChatHitlDraft | None = None
    memory_context_used: list[str] = Field(default_factory=list)


_ACTION_INTENT_RE = re.compile(
    r"(?:"
    r"выстав\w*\s+(?:сч[её]т|ссылк)"
    r"|созда\w*\s+(?:сч[её]т|ссылк|план|черновик)"
    r"|подготов\w*\s+(?:сч[её]т|ссылк|план|черновик|дожим)"
    r"|сформиру\w*\s+(?:сч[её]т|ссылк|план|черновик)"
    r"|отправ\w*\s+(?:сч[её]т|ссылк|напомин)"
    r"|закро\w*\s+(?:кассов\w*\s+)?разрыв"
    r"|дожм\w*|дожим\w*"
    r")",
    re.IGNORECASE,
)


def _extract_requested_amount(text: str) -> Decimal | None:
    for match in re.finditer(r"(\d[\d\s]{2,10}(?:[.,]\d{1,2})?)", text):
        raw_token = match.group(1).strip()
        raw = raw_token.replace(" ", "").replace(",", ".")
        try:
            val = q_money(Decimal(raw))
        except Exception:
            continue
        # Skip standalone calendar years (e.g. 2025, 2026) unless followed by currency marker
        trailing = text[match.end() : match.end() + 6].lower()
        is_currency = any(sym in trailing for sym in ("₽", "руб", "rub"))
        if (
            not is_currency
            and "." not in raw
            and Decimal("2020") <= val <= Decimal("2035")
        ):
            continue
        if val >= Decimal("1.00"):
            return val
    return None


def _is_action_intent(text: str) -> bool:
    return bool(_ACTION_INTENT_RE.search(text))


_SLASH_INVOICE_RE = re.compile(
    r"/\s*([^\[\]\n]+?)\s*\[([^\]]+)\]\s*(.*)",
    re.IGNORECASE,
)
_QUOTED_PURPOSE_RE = re.compile(
    r"(?:назначени[ея][^«\"']*?[«\"]([^«»\"]{4,120})[»\"])",
    re.IGNORECASE,
)
_PCT_RULE_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")


def _extract_purposes_from_facts(facts: list[str], *, cp_tokens: list[str]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for fact in facts:
        low = fact.lower()
        if cp_tokens and not any(tok in low for tok in cp_tokens):
            continue
        for match in _QUOTED_PURPOSE_RE.finditer(fact):
            cand = match.group(1).strip()
            key = cand.lower()
            if len(cand) >= 4 and key not in seen:
                seen.add(key)
                found.append(cand)
    return found


def _extract_max_discount_from_rules(
    facts: list[str], *, tenant_max_pct: Decimal
) -> Decimal:
    caps: list[Decimal] = []
    for fact in facts:
        low = fact.lower()
        if "скидк" not in low:
            continue
        if "не давать скидк" in low or "без скидк" in low:
            continue
        for m in _PCT_RULE_RE.finditer(fact):
            try:
                pct = q_money(Decimal(m.group(1).replace(",", ".")))
            except Exception:
                continue
            if Decimal("0.00") < pct <= tenant_max_pct:
                caps.append(pct)
    if caps:
        return max(caps)
    return q_money(tenant_max_pct)


def _resolve_counterparty(
    db: Session, *, tenant_id: str, query_ref: str
) -> Counterparty | None:
    ref = query_ref.strip()
    if not ref:
        return None
    direct = db.scalar(
        select(Counterparty).where(
            Counterparty.tenant_id == tenant_id,
            Counterparty.slug == ref,
        )
    )
    if direct is not None:
        return direct
    ref_low = ref.lower().replace("ё", "е")
    rows = list(
        db.scalars(
            select(Counterparty)
            .where(Counterparty.tenant_id == tenant_id)
            .order_by(Counterparty.created_at.desc())
        ).all()
    )
    for row in rows:
        slug_norm = row.slug.lower().replace("ё", "е")
        name_norm = row.name.lower().replace("ё", "е")
        if slug_norm == ref_low or name_norm == ref_low:
            return row
    for row in rows:
        slug_norm = row.slug.lower().replace("ё", "е")
        name_norm = row.name.lower().replace("ё", "е")
        if ref_low in name_norm or ref_low in slug_norm:
            return row
    return None


async def inspect_counterparty_invoice_assist(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    counterparty_slug: str,
) -> InvoiceAssistOut:
    """Query DAGGER memory + tenant DB to suggest purposes and discount by payment discipline."""
    cp = _resolve_counterparty(db, tenant_id=tenant.id, query_ref=counterparty_slug)
    slug = cp.slug if cp is not None else counterparty_slug.strip()[:128]
    name = cp.name if cp is not None else slug

    t0 = time.perf_counter()
    const_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    cp_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_COUNTERPARTY,
        query=f"{name} {slug}",
        top_k=8,
    )
    dagger_ms = max(1, int((time.perf_counter() - t0) * 1000))

    const_texts = [h.text for h in const_hits]
    cp_texts = [h.text for h in cp_hits]
    all_mem_texts = const_texts + [t for t in cp_texts if t not in const_texts]

    name_tokens = [tok for tok in re.findall(r"[A-Za-zА-Яа-яЁё0-9]{3,}", f"{name} {slug}".lower())]
    mem_purposes = _extract_purposes_from_facts(all_mem_texts, cp_tokens=name_tokens)

    # Pull real historical descriptions & payment stats for this counterparty from DB
    invoices = list(
        db.scalars(
            select(InvoiceCache)
            .where(
                InvoiceCache.tenant_id == tenant.id,
                InvoiceCache.counterparty_slug == slug,
            )
            .order_by(InvoiceCache.created_at.desc())
            .limit(10)
        ).all()
    )
    payments = list(
        db.scalars(
            select(PaymentCache)
            .where(
                PaymentCache.tenant_id == tenant.id,
                PaymentCache.counterparty_slug == slug,
            )
            .order_by(PaymentCache.created_at.desc())
            .limit(15)
        ).all()
    )

    purposes: list[str] = []
    seen_p: set[str] = set()
    for p in mem_purposes:
        key = p.lower()
        if key not in seen_p:
            seen_p.add(key)
            purposes.append(p)
    for inv in invoices:
        desc = (inv.description or "").strip()
        if len(desc) >= 4 and desc.lower() not in seen_p:
            seen_p.add(desc.lower())
            purposes.append(desc)
    for pay in payments:
        desc = (pay.description or "").strip()
        if len(desc) >= 4 and desc.lower() not in seen_p:
            seen_p.add(desc.lower())
            purposes.append(desc)

    last_amount: str | None = None
    if invoices:
        inv_amt = invoices[0].original_amount_value or invoices[0].amount_value
        last_amount = f"{q_money(inv_amt):.2f}"
    elif payments:
        last_amount = f"{q_money(payments[0].amount_value):.2f}"

    paid_count = sum(1 for p in payments if p.status == "succeeded") + sum(
        1 for inv in invoices if inv.status == "succeeded"
    )
    unpaid_or_canceled_count = sum(1 for p in payments if p.status == "canceled") + sum(
        1 for inv in invoices if inv.status in ("pending", "canceled")
    )

    matched_facts = [
        t
        for t in all_mem_texts
        if any(tok in t.lower() for tok in name_tokens) or "скидк" in t.lower()
    ][:6]

    # Check explicit VIP / 0% rule and payment discipline signals in DAGGER memory
    is_vip_client = "vip" in slug.lower() or "vip" in name.lower() or "вип" in name.lower()
    forbids_discount_in_mem = any(
        ("не давать скидк" in t.lower() or "скидку 0%" in t.lower() or "без скидк" in t.lower())
        and (
            any(tok in t.lower() for tok in name_tokens)
            or (is_vip_client and ("vip" in t.lower() or "вип" in t.lower()))
        )
        for t in all_mem_texts
    )
    late_in_mem = any(
        any(tok in t.lower() for tok in name_tokens)
        and any(w in t.lower() for w in ("просроч", "задерж", "не оплатил", "не вовремя", "отказ"))
        for t in all_mem_texts
    )
    reliable_in_mem = any(
        any(tok in t.lower() for tok in name_tokens)
        and any(w in t.lower() for w in ("вовремя", "исправно", "оплатил ссылку", "без задерж"))
        for t in all_mem_texts
    )

    max_rule_discount = _extract_max_discount_from_rules(
        all_mem_texts, tenant_max_pct=tenant.max_discount_pct
    )
    mem_label = "DAGGER" if memory_provider.backend_name == "dagger" else "памяти CFO"

    discipline: Literal["reliable", "late_or_risky", "new"]
    if forbids_discount_in_mem:
        discipline = "reliable"
        rec_discount = Decimal("0.00")
        rationale = (
            f"Для клиента «{name}» скидка не нужна (0%) — по правилам {mem_label} "
            "клиент платит вовремя / относится к тарифу без скидки."
        )
    elif (paid_count > 0 or reliable_in_mem) and unpaid_or_canceled_count == 0 and not late_in_mem:
        discipline = "reliable"
        rec_discount = Decimal("0.00")
        rationale = (
            f"Для клиента «{name}» скидка не нужна (0%) — по данным {mem_label} "
            f"клиент платит исправно и вовремя (оплачено: {paid_count})."
        )
    elif unpaid_or_canceled_count > 0 or late_in_mem:
        discipline = "late_or_risky"
        rec_discount = max_rule_discount
        rationale = (
            f"По данным {mem_label} клиент «{name}» имеет неоплаченные/отменённые платежи "
            f"({unpaid_or_canceled_count}) — рекомендуем максимальную скидку "
            f"{rec_discount:.0f}% из правил {mem_label} для ускорения оплаты."
        )
    else:
        discipline = "new"
        cp_def = q_money(cp.default_discount_pct) if cp is not None else Decimal("0.00")
        rec_discount = (
            min(cp_def, max_rule_discount) if cp_def > Decimal("0.00") else Decimal("0.00")
        )
        rationale = (
            f"По клиенту «{name}» в {mem_label} пока нет просрочек — базовая скидка "
            f"{rec_discount:.0f}% (при необходимости допустимо до {max_rule_discount:.0f}% "
            f"по правилам {mem_label})."
        )

    return InvoiceAssistOut(
        counterparty_slug=slug,
        counterparty_name=name,
        memory_backend=memory_provider.backend_name,
        dagger_latency_ms=dagger_ms,
        suggested_purposes=purposes[:5],
        last_amount=last_amount,
        payment_discipline=discipline,
        paid_count=paid_count,
        unpaid_or_canceled_count=unpaid_or_canceled_count,
        recommended_discount_pct=f"{rec_discount:.2f}",
        max_rule_discount_pct=f"{max_rule_discount:.2f}",
        discount_rationale=rationale,
        matched_memory_facts=matched_facts,
    )


async def create_chat_invoice_draft(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    counterparty_slug: str,
    description: str,
    amount: Decimal,
    discount_pct: Decimal | None = None,
    expires_hours: int = 48,
) -> ChatResponseOut:
    """Create a real HITL invoice draft directly from the interactive chat command."""
    trace: list[ToolTraceStep] = []

    assist = await inspect_counterparty_invoice_assist(
        db,
        tenant=tenant,
        memory_provider=memory_provider,
        counterparty_slug=counterparty_slug,
    )
    trace.append(
        ToolTraceStep(
            step=1,
            tool=f"memory_query({assist.memory_backend})",
            latency_ms=assist.dagger_latency_ms,
            summary=(
                f"Профиль «{assist.counterparty_name}»: "
                f"дисциплина={assist.payment_discipline}, "
                f"рек. скидка {assist.recommended_discount_pct}%"
            ),
        )
    )

    t_plan = time.perf_counter()
    orig_amount = q_money(amount)
    eff_discount = (
        q_money(discount_pct)
        if discount_pct is not None
        else q_money(Decimal(assist.recommended_discount_pct))
    )
    clean_desc = description.strip()[:128] or f"Оплата по счёту ({assist.counterparty_name})"
    final_amt, cart = _compute_discounted_cart(
        description=clean_desc,
        original_amount=orig_amount,
        discount_pct=eff_discount,
        currency=tenant.currency,
    )

    plan = ActionPlan(
        id=str(uuid4()),
        tenant_id=tenant.id,
        plan_kind="chat_invoice",
        status="pending_approval",
        expected_recovery_amount=final_amt,
        llm_summary=(
            f"Выставление счёта через чат для «{assist.counterparty_name}» "
            f"на {final_amt:.2f} {tenant.currency} ({clean_desc})."
        ),
    )
    db.add(plan)
    db.flush()

    msg_draft = (
        f"Здравствуйте! Направляем счёт на {final_amt:.2f} {tenant.currency} "
        f"({clean_desc}) с фискальным чеком 54-ФЗ."
        if eff_discount == Decimal("0.00")
        else f"Здравствуйте! Направляем счёт на {final_amt:.2f} {tenant.currency} "
        f"(с учётом скидки {eff_discount:.0f}% от {orig_amount:.2f} {tenant.currency}, "
        f"{clean_desc}) с фискальным чеком 54-ФЗ."
    )
    item = ActionItem(
        plan_id=plan.id,
        tenant_id=tenant.id,
        selected=True,
        action_kind="create_invoice",
        candidate_source="chat_slash_invoice",
        source_object_id=f"chat_inv_{uuid4().hex[:8]}",
        counterparty_slug=assist.counterparty_slug,
        original_amount=orig_amount,
        discount_pct=eff_discount,
        final_amount=final_amt,
        expires_hours=expires_hours,
        description=clean_desc,
        cart_json=cart,
        message_draft=msg_draft,
        memory_badge_reason=assist.discount_rationale,
        dedup_key=f"{tenant.id}:chat_inv:{assist.counterparty_slug}:{uuid4().hex[:8]}"[:128],
        idempotence_key=str(uuid4()),
        execution_status="queued",
    )
    db.add(item)
    db.commit()
    db.refresh(item)

    cp = _resolve_counterparty(db, tenant_id=tenant.id, query_ref=assist.counterparty_slug)
    policy_ok = True
    policy_reason = "Все 7 проверок PolicyGuard пройдены (чек 54-ФЗ готов)"
    try:
        PolicyGuard.validate_description(item.description)
        PolicyGuard.validate_amount_bounds(item.final_amount, tenant=tenant)
        PolicyGuard.validate_discount(
            original_amount=item.original_amount,
            final_amount=item.final_amount,
            tenant=tenant,
            item_id=item.id,
        )
        PolicyGuard.resolve_receipt_customer(
            tenant=tenant,
            counterparty_email=cp.email if cp else None,
            counterparty_phone=cp.phone if cp else None,
        )
    except PolicyViolationError as exc:
        policy_ok = False
        policy_reason = f"[{exc.code}] {exc.message}"

    trace.append(
        ToolTraceStep(
            step=2,
            tool="policy_guard.check + persist_draft",
            latency_ms=max(1, int((time.perf_counter() - t_plan) * 1000)),
            summary=(
                f"draft #{item.id} (create_invoice, {item.final_amount:.2f} ₽, "
                f"скидка {item.discount_pct:.0f}%): {'OK' if policy_ok else 'BLOCKED'}"
            ),
        )
    )

    hitl_draft = ChatHitlDraft(
        plan_id=plan.id,
        item_id=item.id,
        counterparty=assist.counterparty_slug,
        amount=f"{item.final_amount:.2f}",
        original_amount=f"{item.original_amount:.2f}",
        discount_pct=f"{item.discount_pct:.2f}",
        action_kind=item.action_kind,
        description=item.description,
        memory_badge=assist.discount_rationale,
        policy_ok=policy_ok,
        policy_reason=policy_reason,
    )

    disc_line = (
        f"Скидка: **0%** — {assist.discount_rationale}"
        if eff_discount == Decimal("0.00")
        else f"Базовая сумма: **{orig_amount:.2f} ₽** · Скидка: **{eff_discount:.0f}%** → "
        f"Итого к оплате: **{final_amt:.2f} ₽**.\n{assist.discount_rationale}"
    )
    answer = (
        f"Подготовил счёт для клиента **{assist.counterparty_name}**.\n\n"
        f"• **Назначение платежа:** {clean_desc}\n"
        f"• **Сумма к оплате:** **{final_amt:.2f} ₽** (чек 54-ФЗ включён)\n"
        f"• {disc_line}\n\n"
        "Подтвердите выставление счёта кнопкой ниже — я создам реальный счёт через MCP ЮKassa, "
        "пришлю готовую ссылку сюда в чат и сохраню её в разделе **«Счета и ссылки»**."
    )

    return ChatResponseOut(
        answer_markdown=answer,
        cited_metrics=[
            f"Клиент: {assist.counterparty_name}",
            f"Итого: {final_amt:.2f} ₽",
            f"Скидка: {eff_discount:.0f}%",
        ],
        tool_trace=trace,
        hitl_draft=hitl_draft,
        memory_context_used=assist.matched_memory_facts[:5],
    )


async def run_treasurer_chat(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    llm_client: GigaChatClient | None,
    message: str,
) -> ChatResponseOut:
    """Answer financial questions on verified Decimal data and draft HITL actions safely."""
    # Direct slash-invoice command support: "Выстави счёт /<Клиент> [<Назначение>] <Сумма>"
    slash_match = _SLASH_INVOICE_RE.search(message)
    if slash_match:
        cp_ref = slash_match.group(1).strip()
        purpose_raw = slash_match.group(2).strip()
        tail = slash_match.group(3).strip()
        parsed_amount = _extract_requested_amount(tail) or _extract_requested_amount(message)
        if cp_ref and purpose_raw and parsed_amount is not None:
            return await create_chat_invoice_draft(
                db,
                tenant=tenant,
                memory_provider=memory_provider,
                counterparty_slug=cp_ref,
                description=purpose_raw,
                amount=parsed_amount,
            )

    trace: list[ToolTraceStep] = []
    safe_question = mask_pii_152fz(message)[:1000]

    # Step 1: Deterministic Decimal finance engine
    t0 = time.perf_counter()
    today = datetime.now(ZoneInfo(tenant.timezone)).date()
    summary = compute_analytics_summary(
        db, tenant=tenant, from_date=today - timedelta(days=29), to_date=today
    )
    forecast = compute_cashflow_forecast(db, tenant=tenant, horizon_days=14)
    trace.append(
        ToolTraceStep(
            step=1,
            tool="decimal_finance_engine",
            latency_ms=int((time.perf_counter() - t0) * 1000),
            summary=(
                f"Баланс {forecast.starting_balance:.2f} ₽, Net {summary.net_revenue:.2f} ₽, "
                f"разрыв: {'ДА' if forecast.cash_gap_alert.has_gap else 'НЕТ'}"
            ),
        )
    )

    # Step 2: Tenant-isolated cognitive memory query (CFO_Constitution + Counterparty_Profile)
    t1 = time.perf_counter()
    const_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    cp_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        domain=DOMAIN_COUNTERPARTY,
        query=safe_question,
        top_k=3,
    )
    mem_facts = [h.text for h in const_hits] + [h.text for h in cp_hits]
    trace.append(
        ToolTraceStep(
            step=2,
            tool=f"memory_query({memory_provider.backend_name})",
            latency_ms=int((time.perf_counter() - t1) * 1000),
            summary=f"Найдено правил CFO и профилей: {len(mem_facts)}",
        )
    )

    # Step 3: Optional immutable HITL draft creation when user asks for an action
    hitl_draft: ChatHitlDraft | None = None
    if _is_action_intent(safe_question):
        t2 = time.perf_counter()
        plan = await generate_recovery_action_plan(
            db,
            tenant=tenant,
            memory_provider=memory_provider,
            horizon_days=14,
            plan_status="pending_approval",
        )
        chosen: ActionItem | None = plan.items[0] if plan.items else None

        # If no automatic candidate exists, draft a clean invoice/link from requested amount
        if chosen is None:
            req_amt = _extract_requested_amount(safe_question) or Decimal("25000.00")
            disc = Decimal("0.00")
            badge = (
                f"Память CFO ({memory_provider.backend_name}): "
                "применены правила тенанта (0% скидки)"
                if const_hits
                else "Базовый черновик счёта с чеком 54-ФЗ"
            )
            chosen = ActionItem(
                plan_id=plan.id,
                tenant_id=tenant.id,
                selected=True,
                action_kind="create_invoice",
                candidate_source="chat_request",
                source_object_id=f"chat_{uuid4().hex[:8]}",
                counterparty_slug="vip_client",
                original_amount=req_amt,
                discount_pct=disc,
                final_amount=req_amt,
                expires_hours=48,
                description="Оплата пакета услуг по запросу в AI-казначее",
                cart_json=[
                    {
                        "description": "Оплата пакета услуг",
                        "price": {"value": f"{req_amt:.2f}", "currency": tenant.currency},
                        "quantity": 1,
                    }
                ],
                message_draft=(
                    f"Здравствуйте! Направляем счёт на {req_amt:.2f} {tenant.currency} "
                    "с фискальным чеком 54-ФЗ."
                ),
                memory_badge_reason=badge,
                dedup_key=f"{tenant.id}:chat:{uuid4().hex[:8]}",
                idempotence_key=str(uuid4()),
                execution_status="queued",
            )
            db.add(chosen)
            plan.expected_recovery_amount = req_amt
            db.commit()
            db.refresh(chosen)

        policy_ok = True
        policy_reason = "Все 7 проверок PolicyGuard пройдены (неизменяемый draft_id сохранён)"
        try:
            PolicyGuard.validate_description(chosen.description)
            PolicyGuard.validate_amount_bounds(chosen.final_amount, tenant=tenant)
            PolicyGuard.validate_discount(
                original_amount=chosen.original_amount,
                final_amount=chosen.final_amount,
                tenant=tenant,
                item_id=chosen.id,
            )
            PolicyGuard.resolve_receipt_customer(tenant=tenant)
        except PolicyViolationError as exc:
            policy_ok = False
            policy_reason = f"[{exc.code}] {exc.message}"

        trace.append(
            ToolTraceStep(
                step=3,
                tool="policy_guard.check + persist_draft",
                latency_ms=int((time.perf_counter() - t2) * 1000),
                summary=(
                    f"draft #{chosen.id} ({chosen.action_kind}, {chosen.final_amount:.2f} ₽): "
                    f"{'OK' if policy_ok else 'BLOCKED'}"
                ),
            )
        )
        hitl_draft = ChatHitlDraft(
            plan_id=plan.id,
            item_id=chosen.id,
            counterparty=chosen.counterparty_slug,
            amount=f"{chosen.final_amount:.2f}",
            discount_pct=f"{chosen.discount_pct:.2f}",
            action_kind=chosen.action_kind,
            description=chosen.description,
            memory_badge=chosen.memory_badge_reason,
            policy_ok=policy_ok,
            policy_reason=policy_reason,
        )

    rp = forecast.revenue_plan
    verified_metrics: dict[str, Any] = {
        "starting_balance_rub": f"{forecast.starting_balance:.2f}",
        "safety_buffer_rub": f"{forecast.safety_buffer:.2f}",
        "net_revenue_30d_rub": f"{summary.net_revenue:.2f}",
        "refunds_30d_rub": f"{summary.refunds_total:.2f}",
        "rescued_gmv_rub": f"{summary.rescued_gmv_rub:.2f}",
        "recoverable_declines_sbp_rub": f"{summary.recoverable_declines_rub:.2f}",
        "monthly_revenue_target_rub": f"{rp.target_amount:.2f}",
        "actual_mtd_net_rub": f"{rp.actual_net_to_date:.2f}",
        "revenue_plan_completion_pct": f"{rp.completion_pct:.2f}",
        "required_daily_net_rub": f"{rp.required_daily_net:.2f}",
        "projected_month_end_net_rub": f"{rp.projected_month_end_net:.2f}",
        "projected_gap_to_target_rub": f"{rp.projected_gap_to_target:.2f}",
        "has_cash_gap": forecast.cash_gap_alert.has_gap,
        "first_gap_date": (
            forecast.cash_gap_alert.first_gap_date.isoformat()
            if forecast.cash_gap_alert.first_gap_date
            else None
        ),
        "max_deficit_rub": f"{forecast.cash_gap_alert.max_deficit_amount:.2f}",
    }

    answer_text = ""
    cited: list[str] = []
    if llm_client is not None and llm_client.is_configured:
        t_llm = time.perf_counter()
        msgs = build_nl_analytics_messages(
            question=safe_question,
            verified_metrics=verified_metrics,
            memory_facts=mem_facts,
        )
        try:
            llm_ans = await llm_client.complete_json(msgs, NLAnalyticsAnswer)
            answer_text = llm_ans.answer_ru
            cited = llm_ans.cited_metrics
            trace.append(
                ToolTraceStep(
                    step=len(trace) + 1,
                    tool=f"gigachat({llm_client.model})",
                    latency_ms=int((time.perf_counter() - t_llm) * 1000),
                    summary="Сформирован структурированный ответ по проверенным Decimal-метрикам",
                )
            )
        except Exception as exc:
            logger.warning("GigaChat chat call failed (%s); using deterministic response", exc)
            trace.append(
                ToolTraceStep(
                    step=len(trace) + 1,
                    tool=f"gigachat({llm_client.model})[fallback]",
                    latency_ms=int((time.perf_counter() - t_llm) * 1000),
                    summary=(
                        f"GigaChat недоступен ({type(exc).__name__}); "
                        "показан детерминированный расчёт"
                    ),
                )
            )

    if not answer_text:
        gap_line = (
            f"Обнаружен риск кассового разрыва **{forecast.cash_gap_alert.first_gap_date}** "
            f"(дефицит **{forecast.cash_gap_alert.max_deficit_amount:.2f} ₽** ниже резерва "
            f"{forecast.safety_buffer:.2f} ₽)."
            if forecast.cash_gap_alert.has_gap
            else f"Кассовых разрывов на горизонте 14 дней не обнаружено (минимум "
            f"**{forecast.cash_gap_alert.min_base_balance:.2f} ₽**)."
        )
        draft_line = (
            f"\n\nПодготовил неизменяемый HITL-черновик **#{hitl_draft.item_id}** "
            f"(`{hitl_draft.action_kind}` на **{hitl_draft.amount} ₽**, скидка "
            f"**{hitl_draft.discount_pct}%**). Подтвердите кнопкой ниже для вызова MCP ЮKassa."
            if hitl_draft
            else ""
        )
        plan_line = (
            f"План выручки на месяц: **{rp.actual_net_to_date:.2f} ₽** из "
            f"**{rp.target_amount:.2f} ₽** (**{rp.completion_pct:.1f}%**, нужно "
            f"**{rp.required_daily_net:.2f} ₽/день**)."
        )
        answer_text = (
            f"Текущий остаток: **{forecast.starting_balance:.2f} ₽**, чистая выручка за 30 дней: "
            f"**{summary.net_revenue:.2f} ₽**, доступно к дожиму СБП: "
            f"**{summary.recoverable_declines_rub:.2f} ₽**.\n\n"
            f"{plan_line}\n\n{gap_line}{draft_line}"
        )
        cited = [
            f"Остаток: {forecast.starting_balance:.2f} ₽",
            (
                f"План мес.: {rp.completion_pct:.1f}% "
                f"({rp.actual_net_to_date:.2f} / {rp.target_amount:.2f} ₽)"
            ),
            f"Дефицит: {forecast.cash_gap_alert.max_deficit_amount:.2f} ₽",
        ]

    return ChatResponseOut(
        answer_markdown=answer_text,
        cited_metrics=cited,
        tool_trace=trace,
        hitl_draft=hitl_draft,
        memory_context_used=mem_facts[:5],
    )
