export function formatRub(value: string | number | null | undefined, roundWhole = false): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(num)) return "0 ₽";
  const hasCents = !roundWhole && Math.abs(num % 1) > 0.001;
  return `${new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  }).format(roundWhole ? Math.round(num) : num)} ₽`;
}

export function formatPct(value: string | number | null | undefined): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(num)) return "0%";
  const isWhole = Math.abs(num % 1) < 0.005;
  return `${new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: isWhole ? 0 : 1,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(num)}%`;
}

function parseDateSafe(iso: string): { date: Date; isDateOnly: boolean } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m) {
    return {
      date: new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))),
      isDateOnly: true,
    };
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return { date: d, isDateOnly: false };
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = parseDateSafe(iso);
  if (!parsed) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
    ...(parsed.isDateOnly ? { timeZone: "UTC" } : {}),
  }).format(parsed.date);
}

export function formatFullDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = parseDateSafe(iso);
  if (!parsed) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(parsed.isDateOnly ? { timeZone: "UTC" } : {}),
  }).format(parsed.date);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function toNumber(val: string | number | null | undefined): number {
  const n = typeof val === "number" ? val : Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function formatPaymentStatus(status: string): string {
  switch (status) {
    case "succeeded":
      return "Оплачен";
    case "pending":
      return "Ожидает оплаты";
    case "waiting_for_capture":
      return "Ожидает списания";
    case "canceled":
      return "Отменён";
    default:
      return status;
  }
}

export function formatPlanStatus(status: string): string {
  switch (status) {
    case "draft_auto":
      return "Черновик плана";
    case "pending_approval":
      return "Ждёт одобрения";
    case "approved":
      return "Одобрен";
    case "executed":
      return "Исполнен";
    case "partially_executed":
      return "Частично исполнен";
    case "failed":
      return "Ошибка";
    case "closed":
      return "Закрыт";
    default:
      return status;
  }
}

export function formatExecutionStatus(status: string): string {
  switch (status) {
    case "queued":
      return "Готов к отправке";
    case "executing":
      return "Выполняется";
    case "created":
      return "Ссылка создана";
    case "paid":
      return "Оплачен";
    case "failed":
      return "Ошибка";
    case "skipped":
      return "Пропущен";
    default:
      return status;
  }
}

export function formatActionKind(kind: string): string {
  switch (kind) {
    case "create_invoice":
      return "Счёт ЮKassa";
    case "create_payment":
      return "Ссылка СБП";
    case "create_refund":
      return "Возврат";
    default:
      return kind;
  }
}

export function formatRecurrence(rec: string): string {
  switch (rec) {
    case "once":
      return "Разовый";
    case "weekly":
      return "Еженедельно";
    case "monthly":
      return "Ежемесячно";
    default:
      return rec;
  }
}

export function formatCounterpartyRole(role: string): string {
  switch (role) {
    case "buyer":
      return "Покупатель";
    case "supplier":
      return "Поставщик";
    case "both":
      return "Клиент / Поставщик";
    default:
      return role;
  }
}

export function formatPaymentMethod(method: string | null | undefined): string {
  switch (method) {
    case "bank_card":
      return "Банковская карта";
    case "sbp":
      return "СБП";
    case "yoo_money":
      return "ЮMoney";
    case "sberbank":
      return "SberPay";
    case "tinkoff_bank":
      return "T-Pay";
    default:
      return "ЮKassa";
  }
}

export function formatCancelReason(reason: string | null | undefined): string {
  if (!reason) return "";
  switch (reason) {
    case "3d_secure_failed":
      return "Сбой 3-D Secure";
    case "card_expired":
      return "Истёк срок карты";
    case "insufficient_funds":
      return "Недостаточно средств";
    case "expired_on_confirmation":
      return "Истёк срок оплаты";
    case "issuer_unavailable":
      return "Банк недоступен";
    case "call_issuer":
      return "Отклонено банком";
    case "general_decline":
      return "Отказ банка";
    case "mcp_uncompleted_payment":
      return "Незавершённая оплата (отказ / таймаут)";
    default:
      return reason;
  }
}

/**
 * Humanize raw backend amounts ("243000.00 RUB" / "265000.00 ₽") and ISO dates ("2026-12-10")
 * in agent summaries and AI chat responses for consistent Russian financial typography.
 */
export function humanizeFinancialText(text: string): string {
  let out = text.replace(
    /(\d{1,3}(?:[\s\u00A0]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:RUB|₽)/g,
    (_m, intPart: string, fracPart: string | undefined) => {
      const normalized = intPart.replace(/[\s\u00A0]/g, "") + (fracPart ? `.${fracPart}` : "");
      return formatRub(normalized);
    }
  );
  out = out.replace(/\b(20\d{2}-\d{2}-\d{2})\b/g, (_m, isoDate: string) =>
    formatFullDate(isoDate)
  );
  return out;
}

/**
 * Replace any leftover internal codes (e.g. mcp_uncompleted_payment, 3d_secure_failed,
 * Payment Recovery) in agent cards with clean Russian business language.
 */
export function humanizeAgentText(text: string): string {
  let out = humanizeFinancialText(text);
  const replacements: Array<[RegExp, string]> = [
    [/Payment Recovery \(СБП\):?/gi, "Дожим через СБП:"],
    [/\(повтор после mcp_uncompleted_payment\)/gi, "(повтор после сбоя оплаты)"],
    [/\(mcp_uncompleted_payment\)/gi, "(оплата картой не завершилась)"],
    [/mcp_uncompleted_payment/gi, "оплата картой не завершилась"],
    [/3d_secure_failed/gi, "сбой 3-D Secure"],
    [/card_expired/gi, "истёк срок карты"],
    [/issuer_unavailable/gi, "банк временно недоступен"],
    [/call_issuer/gi, "отклонено банком"],
    [/general_decline/gi, "отказ банка"],
    [/\s*\((?:sqlite|dagger)\)/gi, ""],
  ];
  for (const [pattern, target] of replacements) {
    out = out.replace(pattern, target);
  }
  return out;
}

export function formatCounterpartyDisplay(
  slug: string | null | undefined,
  counterparties: Array<{ slug: string; name: string }>
): string {
  if (!slug) return "Клиент ЮKassa";
  const found = counterparties.find((c) => c.slug === slug);
  if (found) return found.name;
  const presets: Record<string, string> = {
    vip_client: "VIP-клиент",
    client_invoice: "Клиент по счёту",
    client: "Клиент ЮKassa",
  };
  if (presets[slug]) return presets[slug];
  return slug.replace(/_/g, " ");
}

export function exportTransactionsCsv(
  rows: Array<{
    id: string;
    created_at: string;
    status: string;
    amount_value: string;
    payment_method: string | null;
    dds_category_name: string;
    description: string | null;
  }>,
  filename: string
): void {
  const header = ["ID", "Дата", "Статус", "Сумма", "Метод", "Статья ДДС", "Описание"];
  const escape = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const lines = [
    header.join(";"),
    ...rows.map((r) =>
      [
        r.id,
        r.created_at,
        formatPaymentStatus(r.status),
        r.amount_value,
        formatPaymentMethod(r.payment_method),
        r.dds_category_name,
        r.description ?? "",
      ]
        .map((c) => escape(String(c)))
        .join(";")
    ),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type InvoiceLifecycle = "active" | "paid" | "expired" | "canceled";

export function getInvoiceLifecycle(
  inv: {
    status: string;
    linked_payment_status?: string | null;
    expires_at?: string | null;
  },
  nowMs: number = Date.now()
): InvoiceLifecycle {
  if (inv.status === "succeeded" || inv.linked_payment_status === "succeeded") {
    return "paid";
  }
  if (inv.status === "canceled") {
    return "canceled";
  }
  if (inv.expires_at) {
    const expMs = Date.parse(inv.expires_at);
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      return "expired";
    }
  }
  return "active";
}

export function isInvoiceArchived(
  inv: {
    status: string;
    linked_payment_status?: string | null;
    expires_at?: string | null;
  },
  nowMs: number = Date.now()
): boolean {
  return getInvoiceLifecycle(inv, nowMs) !== "active";
}

export function formatInvoiceTimeLeft(
  expiresAt: string | null | undefined,
  nowMs: number = Date.now()
): string | null {
  if (!expiresAt) return null;
  const expMs = Date.parse(expiresAt);
  if (Number.isNaN(expMs)) return null;
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return "Срок оплаты истёк";
  const totalMins = Math.floor(diffMs / 60_000);
  if (totalMins < 60) {
    return `осталось ${Math.max(1, totalMins)} мин`;
  }
  const hours = Math.floor(totalMins / 60);
  if (hours < 48) {
    return `осталось ${hours} ч`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `осталось ${days} д ${remHours} ч` : `осталось ${days} д`;
}
