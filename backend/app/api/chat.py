"""Conversational AI treasurer API endpoint with Tool Trace and HITL draft card."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import AppContainer, get_container, get_db, get_tenant_or_404
from app.llm.advisor import ChatResponseOut, run_treasurer_chat
from app.models.db import Tenant

router = APIRouter(prefix="/api/v1", tags=["chat"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


@router.post("/tenants/{tenant_id}/chat", response_model=ChatResponseOut)
async def chat_with_treasurer(
    payload: ChatRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> ChatResponseOut:
    """Run conversational AI treasurer with Decimal metrics, MemoryProvider, and HITL draft."""
    llm_client = container.build_llm_client(tenant)
    return await run_treasurer_chat(
        db,
        tenant=tenant,
        memory_provider=container.memory,
        llm_client=llm_client,
        message=payload.message,
    )
