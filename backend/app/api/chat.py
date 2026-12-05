"""Conversational AI treasurer API endpoint with Tool Trace and HITL draft card."""

from __future__ import annotations

from decimal import Decimal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import AppContainer, get_container, get_db, get_tenant_or_404
from app.llm.advisor import (
    ChatResponseOut,
    InvoiceAssistOut,
    create_chat_invoice_draft,
    inspect_counterparty_invoice_assist,
    run_treasurer_chat,
)
from app.models.db import Tenant

router = APIRouter(prefix="/api/v1", tags=["chat"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


class ChatInvoiceDraftRequest(BaseModel):
    counterparty_slug: str = Field(min_length=1, max_length=160)
    description: str = Field(min_length=2, max_length=128)
    amount: Decimal = Field(gt=Decimal("0.00"), le=Decimal("10000000.00"))
    discount_pct: Decimal | None = Field(default=None, ge=Decimal("0.00"), le=Decimal("50.00"))
    expires_hours: int = Field(default=48, ge=1, le=719)


@router.get("/tenants/{tenant_id}/chat/invoice-assist", response_model=InvoiceAssistOut)
async def chat_invoice_assist(
    counterparty_slug: str = Query(..., min_length=1, max_length=160),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> InvoiceAssistOut:
    """Query DAGGER memory + tenant history for a counterparty's purposes and discount advice."""
    return await inspect_counterparty_invoice_assist(
        db,
        tenant=tenant,
        memory_provider=container.memory,
        counterparty_slug=counterparty_slug,
    )


@router.post("/tenants/{tenant_id}/chat/invoice-draft", response_model=ChatResponseOut)
async def chat_create_invoice_draft(
    payload: ChatInvoiceDraftRequest,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
    container: AppContainer = Depends(get_container),
) -> ChatResponseOut:
    """Create a PolicyGuard-validated HITL invoice draft directly from the chat slash-command."""
    return await create_chat_invoice_draft(
        db,
        tenant=tenant,
        memory_provider=container.memory,
        counterparty_slug=payload.counterparty_slug,
        description=payload.description,
        amount=payload.amount,
        discount_pct=payload.discount_pct,
        expires_hours=payload.expires_hours,
    )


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
