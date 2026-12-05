"""Tests for MemoryProvider: SQLite FTS5 fallback, tenant isolation, and DAGGER parser."""

from __future__ import annotations

import pytest

from app.memory.dagger_mcp import DaggerMcpMemoryProvider, parse_dagger_neocortex_response
from app.memory.protocol import DOMAIN_CFO_CONSTITUTION, DOMAIN_DDS_TAXONOMY
from app.memory.sqlite_fallback import SqliteFtsMemoryProvider
from app.models.db import Tenant, create_db_engine, init_db, make_session_factory


def _setup_provider() -> tuple[SqliteFtsMemoryProvider, str, str]:
    engine = create_db_engine("sqlite:///:memory:")
    init_db(engine)
    factory = make_session_factory(engine)
    with factory() as db:
        t1 = Tenant(
            id="tenant-alpha",
            name="Школа Вектор",
            encrypted_mcp_token="enc1",
            workspace_path="data/tenants/tenant-alpha",
        )
        t2 = Tenant(
            id="tenant-beta",
            name="Студия Прогресс",
            encrypted_mcp_token="enc2",
            workspace_path="data/tenants/tenant-beta",
        )
        db.add_all([t1, t2])
        db.commit()
    return SqliteFtsMemoryProvider(factory), "data/tenants/tenant-alpha", "data/tenants/tenant-beta"


@pytest.mark.asyncio
async def test_sqlite_memory_memorize_query_audit_and_strict_tenant_isolation() -> None:
    provider, ws_a, ws_b = _setup_provider()

    await provider.memorize(
        tenant_workspace=ws_a,
        domain=DOMAIN_CFO_CONSTITUTION,
        topic="vip_policy",
        text="Ученикам годовых пакетов не предлагать скидку — только мягкое напоминание с 0%.",
    )
    await provider.memorize(
        tenant_workspace=ws_a,
        domain=DOMAIN_DDS_TAXONOMY,
        topic="slang",
        text="Описание 'предоплата python поток' относить к статье courses.",
    )
    await provider.memorize(
        tenant_workspace=ws_b,
        domain=DOMAIN_CFO_CONSTITUTION,
        topic="beta_rule",
        text="Секретное правило студии Прогресс — скидка до 4%.",
    )

    hits_a = await provider.query(
        tenant_workspace=ws_a,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="годовых пакетов",
        mode="auto",
    )
    assert len(hits_a) == 1
    assert "0%" in hits_a[0].text

    # Audit mode returns all CFO_Constitution rules strictly for tenant A (0 leaks from B)
    audit_a = await provider.query(
        tenant_workspace=ws_a,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="",
        mode="audit",
    )
    assert len(audit_a) == 1
    assert all("Прогресс" not in h.text for h in audit_a)

    # Tenant B cannot see Tenant A's DDS taxonomy
    hits_b_cross = await provider.query(
        tenant_workspace=ws_b,
        domain=DOMAIN_DDS_TAXONOMY,
        query="python поток",
    )
    assert hits_b_cross == []

    await provider.forget(tenant_workspace=ws_a, query="python поток")
    after_forget = await provider.query(
        tenant_workspace=ws_a,
        domain=DOMAIN_DDS_TAXONOMY,
        query="python",
    )
    assert after_forget == []


@pytest.mark.asyncio
async def test_dagger_parser_and_graceful_fallback_when_binary_missing() -> None:
    raw = (
        "### Query: VIP rules\n"
        "#### 🧠 TIER 3: NEOCORTEX KNOWLEDGE\n"
        "- VIP клиентам не давать скидку.\n"
        "- Оплата курса Python -> courses.\n"
        "#### DAGGER CONTINUUM\n"
        "- temporary echo should be ignored\n"
    )
    parsed = parse_dagger_neocortex_response(raw, default_domain=DOMAIN_CFO_CONSTITUTION)
    assert len(parsed) == 2
    assert parsed[0].text == "VIP клиентам не давать скидку."
    empty = parse_dagger_neocortex_response("No facts above threshold found", default_domain="x")
    assert empty == []

    fallback, ws_a, _ = _setup_provider()
    dagger = DaggerMcpMemoryProvider(
        binary_path="/nonexistent/dagger.exe",
        fallback=fallback,
    )
    await dagger.memorize(
        tenant_workspace=ws_a,
        domain=DOMAIN_CFO_CONSTITUTION,
        text="Fallback rule works seamlessly.",
    )
    res = await dagger.query(
        tenant_workspace=ws_a,
        domain=DOMAIN_CFO_CONSTITUTION,
        query="Fallback rule",
    )
    assert len(res) == 1
    st = await dagger.status(tenant_workspace=ws_a)
    assert st["backend"] == "sqlite"
    assert st["dagger_available"] is False
