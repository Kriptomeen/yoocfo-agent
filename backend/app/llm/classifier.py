"""3-stage DDS description classifier backed by tenant MemoryProvider and GigaChat."""

from __future__ import annotations

import logging
import re
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.llm.gigachat_client import GigaChatClient
from app.llm.prompts import DDSClassificationBatch, build_dds_classifier_messages
from app.memory.protocol import DOMAIN_COUNTERPARTY, DOMAIN_DDS_TAXONOMY, MemoryProvider
from app.models.db import Counterparty, DdsCategory, PaymentCache, Tenant

logger = logging.getLogger(__name__)


class ClassificationStats(BaseModel):
    newly_classified: int = 0
    cache_hits: int = 0
    memory_hits_used: int = 0
    llm_classified: int = 0


class RetagResult(BaseModel):
    updated_payment_id: str
    retagged_similar_count: int
    memorized_rule_text: str
    memory_backend: str


def _slugify_counterparty(raw: str | None) -> str:
    if not raw or not raw.strip():
        return "client"
    tokens = re.findall(r"[A-Za-zА-Яа-яЁё0-9]+", raw.lower())
    return "_".join(tokens[:4])[:120] or "client"


def _match_directory_counterparty(
    description: str | None, counterparties: list[Counterparty]
) -> str | None:
    """Match a payment description against known tenant counterparties directory."""
    if not description or not counterparties:
        return None
    low = description.lower()
    for cp in counterparties:
        if cp.slug.lower() in low:
            return cp.slug
        # Match significant tokens from counterparty name (e.g. 'vip', 'python', surname)
        tokens = [
            tok
            for tok in re.findall(r"[A-Za-zА-Яа-яЁё0-9]{3,}", cp.name.lower())
            if tok not in ("ооо", "ип", "клиент", "пакет", "поток", "курс", "годовой")
        ]
        if any(tok in low for tok in tokens):
            return cp.slug
    return None


def _keyword_match_category(
    description: str | None,
    categories: list[DdsCategory],
) -> tuple[DdsCategory | None, str]:
    default_cat = next((c for c in categories if c.is_default), None)
    if not description:
        return default_cat, "default"
    low = description.lower()
    for cat in categories:
        if not cat.keywords_hint:
            continue
        for kw in cat.keywords_hint.split(","):
            token = kw.strip().lower()
            if token and token in low:
                return cat, "keyword"
    return default_cat, "default"


