"""MemoryProvider port and canonical cognitive memory domains."""

from __future__ import annotations

from typing import Any, Literal, Protocol

from pydantic import BaseModel

DOMAIN_DDS_TAXONOMY = "DDS_Taxonomy"
DOMAIN_COUNTERPARTY = "Counterparty_Profile"
DOMAIN_CFO_CONSTITUTION = "CFO_Constitution"
DOMAIN_ACTION_EPISODES = "Action_Episodes"


class MemoryHit(BaseModel):
    """Single retrieved memory fact scoped to a tenant workspace."""

    node_id: str | None = None
    domain: str
    topic: str | None = None
    text: str
    score: float | None = None


class MemoryProvider(Protocol):
    """Port interface implemented by DAGGER Memory MCP and SQLite FTS5 fallback."""

    @property
    def backend_name(self) -> str: ...

    async def query(
        self,
        *,
        tenant_workspace: str,
        query: str,
        domain: str | None = None,
        topic: str | None = None,
        top_k: int = 5,
        token_budget: int = 1024,
        mode: Literal["auto", "audit"] = "auto",
    ) -> list[MemoryHit]: ...

    async def memorize(
        self,
        *,
        tenant_workspace: str,
        text: str,
        domain: str,
        topic: str | None = None,
        immediate_flush: bool = True,
    ) -> None: ...

    async def batch_memorize(
        self,
        *,
        tenant_workspace: str,
        items: list[dict[str, str]],
        immediate_flush: bool = True,
    ) -> None: ...

    async def forget(self, *, tenant_workspace: str, query: str) -> None: ...

    async def status(self, *, tenant_workspace: str) -> dict[str, Any]: ...
