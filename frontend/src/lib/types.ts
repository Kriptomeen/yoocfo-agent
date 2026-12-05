export type ThemeKey = "cobalt" | "emerald" | "indigo";

export type NavTab =
  | "overview"
  | "forecast"
  | "operations"
  | "calendar"
  | "invoices"
  | "counterparties"
  | "chat"
  | "settings";

export interface ApiErrorBody {
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface HealthOut {
  status: "ok";
  memory_backend: string;
  yookassa_mcp_url: string;
}

export interface TenantOut {
  id: string;
  name: string;
  industry_preset: string;
  timezone: string;
  currency: string;
  mcp_url: string;
  gateway_id: string | null;
  send_receipts: boolean;
  tax_system_code: number;
  default_vat_code: number;
  fallback_receipt_email: string | null;
  store_mode: string;
  mcp_capabilities_json: string[];
  opening_balance: string;
  balance_as_of: string;
  safety_buffer: string;
  monthly_revenue_target: string;
  max_discount_pct: string;
  max_single_action_amount: string;
  require_human_approval: boolean;
  last_synced_at: string | null;
  created_at: string;
  masked_mcp_token: string;
}

export interface DdsCategoryOut {
  id: number;
  code: string;
  name: string;
  direction: string;
  is_default: boolean;
}

export interface CategoryBreakdown {
  category_id: number | null;
  code: string;
  name: string;
  amount: string;
  count: number;
  share_pct: string;
}

export interface MethodBreakdown {
  method: string;
  amount: string;
  count: number;
  share_pct: string;
}

export interface DailyFlowPoint {
  date: string;
  inflow: string;
  refunds: string;
  net: string;
}

export interface RecoverableDecline {
  payment_id: string;
  amount_value: string;
  cancellation_reason: string;
  description: string | null;
  counterparty_slug: string | null;
  created_at: string;
}

export interface BenchmarkMetrics {
  manual_dds_hours_per_week: string;
  automated_sync_seconds: string;
  manual_decline_reaction: string;
  agent_decline_reaction: string;
  rescued_gmv_rub: string;
  recoverable_pipeline_rub: string;
  integrator_subscription_rub: string;
}

export interface AnalyticsSummary {
  from_date: string;
  to_date: string;
  currency: string;
  gross_revenue: string;
  refunds_total: string;
  net_revenue: string;
  refund_rate_pct: string;
  conversion_rate_pct: string;
  pending_pipeline: string;
  sbp_share_pct: string;
  rescued_gmv_rub: string;
  recoverable_declines_rub: string;
  estimated_sbp_savings: string;
  by_dds_category: CategoryBreakdown[];
  by_payment_method: MethodBreakdown[];
  daily_series: DailyFlowPoint[];
  recoverable_declines: RecoverableDecline[];
  benchmark_metrics: BenchmarkMetrics;
}

export interface TriggerObligation {
  id: number;
  title: string;
  due_date: string;
  amount_value: string;
  is_critical: boolean;
}

export interface RevenuePlanProgress {
  target_amount: string;
  actual_net_to_date: string;
  completion_pct: string;
  required_daily_net: string;
  historical_daily_run_rate: string;
  projected_month_end_net: string;
  projected_gap_to_target: string;
}

export interface CashGapAlert {
  has_gap: boolean;
  first_gap_date: string | null;
  worst_gap_date: string | null;
  min_base_balance: string;
  max_deficit_amount: string;
  target_recovery_amount: string;
  trigger_obligations: TriggerObligation[];
}

export interface CashFlowPoint {
  date: string;
  opening_balance: string;
  expected_inflows: string;
  plan_inflows: string;
  pessimistic_balance: string;
  base_balance: string;
  optimistic_balance: string;
  scheduled_outflows: string;
}

export interface ForecastOut {
  as_of: string;
  horizon_days: number;
  currency: string;
  starting_balance: string;
  safety_buffer: string;
  sparse_history_fallback: boolean;
  revenue_plan: RevenuePlanProgress;
  cash_gap_alert: CashGapAlert;
  series: CashFlowPoint[];
}

export interface ObligationOut {
  id: number;
  tenant_id: string;
  title: string;
  category_name: string;
  amount_value: string;
  currency: string;
  due_date: string;
  recurrence: "once" | "weekly" | "monthly";
  is_critical: boolean;
  is_paid: boolean;
  counterparty_slug: string | null;
}

export interface TransactionRow {
  id: string;
  created_at: string;
  status: string;
  amount_value: string;
  amount_currency: string;
  description: string | null;
  payment_method: string | null;
  payment_method_id: string | null;
  cancellation_reason: string | null;
  dds_category_id: number | null;
  dds_category_name: string;
  counterparty_slug: string | null;
  classified_by: string | null;
  refunded_amount: string;
}

export interface ActionItemOut {
  id: number;
  selected: boolean;
  action_kind: string;
  candidate_source: string;
  source_object_id: string | null;
  counterparty_slug: string;
  original_amount: string;
  discount_pct: string;
  final_amount: string;
  expires_hours: number;
  description: string;
  message_draft: string;
  memory_badge_reason: string | null;
  dedup_key: string;
  idempotence_key: string;
  execution_status: string;
  mcp_object_id: string | null;
  payment_link: string | null;
  error_message: string | null;
}

export interface ActionPlanOut {
  id: string;
  tenant_id: string;
  plan_kind: string;
  status: string;
  target_gap_date: string | null;
  detected_deficit_amount: string;
  target_recovery_amount: string;
  expected_recovery_amount: string;
  llm_summary: string;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  items: ActionItemOut[];
}

export interface InvoiceOut {
  id: string;
  status: string;
  amount_value: string;
  original_amount_value: string | null;
  amount_currency: string;
  url: string | null;
  description: string | null;
  expires_at: string | null;
  linked_payment_id: string | null;
  linked_payment_status: string | null;
  counterparty_slug: string | null;
  created_at: string;
}

export interface CounterpartyOut {
  id: number;
  tenant_id: string;
  slug: string;
  name: string;
  role: string;
  inn: string | null;
  email: string | null;
  phone: string | null;
  payout_method: string;
  default_discount_pct: string;
  created_at: string;
}

export interface McpAuditLogOut {
  id: number;
  target: string;
  method_name: string;
  request_sanitized_json: Record<string, unknown>;
  response_summary_json: Record<string, unknown> | null;
  is_error: boolean;
  duration_ms: number;
  created_at: string;
}

export interface MemoryRuleHit {
  node_id: string | null;
  domain: string;
  topic: string | null;
  text: string;
  score: number | null;
}

export interface ToolTraceStep {
  step: number;
  tool: string;
  latency_ms: number;
  summary: string;
}

export interface ChatHitlDraft {
  plan_id: string;
  item_id: number;
  counterparty: string;
  amount: string;
  original_amount?: string | null;
  discount_pct: string;
  action_kind: string;
  description: string;
  memory_badge: string | null;
  policy_ok: boolean;
  policy_reason: string;
}

export interface ChatResponse {
  answer_markdown: string;
  cited_metrics: string[];
  tool_trace: ToolTraceStep[];
  hitl_draft: ChatHitlDraft | null;
  memory_context_used: string[];
}

export interface InvoiceAssistOut {
  counterparty_slug: string;
  counterparty_name: string;
  memory_backend: string;
  dagger_latency_ms: number;
  suggested_purposes: string[];
  last_amount: string | null;
  payment_discipline: "reliable" | "late_or_risky" | "new";
  paid_count: number;
  unpaid_or_canceled_count: number;
  recommended_discount_pct: string;
  max_rule_discount_pct: string;
  discount_rationale: string;
  matched_memory_facts: string[];
}

export interface ApproveExecuteResult {
  plan_status: string;
  approved_by: string;
  executed_count: number;
  failed_count: number;
  items: Array<{
    id: number;
    mcp_object_id: string | null;
    payment_link: string | null;
    execution_status: string;
    error_message: string | null;
  }>;
}