async def classify_untagged_payments(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    llm_client: GigaChatClient | None = None,
    run_llm: bool = True,
) -> ClassificationStats:
    """Classify unclassified payments via hash cache -> MemoryProvider -> GigaChat -> keywords."""
    categories = list(
        db.scalars(select(DdsCategory).where(DdsCategory.tenant_id == tenant.id)).all()
    )
    if not categories:
        return ClassificationStats()

    cat_by_code = {c.code: c for c in categories}
    default_cat = next((c for c in categories if c.is_default), categories[0])
    known_cps = list(
        db.scalars(select(Counterparty).where(Counterparty.tenant_id == tenant.id)).all()
    )

    # Build lookup of already-classified normalized_desc_hash values for zero-cost reuse
    classified_rows = list(
        db.scalars(
            select(PaymentCache).where(
                PaymentCache.tenant_id == tenant.id,
                PaymentCache.dds_category_id.is_not(None),
                PaymentCache.normalized_desc_hash.is_not(None),
            )
        ).all()
    )
    hash_to_cat: dict[str, tuple[int, str | None]] = {}
    for row in classified_rows:
        if row.normalized_desc_hash and row.dds_category_id is not None:
            hash_to_cat[row.normalized_desc_hash] = (row.dds_category_id, row.counterparty_slug)

    untagged = list(
        db.scalars(
            select(PaymentCache).where(
                PaymentCache.tenant_id == tenant.id,
                PaymentCache.dds_category_id.is_(None),
            )
        ).all()
    )
    if not untagged:
        if known_cps:
            known_slugs = {cp.slug for cp in known_cps}
            changed = False
            for row in classified_rows:
                if row.classified_by == "manual_cfo" or row.counterparty_slug in known_slugs:
                    continue
                dir_cp = _match_directory_counterparty(row.description, known_cps)
                if dir_cp:
                    row.counterparty_slug = dir_cp
                    changed = True
            if changed:
                db.commit()
        return ClassificationStats()

    stats = ClassificationStats()
    pending_for_llm: list[PaymentCache] = []

    # Load tenant DDS taxonomy rules from MemoryProvider (audit mode = all tenant rules)
    mem_hits = await memory_provider.query(
        tenant_workspace=tenant.workspace_path,
        query="",
        domain=DOMAIN_DDS_TAXONOMY,
        mode="audit",
    )
    memory_rule_texts = [h.text for h in mem_hits]

    for p in untagged:
        # Stage 1: Exact normalized hash cache
        if p.normalized_desc_hash and p.normalized_desc_hash in hash_to_cat:
            cat_id, cp_slug = hash_to_cat[p.normalized_desc_hash]
            p.dds_category_id = cat_id
            p.counterparty_slug = p.counterparty_slug or cp_slug
            p.classification_confidence = Decimal("0.980")
            p.classified_by = "cache_rule"
            stats.cache_hits += 1
            stats.newly_classified += 1
            continue

        # Stage 2: Direct match against memorized CFO rules in MemoryProvider
        matched_mem_cat: DdsCategory | None = None
        if p.normalized_desc:
            quoted_pattern = f"'{p.normalized_desc}'"
            for rule in memory_rule_texts:
                if quoted_pattern in rule.lower():
                    for code, c_obj in cat_by_code.items():
                        if f"(code={code})" in rule or f"code={code}" in rule:
                            matched_mem_cat = c_obj
                            break
                if matched_mem_cat is not None:
                    break
        if matched_mem_cat is not None:
            p.dds_category_id = matched_mem_cat.id
            p.classification_confidence = Decimal("0.970")
            p.classified_by = "llm_memory"
            stats.memory_hits_used += 1
            stats.newly_classified += 1
            continue

        pending_for_llm.append(p)

    # Stage 3: Chunked batch LLM classification via GigaChat (batches of 25)
    still_untagged: list[PaymentCache] = []
    if pending_for_llm and run_llm and llm_client is not None and llm_client.is_configured:
        cat_specs = [
            {"code": c.code, "name": c.name, "keywords": c.keywords_hint or ""}
            for c in categories
        ]
        batch_size = 25
        for start_idx in range(0, len(pending_for_llm), batch_size):
            chunk = pending_for_llm[start_idx : start_idx + batch_size]
            batch_input = [
                {
                    "payment_id": p.id,
                    "amount": f"{p.amount_value:.2f}",
                    "description": p.description or "",
                }
                for p in chunk
            ]
            messages = build_dds_classifier_messages(
                categories=cat_specs,
                memory_rules=memory_rule_texts,
                payments=batch_input,
            )
            try:
                batch_res = await llm_client.complete_json(messages, DDSClassificationBatch)
                by_id = {item.payment_id: item for item in batch_res.items}
                for p in chunk:
                    advice = by_id.get(p.id)
                    if advice and advice.dds_code in cat_by_code:
                        p.dds_category_id = cat_by_code[advice.dds_code].id
                        p.counterparty_slug = p.counterparty_slug or _slugify_counterparty(
                            advice.counterparty_slug
                        )
                        p.classification_confidence = Decimal(f"{advice.confidence:.3f}")
                        p.classified_by = "llm_memory"
                        stats.llm_classified += 1
                        stats.newly_classified += 1
                    else:
                        still_untagged.append(p)
            except Exception as exc:
                logger.warning("LLM DDS classification chunk failed (%s); falling back", exc)
                still_untagged.extend(chunk)
    else:
        still_untagged = pending_for_llm

    # Stage 4: Deterministic keyword / default fallback
    for p in still_untagged:
        matched_cat, kind = _keyword_match_category(p.description, categories)
        chosen = matched_cat or default_cat
        p.dds_category_id = chosen.id
        dir_cp = _match_directory_counterparty(p.description, known_cps)
        p.counterparty_slug = p.counterparty_slug or dir_cp or _slugify_counterparty(p.description)
        p.classification_confidence = Decimal("0.800" if kind == "keyword" else "0.500")
        p.classified_by = "cache_rule"
        stats.newly_classified += 1

    # Also attach known directory counterparties to payments that still hold auto-generated slugs
    if known_cps:
        known_slugs = {cp.slug for cp in known_cps}
        for p in untagged:
            if p.counterparty_slug not in known_slugs:
                dir_cp = _match_directory_counterparty(p.description, known_cps)
                if dir_cp:
                    p.counterparty_slug = dir_cp

    db.commit()
    return stats


