"""SQLAlchemy 2.0 multi-tenant models and exact Decimal storage."""

from __future__ import annotations

from collections.abc import Generator
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Engine,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    create_engine,
    event,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    Session,
    mapped_column,
    relationship,
    sessionmaker,
)

CENT = Decimal("0.01")
MILLI = Decimal("0.001")


def utc_now() -> datetime:
    """Return timezone-aware UTC datetime."""
    return datetime.now(UTC)


def q_money(value: Decimal | str | int) -> Decimal:
    """Quantize any monetary input strictly to 2 decimal places (ROUND_HALF_UP)."""
    dec = value if isinstance(value, Decimal) else Decimal(str(value))
    return dec.quantize(CENT, rounding=ROUND_HALF_UP)


class ExactDecimal(TypeDecorator[Decimal]):
    """Store exact Decimal strings in SQLite/PostgreSQL with zero float precision loss."""

    impl = String(32)
    cache_ok = True

    def __init__(self, quantum: Decimal = CENT) -> None:
        super().__init__()
        self._quantum = quantum

    def process_bind_param(self, value: Decimal | str | int | None, dialect: Any) -> str | None:
        if value is None:
            return None
        dec = value if isinstance(value, Decimal) else Decimal(str(value))
        return str(dec.quantize(self._quantum, rounding=ROUND_HALF_UP))

    def process_result_value(self, value: str | None, dialect: Any) -> Decimal | None:
        if value is None:
            return None
        return Decimal(value).quantize(self._quantum, rounding=ROUND_HALF_UP)


