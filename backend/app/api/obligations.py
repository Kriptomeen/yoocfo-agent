"""Planned obligations calendar CRUD with PolicyGuard protection on critical outflows."""

from __future__ import annotations

import calendar
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_tenant_or_404
from app.models.db import PlannedObligation, Tenant
from app.models.schemas import ObligationCreate, ObligationOut, ObligationUpdate
from app.security.policy_guard import PolicyGuard

router = APIRouter(prefix="/api/v1", tags=["obligations"])


def _next_cycle_date(cur: date, recurrence: str) -> date:
    if recurrence == "weekly":
        return cur + timedelta(days=7)
    if recurrence == "monthly":
        next_m = cur.month + 1
        next_y = cur.year
        if next_m > 12:
            next_m = 1
            next_y += 1
        last_day = calendar.monthrange(next_y, next_m)[1]
        return date(next_y, next_m, min(cur.day, last_day))
    return cur


@router.get("/tenants/{tenant_id}/obligations")
def list_obligations(
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> dict[str, list[ObligationOut]]:
    """List scheduled obligations ordered by due_date."""
    rows = list(
        db.scalars(
            select(PlannedObligation)
            .where(PlannedObligation.tenant_id == tenant.id)
            .order_by(PlannedObligation.due_date.asc(), PlannedObligation.id.asc())
        ).all()
    )
    return {"items": [ObligationOut.model_validate(r) for r in rows]}


@router.post("/tenants/{tenant_id}/obligations", status_code=201, response_model=ObligationOut)
def create_obligation(
    payload: ObligationCreate,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> ObligationOut:
    """Create a planned outflow (payroll, rent, taxes, services)."""
    ob = PlannedObligation(
        tenant_id=tenant.id,
        title=payload.title.strip(),
        category_name=payload.category_name.strip(),
        amount_value=payload.amount_value,
        currency=payload.currency.upper(),
        due_date=payload.due_date,
        recurrence=payload.recurrence,
        is_critical=payload.is_critical,
        counterparty_slug=payload.counterparty_slug,
    )
    db.add(ob)
    db.commit()
    db.refresh(ob)
    return ObligationOut.model_validate(ob)


@router.patch("/tenants/{tenant_id}/obligations/{obligation_id}", response_model=ObligationOut)
def update_obligation(
    obligation_id: int,
    payload: ObligationUpdate,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> ObligationOut:
    """Reschedule a flexible obligation or mark an obligation as paid."""
    ob = db.scalar(
        select(PlannedObligation).where(
            PlannedObligation.id == obligation_id,
            PlannedObligation.tenant_id == tenant.id,
        )
    )
    if ob is None:
        raise HTTPException(
            status_code=404,
            detail={
                "error": {
                    "code": "OBLIGATION_NOT_FOUND",
                    "message": f"Обязательство #{obligation_id} не найдено.",
                    "details": {"obligation_id": obligation_id},
                }
            },
        )

    if payload.due_date is not None:
        PolicyGuard.validate_obligation_shift(ob, payload.due_date)
        ob.due_date = payload.due_date
    if payload.is_paid is not None:
        if payload.is_paid and not ob.is_paid and ob.recurrence in ("weekly", "monthly"):
            # Record current cycle as a settled 'once' obligation and advance recurring rule
            db.add(
                PlannedObligation(
                    tenant_id=ob.tenant_id,
                    title=ob.title,
                    category_name=ob.category_name,
                    amount_value=ob.amount_value,
                    currency=ob.currency,
                    due_date=ob.due_date,
                    recurrence="once",
                    is_critical=ob.is_critical,
                    is_paid=True,
                    counterparty_slug=ob.counterparty_slug,
                )
            )
            ob.due_date = _next_cycle_date(ob.due_date, ob.recurrence)
            ob.is_paid = False
        else:
            ob.is_paid = payload.is_paid

    db.commit()
    db.refresh(ob)
    return ObligationOut.model_validate(ob)


@router.delete("/tenants/{tenant_id}/obligations/{obligation_id}", status_code=204)
def delete_obligation(
    obligation_id: int,
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> None:
    """Delete an obligation from the tenant's payment calendar."""
    ob = db.scalar(
        select(PlannedObligation).where(
            PlannedObligation.id == obligation_id,
            PlannedObligation.tenant_id == tenant.id,
        )
    )
    if ob is None:
        raise HTTPException(status_code=404, detail="Obligation not found")
    PolicyGuard.validate_obligation_delete(ob)
    db.delete(ob)
    db.commit()