async def retag_payment_and_memorize(
    db: Session,
    *,
    tenant: Tenant,
    memory_provider: MemoryProvider,
    payment_id: str,
    dds_category_id: int | None = None,
    apply_to_similar: bool = True,
    counterparty_slug: str | None = None,
) -> RetagResult:
    """1-click CFO manual retag (DDS category and/or counterparty) with permanent learning."""
    payment = db.get(PaymentCache, (tenant.id, payment_id))
    if payment is None:
        raise ValueError(f"Payment {payment_id} not found for tenant {tenant.id}.")

    category: DdsCategory | None = None
    if dds_category_id is not None:
        category = db.scalar(
            select(DdsCategory).where(
                DdsCategory.id == dds_category_id,
                DdsCategory.tenant_id == tenant.id,
            )
        )
        if category is None:
            raise ValueError(f"DDS category {dds_category_id} not found for tenant {tenant.id}.")
        payment.dds_category_id = category.id
        payment.classified_by = "manual_cfo"
        payment.classification_confidence = Decimal("1.000")

    clean_cp = counterparty_slug.strip()[:128] if counterparty_slug is not None else None
    if clean_cp is not None:
        payment.counterparty_slug = clean_cp or None

    retagged_similar = 0
    if apply_to_similar and payment.normalized_desc_hash:
        similar = list(
            db.scalars(
                select(PaymentCache).where(
                    PaymentCache.tenant_id == tenant.id,
                    PaymentCache.normalized_desc_hash == payment.normalized_desc_hash,
                    PaymentCache.id != payment.id,
                )
            ).all()
        )
        for sp in similar:
            if category is not None:
                sp.dds_category_id = category.id
                sp.classified_by = "manual_cfo"
                sp.classification_confidence = Decimal("1.000")
            if clean_cp is not None:
                sp.counterparty_slug = clean_cp or None
            retagged_similar += 1

    pattern = payment.normalized_desc or (payment.description or payment.id).lower()
    if category is not None:
        rule_text = (
            f"Правило CFO (ДДС): платежи с шаблоном '{pattern}' относить к статье "
            f"'{category.name}' (code={category.code})."
        )
        await memory_provider.memorize(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_DDS_TAXONOMY,
            topic=category.code,
            text=rule_text,
            immediate_flush=True,
        )
    elif clean_cp:
        rule_text = (
            f"Контрагент '{clean_cp}' привязан к операциям с шаблоном '{pattern}'."
        )
        await memory_provider.memorize(
            tenant_workspace=tenant.workspace_path,
            domain=DOMAIN_COUNTERPARTY,
            topic=clean_cp,
            text=rule_text,
            immediate_flush=True,
        )
    else:
        rule_text = "Привязка контрагента очищена."
    db.commit()

    return RetagResult(
        updated_payment_id=payment.id,
        retagged_similar_count=retagged_similar,
        memorized_rule_text=rule_text,
        memory_backend=memory_provider.backend_name,
    )
