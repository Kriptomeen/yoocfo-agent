"""Tenant-isolated SQLite FTS5 fallback implementation of MemoryProvider."""

from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import Any, Literal

from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.memory.protocol import MemoryHit
from app.models.db import MemoryNode, utc_now

logger = logging.getLogger(__name__)


def _tenant_id_from_workspace(tenant_workspace: str) -> str:
    """Derive deterministic tenant key from workspace path (e.g. data/tenants/<id>)."""
    cleaned = tenant_workspace.strip().rstrip("/\\")
    return Path(cleaned).name or cleaned


def _tokenize(raw: str) -> list[str]:
    return [tok.lower() for tok in re.findall(r"[0-9A-Za-zА-Яа-яЁё_]{2,}", raw)]


class SqliteFtsMemoryProvider:
    """Zero-external-dependency MemoryProvider backed by SQLAlchemy + SQLite FTS5."""

    backend_name: str = "sqlite"

    def __init__(self, session_factory: sessionmaker[Session]) -> None:
        self._session_factory = session_factory
        self._fts5_enabled = self._init_fts5()

    def _init_fts5(self) -> bool:
        try:
            with self._session_factory() as db:
                db.execute(
                    text(
                        "CREATE VIRTUAL TABLE IF NOT EXISTS memory_nodes_fts USING fts5("
                        "text, domain, topic, content='memory_nodes', content_rowid='id')"
                    )
                )
                db.commit()
            return True
        except Exception as exc:
            logger.debug("SQLite FTS5 unavailable (%s); using token search fallback", exc)
            return False

    def _sync_fts_insert(self, db: Session, node: MemoryNode) -> None:
        if not self._fts5_enabled:
            return
        try:
            db.execute(
                text(
                    "INSERT INTO memory_nodes_fts(rowid, text, domain, topic) "
                    "VALUES (:id, :text, :domain, :topic)"
                ),
                {
                    "id": node.id,
                    "text": node.text,
                    "domain": node.domain,
                    "topic": node.topic or "",
                },
            )
        except Exception as exc:
            logger.debug("FTS5 insert sync skipped for node %s: %s", node.id, exc)

    def _sync_fts_delete(self, db: Session, node: MemoryNode) -> None:
        if not self._fts5_enabled:
            return
        try:
            db.execute(
                text(
                    "INSERT INTO memory_nodes_fts(memory_nodes_fts, rowid, text, domain, topic) "
                    "VALUES ('delete', :id, :text, :domain, :topic)"
                ),
                {
                    "id": node.id,
                    "text": node.text,
                    "domain": node.domain,
                    "topic": node.topic or "",
                },
            )
        except Exception as exc:
            logger.debug("FTS5 delete sync skipped for node %s: %s", node.id, exc)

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
        tenant_id = _tenant_id_from_workspace(tenant_workspace)
        with self._session_factory() as db:
            stmt = select(MemoryNode).where(MemoryNode.tenant_id == tenant_id)
            if domain:
                stmt = stmt.where(MemoryNode.domain == domain)
            if topic:
                stmt = stmt.where(MemoryNode.topic == topic)
            stmt = stmt.order_by(MemoryNode.updated_at.desc(), MemoryNode.id.desc())
            rows = list(db.scalars(stmt).all())

        if mode == "audit":
            return [
                MemoryHit(
                    node_id=str(r.id),
                    domain=r.domain,
                    topic=r.topic,
                    text=r.text,
                    score=1.0,
                )
                for r in rows[: max(top_k, 50)]
            ]

        query_tokens = _tokenize(query)
        scored: list[tuple[float, MemoryNode]] = []
        for row in rows:
            haystack = f"{row.domain} {row.topic or ''} {row.text}".lower()
            if not query_tokens:
                scored.append((0.5, row))
                continue
            matches = sum(1 for tok in query_tokens if tok in haystack)
            if matches > 0:
                score = matches / len(query_tokens)
                scored.append((score, row))

        scored.sort(key=lambda pair: (pair[0], pair[1].id), reverse=True)
        hits: list[MemoryHit] = []
        used_chars = 0
        max_chars = max(256, token_budget * 4)
        for score, row in scored[:top_k]:
            if used_chars + len(row.text) > max_chars and hits:
                break
            hits.append(
                MemoryHit(
                    node_id=str(row.id),
                    domain=row.domain,
                    topic=row.topic,
                    text=row.text,
                    score=round(score, 4),
                )
            )
            used_chars += len(row.text)
        return hits

    async def memorize(
        self,
        *,
        tenant_workspace: str,
        text: str,
        domain: str,
        topic: str | None = None,
        immediate_flush: bool = True,
    ) -> None:
        _ = immediate_flush
        tenant_id = _tenant_id_from_workspace(tenant_workspace)
        clean_text = text.strip()
        if not clean_text:
            return
        with self._session_factory() as db:
            existing = db.scalar(
                select(MemoryNode).where(
                    MemoryNode.tenant_id == tenant_id,
                    MemoryNode.domain == domain,
                    MemoryNode.text == clean_text,
                )
            )
            if existing is not None:
                existing.updated_at = utc_now()
                if topic:
                    existing.topic = topic
                db.commit()
                return
            node = MemoryNode(
                tenant_id=tenant_id,
                domain=domain,
                topic=topic,
                text=clean_text,
            )
            db.add(node)
            db.flush()
            self._sync_fts_insert(db, node)
            db.commit()

    async def batch_memorize(
        self,
        *,
        tenant_workspace: str,
        items: list[dict[str, str]],
        immediate_flush: bool = True,
    ) -> None:
        for item in items:
            await self.memorize(
                tenant_workspace=tenant_workspace,
                text=item.get("text", ""),
                domain=item.get("domain", "Action_Episodes"),
                topic=item.get("topic"),
                immediate_flush=immediate_flush,
            )

    async def forget(self, *, tenant_workspace: str, query: str) -> None:
        tenant_id = _tenant_id_from_workspace(tenant_workspace)
        tokens = _tokenize(query)
        if not tokens:
            return
        with self._session_factory() as db:
            rows = list(
                db.scalars(select(MemoryNode).where(MemoryNode.tenant_id == tenant_id)).all()
            )
            to_delete: list[int] = []
            for row in rows:
                haystack = f"{row.domain} {row.topic or ''} {row.text}".lower()
                if all(tok in haystack for tok in tokens):
                    self._sync_fts_delete(db, row)
                    to_delete.append(row.id)
            if to_delete:
                db.execute(delete(MemoryNode).where(MemoryNode.id.in_(to_delete)))
                db.commit()

    async def status(self, *, tenant_workspace: str) -> dict[str, Any]:
        tenant_id = _tenant_id_from_workspace(tenant_workspace)
        with self._session_factory() as db:
            rows = list(
                db.scalars(select(MemoryNode).where(MemoryNode.tenant_id == tenant_id)).all()
            )
        by_domain: dict[str, int] = {}
        for row in rows:
            by_domain[row.domain] = by_domain.get(row.domain, 0) + 1
        return {
            "backend": self.backend_name,
            "fts5_enabled": self._fts5_enabled,
            "tenant_id": tenant_id,
            "total_facts": len(rows),
            "by_domain": by_domain,
        }
