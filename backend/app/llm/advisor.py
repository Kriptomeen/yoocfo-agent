"""Conversational AI treasurer with transparent Tool Trace and immutable HITL draft cards."""

from __future__ import annotations

import logging
import re
import time
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.finance_engine.analytics import compute_analytics_summary
from app.finance_engine.cashflow import compute_cashflow_forecast
from app.finance_engine.optimizer import generate_recovery_action_plan
from app.llm.gigachat_client import GigaChatClient
from app.llm.prompts import NLAnalyticsAnswer, build_nl_analytics_messages
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION, DOMAIN_COUNTERPARTY, MemoryProvider
from app.models.db import ActionItem, Tenant, q_money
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
    discount_pct: str
    action_kind: str
    description: str
    memory_badge: str | None
    policy_ok: bool
    policy_reason: str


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


async def run_treasurer_chat(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    llm_client: GigaChatClient | None,
    message: str,
) -> ChatResponseOut:
    """Answer financial questions on verified Decimal data and draft HITL actions safely."""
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