class UTCDateTime(TypeDecorator[datetime]):
    """Store timezone-aware UTC datetimes and restore tzinfo=UTC when SQLite strips it."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)

    def process_result_value(self, value: datetime | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)


class Base(DeclarativeBase):
    """Declarative base for all YooCFO SQLAlchemy models."""


class Tenant(Base):
    """Integrator client / merchant workspace."""

    __tablename__ = "tenants"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    industry_preset: Mapped[str] = mapped_column(String(40), nullable=False, default="edtech")
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="Europe/Moscow")
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="RUB")

    # YooKassa MCP & 54-FZ receipt configuration
    encrypted_mcp_token: Mapped[str] = mapped_column(Text, nullable=False)
    mcp_url: Mapped[str] = mapped_column(
        String(160), nullable=False, default="https://mcp.yookassa.ru/hackathon"
    )
    gateway_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    send_receipts: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    tax_system_code: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    default_vat_code: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    fallback_receipt_email: Mapped[str | None] = mapped_column(String(160), nullable=True)

    # Optional REST fallback credentials (encrypted via Fernet)
    encrypted_api_shop_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_api_secret_key: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Optional BYOK GigaChat credentials (encrypted via Fernet)
    encrypted_gigachat_auth_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_gigachat_client_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    gigachat_base_url: Mapped[str] = mapped_column(
        String(160), nullable=False, default="https://api.giga.chat/"
    )
    gigachat_model: Mapped[str] = mapped_column(
        String(64), nullable=False, default="GigaChat-3-Ultra"
    )
    gigachat_scope: Mapped[str] = mapped_column(
        String(32), nullable=False, default="GIGACHAT_API_PERS"
    )
    use_own_gigachat_key: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # MCP capabilities cache
    store_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="unknown")
    mcp_capabilities_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)

    # Treasury & PolicyGuard parameters (exact Decimal)
    opening_balance: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    balance_as_of: Mapped[date] = mapped_column(
        Date, nullable=False, default=lambda: utc_now().date()
    )
    safety_buffer: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("50000.00")
    )
    monthly_revenue_target: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    max_discount_pct: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("5.00")
    )
    max_single_action_amount: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("500000.00")
    )
    require_human_approval: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    workspace_path: Mapped[str] = mapped_column(String(255), nullable=False)
    last_synced_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now, onupdate=utc_now
    )

    dds_categories: Mapped[list[DdsCategory]] = relationship(
        back_populates="tenant", cascade="all, delete-orphan"
    )
    obligations: Mapped[list[PlannedObligation]] = relationship(
        back_populates="tenant", cascade="all, delete-orphan"
    )
    counterparties: Mapped[list[Counterparty]] = relationship(
        back_populates="tenant", cascade="all, delete-orphan"
    )


class DdsCategory(Base):
    """Per-tenant cash flow taxonomy (статьи ДДС)."""

    __tablename__ = "dds_categories"
    __table_args__ = (UniqueConstraint("tenant_id", "code", name="uq_dds_tenant_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    direction: Mapped[str] = mapped_column(String(16), nullable=False, default="inflow")
    keywords_hint: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    tenant: Mapped[Tenant] = relationship(back_populates="dds_categories")


class PaymentCache(Base):
    """Cached payments synced from YooKassa MCP."""

    __tablename__ = "payments_cache"
    __table_args__ = (
        Index("idx_payments_tenant_created", "tenant_id", "created_at"),
        Index("idx_payments_tenant_status", "tenant_id", "status"),
        Index("idx_payments_tenant_counterparty", "tenant_id", "counterparty_slug"),
        Index("idx_payments_desc_hash", "tenant_id", "normalized_desc_hash"),
    )

    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    amount_value: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    amount_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="RUB")
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    normalized_desc: Mapped[str | None] = mapped_column(String(255), nullable=True)
    normalized_desc_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payment_method: Mapped[str | None] = mapped_column(String(40), nullable=True)
    payment_method_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cancellation_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    confirmation_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), nullable=False)
    dds_category_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("dds_categories.id", ondelete="SET NULL"), nullable=True
    )
    counterparty_slug: Mapped[str | None] = mapped_column(String(128), nullable=True)
    classification_confidence: Mapped[Decimal | None] = mapped_column(
        ExactDecimal(MILLI), nullable=True
    )
    classified_by: Mapped[str | None] = mapped_column(String(24), nullable=True)
    source_action_item_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    synced_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )


class RefundCache(Base):
    """Cached refunds synced from YooKassa MCP."""

    __tablename__ = "refunds_cache"
    __table_args__ = (
        Index("idx_refunds_tenant_created", "tenant_id", "created_at"),
        Index("idx_refunds_payment", "tenant_id", "payment_id"),
    )

    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    payment_id: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    amount_value: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    amount_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="RUB")
    description: Mapped[str | None] = mapped_column(String(250), nullable=True)
    refund_reason_category: Mapped[str | None] = mapped_column(String(80), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), nullable=False)
    synced_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )


class InvoiceCache(Base):
    """Tracked invoices created via MCP create_invoice and polled via get_invoice."""

    __tablename__ = "invoices_cache"
    __table_args__ = (Index("idx_invoices_tenant_status", "tenant_id", "status"),)

    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    amount_value: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    original_amount_value: Mapped[Decimal | None] = mapped_column(ExactDecimal(), nullable=True)
    amount_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="RUB")
    url: Mapped[str | None] = mapped_column(Text, nullable=True)
    description: Mapped[str | None] = mapped_column(String(128), nullable=True)
    cart_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    linked_payment_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    linked_payment_status: Mapped[str | None] = mapped_column(String(32), nullable=True)
    counterparty_slug: Mapped[str | None] = mapped_column(String(128), nullable=True)
    source_action_item_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )
    synced_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )


class PlannedObligation(Base):
    """Scheduled outflows (payroll, rent, taxes, subscriptions) for cash flow calendar."""

    __tablename__ = "planned_obligations"
    __table_args__ = (Index("idx_obligations_tenant_due", "tenant_id", "due_date", "is_paid"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    category_name: Mapped[str] = mapped_column(String(64), nullable=False)
    amount_value: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="RUB")
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    recurrence: Mapped[str] = mapped_column(String(24), nullable=False, default="once")
    is_critical: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_paid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    counterparty_slug: Mapped[str | None] = mapped_column(String(128), nullable=True)

    tenant: Mapped[Tenant] = relationship(back_populates="obligations")


class ActionPlan(Base):
    """Proactive or on-demand recovery / refund action plan awaiting HITL approval."""

    __tablename__ = "action_plans"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    plan_kind: Mapped[str] = mapped_column(
        String(24), nullable=False, default="cash_gap_recovery"
    )
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="pending_approval")
    target_gap_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    detected_deficit_amount: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    target_recovery_amount: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    expected_recovery_amount: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    llm_summary: Mapped[str] = mapped_column(Text, nullable=False)
    approved_by: Mapped[str | None] = mapped_column(String(120), nullable=True)
    approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )

    items: Mapped[list[ActionItem]] = relationship(
        back_populates="plan", cascade="all, delete-orphan"
    )


class ActionItem(Base):
    """Immutable server-persisted action draft executed only after PolicyGuard + HITL."""

    __tablename__ = "action_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    plan_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("action_plans.id", ondelete="CASCADE"), nullable=False
    )
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    selected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # create_invoice | create_payment | create_refund | recurring_charge | rest_refund
    action_kind: Mapped[str] = mapped_column(String(24), nullable=False)
    candidate_source: Mapped[str] = mapped_column(String(32), nullable=False)
    source_object_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    counterparty_slug: Mapped[str] = mapped_column(String(128), nullable=False)
    original_amount: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    discount_pct: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    final_amount: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    expires_hours: Mapped[int] = mapped_column(Integer, nullable=False, default=48)
    description: Mapped[str] = mapped_column(String(128), nullable=False)
    cart_json: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    message_draft: Mapped[str] = mapped_column(Text, nullable=False)
    memory_badge_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    dedup_key: Mapped[str] = mapped_column(String(128), nullable=False)
    idempotence_key: Mapped[str] = mapped_column(
        String(64), nullable=False, default=lambda: str(uuid4())
    )
    # queued | executing (atomic lock) | skipped | created | paid | failed
    execution_status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")
    mcp_object_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payment_link: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    plan: Mapped[ActionPlan] = relationship(back_populates="items")


class McpAuditLog(Base):
    """Sanitized JSON-RPC and integration audit trail for Live MCP Inspector."""

    __tablename__ = "mcp_audit_log"
    __table_args__ = (Index("idx_audit_tenant_created", "tenant_id", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    target: Mapped[str] = mapped_column(String(24), nullable=False)
    method_name: Mapped[str] = mapped_column(String(64), nullable=False)
    request_sanitized_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    response_summary_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    is_error: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )


class MemoryNode(Base):
    """Tenant-isolated cognitive memory records (SQLite FTS5 fallback storage)."""

    __tablename__ = "memory_nodes"
    __table_args__ = (Index("idx_memory_tenant_domain", "tenant_id", "domain"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    domain: Mapped[str] = mapped_column(String(64), nullable=False)
    topic: Mapped[str | None] = mapped_column(String(128), nullable=True)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now, onupdate=utc_now
    )


class Counterparty(Base):
    """Per-tenant directory of buyers and suppliers (including 54-FZ receipt contacts)."""

    __tablename__ = "counterparties"
    __table_args__ = (UniqueConstraint("tenant_id", "slug", name="uq_counterparty_tenant_slug"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    slug: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="buyer")
    inn: Mapped[str | None] = mapped_column(String(12), nullable=True)
    kpp: Mapped[str | None] = mapped_column(String(9), nullable=True)
    bik: Mapped[str | None] = mapped_column(String(9), nullable=True)
    bank_account: Mapped[str | None] = mapped_column(String(20), nullable=True)
    email: Mapped[str | None] = mapped_column(String(160), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    payout_method: Mapped[str] = mapped_column(String(24), nullable=False, default="bank_1c")
    default_discount_pct: Mapped[Decimal] = mapped_column(
        ExactDecimal(), nullable=False, default=Decimal("0.00")
    )
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )

    tenant: Mapped[Tenant] = relationship(back_populates="counterparties")


class IncomingBill(Base):
    """Optional P2 incoming supplier bill record."""

    __tablename__ = "incoming_bills"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    tenant_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    counterparty_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("counterparties.id", ondelete="SET NULL"), nullable=True
    )
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    bill_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    bill_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    amount_value: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    purpose: Mapped[str] = mapped_column(String(255), nullable=False)
    parsed_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    dagger_check_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    payment_channel: Mapped[str] = mapped_column(String(24), nullable=False, default="bank_1c")
    external_payout_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    obligation_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("planned_obligations.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="parsed")
    created_at: Mapped[datetime] = mapped_column(
        UTCDateTime(), nullable=False, default=utc_now
    )


def create_db_engine(database_url: str) -> Engine:
    """Create SQLAlchemy engine with SQLite foreign keys and directory auto-creation."""
    connect_args: dict[str, Any] = {}
    if database_url.startswith("sqlite"):
        connect_args["check_same_thread"] = False
        if database_url.startswith("sqlite:///") and not database_url.endswith(":memory:"):
            raw_path = database_url.removeprefix("sqlite:///")
            Path(raw_path).parent.mkdir(parents=True, exist_ok=True)

    engine = create_engine(database_url, connect_args=connect_args, future=True)

    if database_url.startswith("sqlite"):
        is_file_db = not database_url.endswith(":memory:")

        @event.listens_for(engine, "connect")
        def _configure_sqlite(dbapi_conn: Any, _connection_record: Any) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA busy_timeout=30000")
            if is_file_db:
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.close()

    return engine


def init_db(engine: Engine) -> None:
    """Create all database tables if they do not exist."""
    Base.metadata.create_all(bind=engine)


def make_session_factory(engine: Engine) -> sessionmaker[Session]:
    """Return a configured SQLAlchemy session factory."""
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def db_session_generator(factory: sessionmaker[Session]) -> Generator[Session, None, None]:
    """Yield a transactional SQLAlchemy session."""
    session = factory()
    try:
        yield session
    finally:
        session.close()
