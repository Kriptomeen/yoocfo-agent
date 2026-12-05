"""Tests for GigaChat client, PII-safe LLM DDS classification, and 1-click CFO learning."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest

from app.llm.classifier import classify_untagged_payments, retag_payment_and_memorize
from app.llm.gigachat_client import GigaChatClient
from app.memory.sqlite_fallback import SqliteFtsMemoryProvider
from app.models.db import (
    DdsCategory,
    PaymentCache,
    Tenant,
    create_db_engine,
    init_db,
    make_session_factory,
)
from app.services.sync_service import normalize_description


@pytest.mark.asyncio
async def test_dds_classifier_pii_redaction_and_cfo_one_click_learning() -> None:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    memory = SqliteFtsMemoryProvider(factory)

    captured_prompts: list[str] = []

    def giga_handler(request: httpx.Request) -> httpx.Response:
        if "oauth" in str(request.url):
            return httpx.Response(200, json={"access_token": "tok_mock_1"})
        body = json.loads(request.content.decode("utf-8"))
        captured_prompts.append(body["messages"][1]["content"])
        llm_json = json.dumps(
            {
                "items": [
                    {
                        "payment_id": "p1",
                        "dds_code": "courses",
                        "counterparty_slug": "student_smirnov",
                        "confidence": 0.94,
                        "rationale": "Оплата потока обучения",
                    }
                ]
            },
            ensure_ascii=False,
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": f"```json\n{llm_json}\n```"}}]},
        )

    giga = GigaChatClient(
        auth_key="mock_basic_key",
        transport=httpx.MockTransport(giga_handler),
    )

    with factory() as db:
        tenant = Tenant(
            id="t-cls",
            name="Школа Вектор",
            encrypted_mcp_token="enc",
            workspace_path="data/tenants/t-cls",
        )
        db.add(tenant)
        db.flush()
        cat_courses = DdsCategory(
            tenant_id=tenant.id,
            code="courses",
            name="Онлайн-курсы",
            keywords_hint="курс,поток",
        )
        cat_mentor = DdsCategory(
            tenant_id=tenant.id,
            code="mentoring",
            name="Менторство",
            keywords_hint="ментор,консульт",
        )
        cat_other = DdsCategory(
            tenant_id=tenant.id,
            code="other",
            name="Прочее",
            is_default=True,
        )
        db.add_all([cat_courses, cat_mentor, cat_other])
        db.flush()

        desc1 = "Оплата поток #12 от ivan.smirnov@mail.ru тел +7 911 555-44-33"
        nd1, nh1 = normalize_description(desc1)
        p1 = PaymentCache(
            tenant_id=tenant.id,
            id="p1",
            status="succeeded",
            amount_value=Decimal("29000.00"),
            description=desc1,
            normalized_desc=nd1,
            normalized_desc_hash=nh1,
            created_at=datetime(2026, 12, 4, 10, 0, tzinfo=UTC),
        )
        db.add(p1)
        db.commit()

        stats = await classify_untagged_payments(
            db, tenant=tenant, memory_provider=memory, llm_client=giga
        )
        assert stats.llm_classified == 1
        assert captured_prompts
        # Ensure 152-FZ PII was masked BEFORE reaching GigaChat
        assert "ivan.smirnov@mail.ru" not in captured_prompts[0]
        assert "555-44-33" not in captured_prompts[0]
        assert "&lt;EMAIL&gt;" in captured_prompts[0]
        assert "&lt;PHONE&gt;" in captured_prompts[0]

        # Now add a weird slang payment & retag it in 1 click as CFO -> mentoring
        slang1 = "Доплата за разбор 101"
        slang2 = "Доплата за разбор 205"
        ns1, hs1 = normalize_description(slang1)
        ns2, hs2 = normalize_description(slang2)
        db.add_all(
            [
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p_slang_1",
                    status="succeeded",
                    amount_value=Decimal("7500.00"),
                    description=slang1,
                    normalized_desc=ns1,
                    normalized_desc_hash=hs1,
                    created_at=datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
                ),
                PaymentCache(
                    tenant_id=tenant.id,
                    id="p_slang_2",
                    status="succeeded",
                    amount_value=Decimal("7500.00"),
                    description=slang2,
                    normalized_desc=ns2,
                    normalized_desc_hash=hs2,
                    created_at=datetime(2026, 12, 5, 11, 0, tzinfo=UTC),
                ),
            ]
        )
        db.commit()

        retag = await retag_payment_and_memorize(
            db,
            tenant=tenant,
            memory_provider=memory,
            payment_id="p_slang_1",
            dds_category_id=cat_mentor.id,
            apply_to_similar=True,
        )
        assert retag.retagged_similar_count == 1
        assert "code=mentoring" in retag.memorized_rule_text

        # Future payment with same slang is classified from cache/memory without LLM
        slang3 = "Доплата за разбор 309"
        ns3, hs3 = normalize_description(slang3)
        db.add(
            PaymentCache(
                tenant_id=tenant.id,
                id="p_slang_3",
                status="succeeded",
                amount_value=Decimal("7500.00"),
                description=slang3,
                normalized_desc=ns3,
                normalized_desc_hash=hs3,
                created_at=datetime(2026, 12, 5, 12, 0, tzinfo=UTC),
            )
        )
        db.commit()

        stats2 = await classify_untagged_payments(
            db, tenant=tenant, memory_provider=memory, llm_client=None
        )
        assert stats2.cache_hits == 1
        p3_loaded = db.get(PaymentCache, (tenant.id, "p_slang_3"))
        assert p3_loaded is not None and p3_loaded.dds_category_id == cat_mentor.id
