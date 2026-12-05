"""DAGGER Memory MCP stdio client with seamless SQLite FTS5 fallback."""

from __future__ import annotations

import asyncio
import logging
import os
import shlex
import shutil
from pathlib import Path
from typing import Any, Literal

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings
from app.memory.protocol import MemoryHit, MemoryProvider
from app.memory.sqlite_fallback import SqliteFtsMemoryProvider

logger = logging.getLogger(__name__)


def parse_dagger_neocortex_response(raw_text: str, *, default_domain: str) -> list[MemoryHit]:
    """Extract factual bullets strictly from TIER 3: NEOCORTEX KNOWLEDGE section."""
    if not raw_text or "No facts above threshold found" in raw_text:
        return []

    marker = "TIER 3: NEOCORTEX KNOWLEDGE"
    if marker not in raw_text:
        return []
    section = raw_text.split(marker, 1)[1]
    for stop in ("#### ", "### ", "---"):
        idx = section.find(f"\n{stop}")
        if idx != -1:
            section = section[:idx]

    hits: list[MemoryHit] = []
    for line in section.splitlines():
        cleaned = line.strip()
        if not cleaned or cleaned.startswith("#"):
            continue
        if cleaned.startswith(("- ", "* ", "• ")):
            cleaned = cleaned[2:].strip()
        if not cleaned or "No facts above threshold" in cleaned:
            continue
        hits.append(MemoryHit(domain=default_domain, text=cleaned, score=1.0))
    return hits


