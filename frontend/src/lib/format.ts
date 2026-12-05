export function formatRub(value: string | number | null | undefined): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(num)) return "0 ₽";
  return `${new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: Math.abs(num % 1) > 0.001 ? 2 : 0,
  }).format(num)} ₽`;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
  }).format(d);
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
        r.status,
        r.amount_value,
        r.payment_method ?? "",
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
  URL.revokeObjectURL(url);
}
