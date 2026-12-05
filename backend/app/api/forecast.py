"""3-scenario Cash Flow forecast and CashGapDetector API endpoint."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import get_db, get_tenant_or_404
from app.finance_engine.cashflow import ForecastOut, compute_cashflow_forecast
from app.models.db import Tenant

router = APIRouter(prefix="/api/v1", tags=["forecast"])


@router.get("/tenants/{tenant_id}/forecast", response_model=ForecastOut)
def get_forecast(
    horizon_days: int = Query(default=14, ge=7, le=30),
    include_action_plan_id: str | None = Query(default=None),
    as_of: date | None = Query(default=None),
    tenant: Tenant = Depends(get_tenant_or_404),
    db: Session = Depends(get_db),
) -> ForecastOut:
    """Return 3-scenario Decimal Cash Flow forecast and detected cash gaps."""
    return compute_cashflow_forecast(
        db,
        tenant=tenant,
        horizon_days=horizon_days,
        as_of=as_of,
        include_action_plan_id=include_action_plan_id,
    )