class DaggerMcpMemoryProvider:
    """MemoryProvider talking to DAGGER Memory binary over MCP stdio, with SQLite fallback."""

    def __init__(
        self,
        *,
        binary_path: str,
        args_str: str = "--mcp",
        license_path: str = "",
        fallback: SqliteFtsMemoryProvider,
        timeout_seconds: float = 15.0,
    ) -> None:
        self._binary_path = Path(binary_path) if binary_path else None
        self._args = (
            shlex.split(args_str, posix=(os.name != "nt")) if args_str else ["--mcp"]
        )
        self._license_path = Path(license_path) if license_path else None
        self._fallback = fallback
        self._timeout = timeout_seconds
        self._ws_locks: dict[str, asyncio.Lock] = {}

    @property
    def backend_name(self) -> str:
        return "dagger" if self._is_available() else "sqlite"

    def _get_lock(self, key: str) -> asyncio.Lock:
        lock = self._ws_locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._ws_locks[key] = lock
        return lock

    def _is_available(self) -> bool:
        return self._binary_path is not None and self._binary_path.is_file()

    def _ensure_tenant_workspace(self, tenant_workspace: str) -> Path:
        ws = Path(tenant_workspace).resolve()
        brain_dir = ws / ".brain"
        brain_dir.mkdir(parents=True, exist_ok=True)

        source_dirs: list[Path] = []
        if self._license_path and self._license_path.exists():
            source_dirs.append(
                self._license_path.parent if self._license_path.is_file() else self._license_path
            )
        if self._binary_path and self._binary_path.exists():
            source_dirs.append(self._binary_path.parent)

        for src_dir in source_dirs:
            for fname in ("dagger.lic", "ledger_chain.bin", "ledger_sync.json"):
                src = src_dir / fname
                dst = brain_dir / fname
                if src.is_file() and not dst.exists():
                    shutil.copy2(src, dst)
        return ws

    async def _call_dagger(self, tool_name: str, arguments: dict[str, Any]) -> str | None:
        if not self._is_available() or self._binary_path is None:
            return None
        ws_key = str(arguments.get("workspace_path", "default"))
        params = StdioServerParameters(command=str(self._binary_path), args=self._args)

        async def _invoke() -> str | None:
            async with (
                stdio_client(params) as (read, write),
                ClientSession(read, write) as session,
            ):
                await session.initialize()
                result = await session.call_tool(tool_name, arguments=arguments)
                if getattr(result, "isError", False):
                    logger.warning("DAGGER tool %s returned isError, falling back", tool_name)
                    return None
                texts: list[str] = []
                for block in getattr(result, "content", []):
                    txt = getattr(block, "text", None)
                    if txt:
                        texts.append(str(txt))
                return "\n".join(texts)

        try:
            async with self._get_lock(ws_key):
                return await asyncio.wait_for(_invoke(), timeout=self._timeout)
        except Exception as exc:
            logger.warning(
                "DAGGER stdio call %s failed (%s), using SQLite fallback", tool_name, exc
            )
            return None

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
    ) -> list[MemoryHit]:
        if self._is_available():
            ws = self._ensure_tenant_workspace(tenant_workspace)
            effective_top_k = max(top_k, 100) if mode == "audit" else top_k
            args: dict[str, Any] = {
                "query": query,
                "top_k": effective_top_k,
                "token_budget": token_budget,
                "mode": mode,
                "workspace_path": str(ws),
            }
            if domain:
                args["domain"] = domain
            if topic:
                args["topic"] = topic
            raw = await self._call_dagger("dagger_query", args)
            if raw is not None:
                parsed = parse_dagger_neocortex_response(raw, default_domain=domain or "General")
                return parsed if mode == "audit" else parsed[:top_k]
        return await self._fallback.query(
            tenant_workspace=tenant_workspace,
            query=query,
            domain=domain,
            topic=topic,
            top_k=top_k,
            token_budget=token_budget,
            mode=mode,
        )

    async def memorize(
        self,
        *,
        tenant_workspace: str,
        text: str,
        domain: str,
        topic: str | None = None,
        immediate_flush: bool = True,
    ) -> None:
        # Always mirror to SQLite fallback so judges and audit mode stay consistent
        await self._fallback.memorize(
            tenant_workspace=tenant_workspace,
            text=text,
            domain=domain,
            topic=topic,
            immediate_flush=immediate_flush,
        )
        if self._is_available():
            ws = self._ensure_tenant_workspace(tenant_workspace)
            args: dict[str, Any] = {
                "text": text,
                "domain": domain,
                "immediate_flush": immediate_flush,
                "workspace_path": str(ws),
            }
            if topic:
                args["topic"] = topic
            await self._call_dagger("dagger_memorize", args)

    async def batch_memorize(
        self,
        *,
        tenant_workspace: str,
        items: list[dict[str, str]],
        immediate_flush: bool = True,
    ) -> None:
        await self._fallback.batch_memorize(
            tenant_workspace=tenant_workspace,
            items=items,
            immediate_flush=immediate_flush,
        )
        if self._is_available():
            ws = self._ensure_tenant_workspace(tenant_workspace)
            await self._call_dagger(
                "dagger_batch_memorize",
                {"items": items, "immediate_flush": immediate_flush, "workspace_path": str(ws)},
            )

    async def forget(self, *, tenant_workspace: str, query: str) -> None:
        await self._fallback.forget(tenant_workspace=tenant_workspace, query=query)
        if self._is_available():
            ws = self._ensure_tenant_workspace(tenant_workspace)
            await self._call_dagger("dagger_forget", {"query": query, "workspace_path": str(ws)})

    async def status(self, *, tenant_workspace: str) -> dict[str, Any]:
        fb_status = await self._fallback.status(tenant_workspace=tenant_workspace)
        if not self._is_available():
            return {**fb_status, "backend": "sqlite", "dagger_available": False}
        ws = self._ensure_tenant_workspace(tenant_workspace)
        raw = await self._call_dagger("dagger_status", {"workspace_path": str(ws)})
        return {
            **fb_status,
            "backend": "dagger" if raw is not None else "sqlite",
            "dagger_available": raw is not None,
        }


def create_memory_provider(
    settings: Settings, session_factory: sessionmaker[Session]
) -> MemoryProvider:
    """Instantiate configured MemoryProvider (DAGGER with fallback, or pure SQLite FTS5)."""
    fallback = SqliteFtsMemoryProvider(session_factory)
    if settings.memory_backend.lower() == "dagger" and settings.dagger_mcp_bin:
        return DaggerMcpMemoryProvider(
            binary_path=settings.dagger_mcp_bin,
            args_str=settings.dagger_mcp_args,
            license_path=settings.dagger_license_path,
            fallback=fallback,
        )
    return fallback
