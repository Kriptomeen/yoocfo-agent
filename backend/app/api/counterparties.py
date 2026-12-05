"""Per-tenant counterparties directory API (buyers, suppliers, and 54-FZ receipt contacts)."""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_tenant_or_404
from app.models.db import Counterparty, Tenant
from app.models.schemas import CounterpartyCreate, CounterpartyOut

router = APIRouter(prefix="/api/v1", tags=["counterparties"])


def _make_slug(name: str) -> str:
    tokens = re.findall(r"[A-Za-zА-Яа-яЁё0-9]+", name.lower())
    return "_".join(tokens[:4])[:120] or "counterparty"


@router.get("/tenants/{tenant_id}/counterparties")
def list_counterparties(
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[CounterpartyOut]]:
    """List tenant buyers and suppliers."""
    rows = list(
        db.scalars(
            select(Counterparty)
            .where(Counterparty.tenant_id == tenant.id)
            .order_by(Counterparty.created_at.desc())
        ).all()
    )
    return {"items": [CounterpartyOut.model_validate(r) for r in rows]}


@router.post("/tenants/{tenant_id}/counterparties", status_code=201, response_model=CounterpartyOut)
def create_counterparty(
    payload: CounterpartyCreate,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> CounterpartyOut:
    """Create a buyer or supplier profile with 54-FZ email/phone."""
    slug = (payload.slug.strip() if payload.slug else _make_slug(payload.name))[:128]
    existing = db.scalar(
        select(Counterparty).where(
            Counterparty.tenant_id == tenant.id,
            Counterparty.slug == slug,
        )
    )
    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "error": {
                    "code": "COUNTERPARTY_EXISTS",
                    "message": f"Контрагент '{slug}' уже существует.",
                    "details": {"slug": slug},
                }
            },
        )
    cp = Counterparty(
        tenant_id=tenant.id,
        slug=slug,
        name=payload.name.strip(),
        role=payload.role,
        inn=payload.inn,
        kpp=payload.kpp,
        bik=payload.bik,
        bank_account=payload.bank_account,
        email=payload.email,
        phone=payload.phone,
        payout_method=payload.payout_method,
        default_discount_pct=payload.default_discount_pct,
    )
    db.add(cp)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail={
                "error": {
                    "code": "COUNTERPARTY_EXISTS",
                    "message": f"Контрагент '{slug}' уже существует.",
                    "details": {"slug": slug},
                }
            },
        ) from exc
    db.refresh(cp)
    return CounterpartyOut.model_validate(cp)
