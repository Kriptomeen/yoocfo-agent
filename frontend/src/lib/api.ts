import type {
  ActionItemOut,
  ActionPlanOut,
  AnalyticsSummary,
  ApiErrorBody,
  ApproveExecuteResult,
  ChatResponse,
  CounterpartyOut,
  DdsCategoryOut,
  ForecastOut,
  HealthOut,
  InvoiceAssistOut,
  InvoiceOut,
  McpAuditLogOut,
  MemoryRuleHit,
  ObligationOut,
  TenantOut,
  TransactionRow,
} from "./types";

const RAW_API_BASE =
  process.env.NEXT_PUBLIC_API_BASE !== undefined
    ? process.env.NEXT_PUBLIC_API_BASE
    : process.env.NODE_ENV === "development"
      ? "http://127.0.0.1:8000"
      : "";
const API_BASE = RAW_API_BASE.replace(/\/$/, "");

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  sessionToken?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers ? (options.headers as Record<string, string>) : {}),
  };
  if (sessionToken) {
    headers["X-Operator-Session"] = sessionToken;
  }
  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });
  if (resp.status === 204) {
    return undefined as unknown as T;
  }
  const text = await resp.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { detail: text };
    }
  }
  if (!resp.ok) {
    const errBody = parsed as ApiErrorBody & {
      detail?: string | ApiErrorBody | Array<{ msg?: string; loc?: unknown[] }>;
    };
    if (errBody.error) {
      throw new ApiClientError(resp.status, errBody.error.code, errBody.error.message);
    }
    if (Array.isArray(errBody.detail) && errBody.detail.length > 0) {
      const firstMsg = errBody.detail
        .map((d) => d.msg)
        .filter(Boolean)
        .join("; ");
      throw new ApiClientError(
        resp.status,
        "VALIDATION_ERROR",
        firstMsg || `Ошибка валидации (${resp.status})`
      );
    }
    if (typeof errBody.detail === "object" && !Array.isArray(errBody.detail) && errBody.detail?.error) {
      throw new ApiClientError(
        resp.status,
        errBody.detail.error.code,
        errBody.detail.error.message
      );
    }
    throw new ApiClientError(
      resp.status,
      `HTTP_${resp.status}`,
      typeof errBody.detail === "string" ? errBody.detail : `Ошибка запроса (${resp.status})`
    );
  }
  return parsed as T;
}

