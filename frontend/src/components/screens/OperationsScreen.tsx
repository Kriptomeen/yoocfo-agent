"use client";

import React, { useMemo, useState } from "react";
import { RotateCcw, Search, ShieldCheck, X } from "lucide-react";
import {
  formatCancelReason,
  formatDateTime,
  formatPaymentMethod,
  formatPaymentStatus,
  formatRub,
  toNumber,
} from "@/lib/format";
import type { CounterpartyOut, DdsCategoryOut, TransactionRow } from "@/lib/types";

interface OperationsScreenProps {
  transactions: TransactionRow[];
  categories: DdsCategoryOut[];
  counterparties: CounterpartyOut[];
  onRetagPayment: (paymentId: string, ddsCategoryId: number) => Promise<void>;
  onAssignCounterparty: (paymentId: string, counterpartySlug: string) => Promise<void>;
  onPreviewRefund: (
    paymentId: string,
    amount: string,
    reason: string
  ) => Promise<Record<string, unknown> | null>;
  onExecuteRefund: (
    paymentId: string,
    amount: string,
    reason: string
  ) => Promise<Record<string, unknown> | null>;
  busyAction: boolean;
}

export function OperationsScreen({
  transactions,
  categories,
  counterparties,
  onRetagPayment,
  onAssignCounterparty,
  onPreviewRefund,
  onExecuteRefund,
  busyAction,
}: OperationsScreenProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [refundOpen, setRefundOpen] = useState(false);

  const succeededPayments = useMemo(
    () => transactions.filter((t) => t.status === "succeeded"),
    [transactions]
  );

  const [selectedPayId, setSelectedPayId] = useState<string>("");
  const [refundAmount, setRefundAmount] = useState<string>("1000");
  const [refundReason, setRefundReason] = useState<string>("Возврат по заявлению клиента");
  const [refundPreview, setRefundPreview] = useState<Record<string, unknown> | null>(null);
  const [refundResult, setRefundResult] = useState<Record<string, unknown> | null>(null);

  const activePayId = selectedPayId || succeededPayments[0]?.id || "";
  const activePay = succeededPayments.find((p) => p.id === activePayId) ?? null;

  const cpBySlug = useMemo(() => {
    const map = new Map<string, CounterpartyOut>();
    for (const cp of counterparties) map.set(cp.slug, cp);
    return map;
  }, [counterparties]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (!q) return true;
      const cpName = tx.counterparty_slug
        ? (cpBySlug.get(tx.counterparty_slug)?.name ?? tx.counterparty_slug)
        : "";
      return (
        (tx.description ?? "").toLowerCase().includes(q) ||
        tx.id.toLowerCase().includes(q) ||
        tx.amount_value.includes(q) ||
        tx.dds_category_name.toLowerCase().includes(q) ||
        cpName.toLowerCase().includes(q)
      );
    });
  }, [transactions, search, statusFilter, cpBySlug]);

  const paidNum = toNumber(activePay?.amount_value);
  const refundedNum = toNumber(activePay?.refunded_amount);
  const availNum = Math.max(0, paidNum - refundedNum);

  const openRefundModalFor = (paymentId?: string) => {
    if (paymentId) {
      setSelectedPayId(paymentId);
      const target = succeededPayments.find((p) => p.id === paymentId);
      if (target) {
        const avail = Math.max(0, toNumber(target.amount_value) - toNumber(target.refunded_amount));
        setRefundAmount(String(Math.min(1000, Math.round(avail)) || Math.round(avail)));
      }
    }
    setRefundPreview(null);
    setRefundResult(null);
    setRefundOpen(true);
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePayId) return;
    setRefundResult(null);
    const res = await onPreviewRefund(activePayId, refundAmount, refundReason);
    if (res) setRefundPreview(res);
  };

  const handleExecute = async () => {
    if (!activePayId) return;
    const res = await onExecuteRefund(activePayId, refundAmount, refundReason);
    if (res) {
      setRefundResult(res);
      setRefundPreview(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Full-Width Ledger Table (Stripe/Mercury density — zero cramped columns) */}
      <div className="card-surface p-5 min-w-0 flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search
              aria-hidden="true"
              className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2"
            />
            <input
              type="text"
              aria-label="Поиск операций"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по описанию, контрагенту, сумме или ID..."
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 text-xs text-slate-900 placeholder:text-slate-500 ui-input"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-xs">
              {[
                { id: "all", label: "Все" },
                { id: "succeeded", label: "Оплачены" },
                { id: "canceled", label: "Отмены" },
                { id: "pending", label: "Ожидают" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-3 py-1 rounded-md font-medium transition ${
                    statusFilter === tab.id
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={succeededPayments.length === 0}
              onClick={() => openRefundModalFor()}
              className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 disabled:opacity-45 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              Возврат 54-ФЗ
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600 font-semibold">
                <th className="py-2.5 pr-4">Операция и дата</th>
                <th className="py-2.5 px-3">Контрагент</th>
                <th className="py-2.5 px-3">Статья ДДС</th>
                <th className="py-2.5 px-3">Статус</th>
                <th className="py-2.5 pl-3 text-right">Сумма</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-500">
                    Операций по выбранному фильтру не найдено
                  </td>
                </tr>
              ) : (
                filtered.map((tx) => {
                  const linkedCp = tx.counterparty_slug
                    ? cpBySlug.get(tx.counterparty_slug)
                    : undefined;
                  const displayTitle =
                    tx.description?.trim() || `Платёж по счёту ЮKassa #${tx.id.slice(0, 8)}`;
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 pr-4 min-w-[240px] max-w-[340px]">
                        <div className="font-semibold text-slate-900 leading-snug line-clamp-2">
                          {displayTitle}
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                          {formatDateTime(tx.created_at)} · {formatPaymentMethod(tx.payment_method)}
                          {tx.cancellation_reason
                            ? ` · ${formatCancelReason(tx.cancellation_reason)}`
                            : ""}
                        </div>
                      </td>
                      <td className="py-3 px-3 w-[225px]">
                        <select
                          aria-label="Контрагент"
                          value={linkedCp ? linkedCp.slug : ""}
                          onChange={(e) => void onAssignCounterparty(tx.id, e.target.value)}
                          className="h-9 w-full rounded-lg border border-slate-300 pl-2.5 text-xs text-slate-800 ui-select"
                        >
                          <option value="">
                            {tx.counterparty_slug && !linkedCp
                              ? `Авто: ${tx.counterparty_slug.slice(0, 16)}`
                              : "Не привязан"}
                          </option>
                          {counterparties.map((cp) => (
                            <option key={cp.id} value={cp.slug}>
                              {cp.name}
                            </option>
                          ))}
                        </select>
                        {linkedCp && (linkedCp.email || linkedCp.phone) && (
                          <div className="text-[11px] text-emerald-800 font-medium mt-1 truncate">
                            54-ФЗ: {linkedCp.email || linkedCp.phone}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 w-[195px]">
                        <select
                          aria-label="Статья ДДС"
                          value={tx.dds_category_id ?? ""}
                          onChange={(e) => {
                            const cid = Number(e.target.value);
                            if (cid > 0) void onRetagPayment(tx.id, cid);
                          }}
                          className="h-9 w-full rounded-lg border border-slate-300 pl-2.5 text-xs text-slate-800 ui-select"
                        >
                          <option value="">Без категории</option>
                          {categories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            tx.status === "succeeded"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200/80"
                              : tx.status === "canceled"
                                ? "bg-rose-50 text-rose-800 border-rose-200/80"
                                : "bg-amber-50 text-amber-800 border-amber-200/80"
                          }`}
                        >
                          {formatPaymentStatus(tx.status)}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <div className="font-bold text-slate-900 tabular-nums">
                          {formatRub(tx.amount_value)}
                        </div>
                        {tx.status === "succeeded" && (
                          <button
                            type="button"
                            onClick={() => openRefundModalFor(tx.id)}
                            className="mt-1 text-[11px] font-medium text-slate-600 hover:text-rose-700 inline-flex items-center gap-1 transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Возврат
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Refund + 54-FZ HITL Modal */}
      {refundOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handlePreview(e)}
            className="card-surface w-full max-w-md p-5 flex flex-col gap-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <RotateCcw className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
                <h3 className="font-display font-bold text-sm text-slate-900">
                  Возврат средств (54-ФЗ · HITL)
                </h3>
              </div>
              <button
                type="button"
                aria-label="Закрыть окно возврата"
                onClick={() => setRefundOpen(false)}
                className="h-7 w-7 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-800 inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Автоматическая проверка доступного остатка в ЮKassa, фискальный чек возврата и
              подтверждение оператора.
            </p>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Оплаченный платёж</label>
              <select
                value={activePayId}
                onChange={(e) => {
                  setSelectedPayId(e.target.value);
                  setRefundPreview(null);
                  setRefundResult(null);
                }}
                className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs text-slate-900 ui-select"
              >
                {succeededPayments.length === 0 && <option value="">Нет оплаченных платежей</option>}
                {succeededPayments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {formatRub(p.amount_value)} — {(p.description || p.id).slice(0, 36)}
                  </option>
                ))}
              </select>
            </div>

            {activePay && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Оплачено:</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {formatRub(paidNum)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Уже возвращено:</span>
                  <span className="text-rose-700 font-medium tabular-nums">
                    {formatRub(refundedNum)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1.5">
                  <span className="font-medium text-slate-800">Доступно к возврату:</span>
                  <span className="font-bold text-emerald-700 tabular-nums">
                    {formatRub(availNum)}
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Сумма возврата (₽)</label>
              <input
                type="text"
                value={refundAmount}
                onChange={(e) => {
                  setRefundAmount(e.target.value);
                  setRefundPreview(null);
                  setRefundResult(null);
                }}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Основание возврата</label>
              <input
                type="text"
                value={refundReason}
                onChange={(e) => {
                  setRefundReason(e.target.value);
                  setRefundPreview(null);
                  setRefundResult(null);
                }}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
                required
              />
            </div>

            {refundPreview && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs space-y-2">
                <div className="font-semibold text-amber-900">
                  PolicyGuard OK · Доступно:{" "}
                  {formatRub(String(refundPreview.available_to_refund ?? "0"))}
                </div>
                <div className="text-amber-800">
                  Чек возврата 54-ФЗ:{" "}
                  {refundPreview.receipt_required ? "сформируется автоматически" : "выключен"}
                </div>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleExecute()}
                  className="w-full h-9 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                >
                  Подтвердить и выполнить возврат
                </button>
              </div>
            )}

            {refundResult && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs space-y-1 text-emerald-900">
                <div className="font-semibold inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Возврат выполнен
                </div>
                <div className="font-mono text-[11px]">
                  ID: {String(refundResult.refund_id)} · чек 54-ФЗ:{" "}
                  {String(refundResult.receipt_status ?? "запрошен")}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRefundOpen(false)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Закрыть
              </button>
              <button
                type="submit"
                disabled={busyAction || !activePayId}
                className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold"
              >
                Проверить доступный остаток
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