export const api = {
  health: () => requestJson<HealthOut>("/api/v1/health"),

  createSession: (operatorName: string, tenantId?: string) =>
    requestJson<{ operator_name: string; session_token: string }>("/api/v1/session", {
      method: "POST",
      body: JSON.stringify({ operator_name: operatorName, tenant_id: tenantId ?? null }),
    }),

  listTenants: () => requestJson<{ items: TenantOut[] }>("/api/v1/tenants"),

  probeMcp: (payload: { mcp_url: string; mcp_token: string; gateway_id?: string | null }) =>
    requestJson<{
      ok: boolean;
      store_mode: string;
      available_tools: string[];
      has_invoices: boolean;
      has_mcp_refunds: boolean;
      has_receipts: boolean;
      latency_ms: number;
    }>("/api/v1/tenants/probe-mcp", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  createTenant: (payload: Record<string, unknown>) =>
    requestJson<{ tenant: TenantOut; categories_created: number; memory_seeded_count: number }>(
      "/api/v1/tenants",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  updatePolicy: (tenantId: string, payload: Record<string, unknown>) =>
    requestJson<TenantOut>(`/api/v1/tenants/${tenantId}/policy`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  syncTenant: (tenantId: string, daysBack = 30, runLlmClassify = true) =>
    requestJson<{
      payments_fetched: number;
      refunds_fetched: number;
      invoices_refreshed: number;
      newly_classified: number;
      duration_ms: number;
    }>(`/api/v1/tenants/${tenantId}/sync`, {
      method: "POST",
      body: JSON.stringify({ days_back: daysBack, run_llm_classify: runLlmClassify }),
    }),

  getAnalyticsSummary: (tenantId: string, shiftShare = 0.3) =>
    requestJson<AnalyticsSummary>(
      `/api/v1/tenants/${tenantId}/analytics/summary?shift_share=${shiftShare}`
    ),

  getForecast: (tenantId: string, horizonDays: number, includePlanId?: string | null) => {
    const q = new URLSearchParams({ horizon_days: String(horizonDays) });
    if (includePlanId) q.set("include_action_plan_id", includePlanId);
    return requestJson<ForecastOut>(`/api/v1/tenants/${tenantId}/forecast?${q.toString()}`);
  },

  listCategories: (tenantId: string) =>
    requestJson<{ items: DdsCategoryOut[] }>(`/api/v1/tenants/${tenantId}/categories`),

  listTransactions: (tenantId: string, search = "", status = "") => {
    const q = new URLSearchParams({ limit: "100" });
    if (search) q.set("search", search);
    if (status) q.set("status", status);
    return requestJson<{ total: number; items: TransactionRow[] }>(
      `/api/v1/tenants/${tenantId}/transactions?${q.toString()}`
    );
  },

  retagPayment: (
    tenantId: string,
    paymentId: string,
    payload: { ddsCategoryId?: number | null; counterpartySlug?: string | null }
  ) =>
    requestJson<{
      updated_payment_id: string;
      retagged_similar_count: number;
      memorized_rule_text: string;
      memory_backend: string;
    }>(`/api/v1/tenants/${tenantId}/payments/${paymentId}/category`, {
      method: "PATCH",
      body: JSON.stringify({
        dds_category_id: payload.ddsCategoryId ?? null,
        counterparty_slug: payload.counterpartySlug,
        apply_to_similar: true,
      }),
    }),

  listObligations: (tenantId: string) =>
    requestJson<{ items: ObligationOut[] }>(`/api/v1/tenants/${tenantId}/obligations`),

  createObligation: (tenantId: string, payload: Record<string, unknown>) =>
    requestJson<ObligationOut>(`/api/v1/tenants/${tenantId}/obligations`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateObligation: (tenantId: string, obId: number, payload: { due_date?: string; is_paid?: boolean }) =>
    requestJson<ObligationOut>(`/api/v1/tenants/${tenantId}/obligations/${obId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteObligation: (tenantId: string, obId: number) =>
    requestJson<void>(`/api/v1/tenants/${tenantId}/obligations/${obId}`, { method: "DELETE" }),

  listActionPlans: (tenantId: string, limit = 20) =>
    requestJson<{ items: ActionPlanOut[] }>(
      `/api/v1/tenants/${tenantId}/action-plans?limit=${limit}`
    ),

  triggerCashGuard: (tenantId: string, horizonDays = 14) =>
    requestJson<{ has_gap: boolean; deficit_amount: string; plan_id: string; items_count: number }>(
      `/api/v1/tenants/${tenantId}/cash-guard/tick?horizon_days=${horizonDays}`,
      { method: "POST" }
    ),

  generateActionPlan: (tenantId: string, horizonDays = 14) =>
    requestJson<ActionPlanOut>(`/api/v1/tenants/${tenantId}/action-plans/generate`, {
      method: "POST",
      body: JSON.stringify({ horizon_days: horizonDays }),
    }),

  editActionItem: (
    tenantId: string,
    planId: string,
    itemId: number,
    payload: { selected?: boolean; discount_pct?: number; expires_hours?: number }
  ) =>
    requestJson<ActionItemOut>(
      `/api/v1/tenants/${tenantId}/action-plans/${planId}/items/${itemId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),

  approveAndExecutePlan: (tenantId: string, planId: string, sessionToken: string) =>
    requestJson<ApproveExecuteResult>(
      `/api/v1/tenants/${tenantId}/action-plans/${planId}/approve-and-execute`,
      { method: "POST", body: JSON.stringify({ confirm: true }) },
      sessionToken
    ),

  rejectActionPlan: (tenantId: string, planId: string) =>
    requestJson<{ plan_id: string; status: string }>(
      `/api/v1/tenants/${tenantId}/action-plans/${planId}/reject`,
      { method: "POST" }
    ),

  verifyPlanPayments: (tenantId: string, planId: string) =>
    requestJson<{
      newly_paid_count: number;
      recovered_amount: string;
      updated_forecast_has_gap: boolean;
      receipt_statuses: Record<string, string>;
      memory_updates: string[];
    }>(`/api/v1/tenants/${tenantId}/action-plans/${planId}/verify-payments`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  recoverSbp: (tenantId: string, sourcePaymentId: string, sessionToken: string) =>
    requestJson<{
      plan_id: string;
      mcp_object_id: string | null;
      payment_link: string | null;
      execution_status: string;
      error_message?: string | null;
      rescued_gmv_target_rub: string;
    }>(
      `/api/v1/tenants/${tenantId}/action-plans/recover-sbp`,
      { method: "POST", body: JSON.stringify({ source_payment_id: sourcePaymentId, confirm: true }) },
      sessionToken
    ),

  listInvoices: (tenantId: string) =>
    requestJson<{ items: InvoiceOut[] }>(`/api/v1/tenants/${tenantId}/invoices`),

  deliverInvoice: (
    tenantId: string,
    invoiceId: string,
    payload: { channel: "telegram" | "email"; target: string; message_text: string }
  ) =>
    requestJson<{
      delivered: boolean;
      delivery_mode?: string;
      channel: string;
      delivered_at: string;
    }>(
      `/api/v1/tenants/${tenantId}/invoices/${invoiceId}/deliver`,
      { method: "POST", body: JSON.stringify(payload) }
    ),

  refundRequest: (
    tenantId: string,
    payload: {
      payment_id: string;
      amount_value: string;
      reason: string;
      execute_now: boolean;
      confirm: boolean;
    },
    sessionToken?: string | null
  ) =>
    requestJson<Record<string, unknown>>(
      `/api/v1/tenants/${tenantId}/refund-requests`,
      { method: "POST", body: JSON.stringify(payload) },
      sessionToken
    ),

  listCounterparties: (tenantId: string) =>
    requestJson<{ items: CounterpartyOut[] }>(`/api/v1/tenants/${tenantId}/counterparties`),

  createCounterparty: (tenantId: string, payload: Record<string, unknown>) =>
    requestJson<CounterpartyOut>(`/api/v1/tenants/${tenantId}/counterparties`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listMcpLogs: (tenantId: string, limit = 40) =>
    requestJson<{ items: McpAuditLogOut[] }>(
      `/api/v1/tenants/${tenantId}/mcp-logs?limit=${limit}`
    ),

  listRules: (tenantId: string) =>
    requestJson<{ memory_backend: string; items: MemoryRuleHit[] }>(
      `/api/v1/tenants/${tenantId}/rules`
    ),

  addRule: (tenantId: string, ruleText: string) =>
    requestJson<{ memory_backend: string; items: MemoryRuleHit[] }>(
      `/api/v1/tenants/${tenantId}/rules`,
      { method: "POST", body: JSON.stringify({ rule_text: ruleText }) }
    ),

  probeGigaChat: (tenantId: string, payload: Record<string, unknown>) =>
    requestJson<{ ok: boolean; model: string; latency_ms: number; error?: string }>(
      `/api/v1/tenants/${tenantId}/gigachat/probe`,
      { method: "POST", body: JSON.stringify(payload) }
    ),

  sendChat: (tenantId: string, message: string) =>
    requestJson<ChatResponse>(`/api/v1/tenants/${tenantId}/chat`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),

  getChatInvoiceAssist: (tenantId: string, counterpartySlug: string) =>
    requestJson<InvoiceAssistOut>(
      `/api/v1/tenants/${tenantId}/chat/invoice-assist?counterparty_slug=${encodeURIComponent(counterpartySlug)}`
    ),

  createChatInvoiceDraft: (
    tenantId: string,
    payload: {
      counterparty_slug: string;
      description: string;
      amount: string;
      discount_pct?: string | null;
      expires_hours?: number;
    }
  ) =>
    requestJson<ChatResponse>(`/api/v1/tenants/${tenantId}/chat/invoice-draft`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
