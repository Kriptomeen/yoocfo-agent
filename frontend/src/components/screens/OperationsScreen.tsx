"use client";

import React, { useMemo, useState } from "react";
import { RotateCcw, Search, ShieldCheck } from "lucide-react";
import { formatDateTime, formatRub, toNumber } from "@/lib/format";
import type { DdsCategoryOut, TransactionRow } from "@/lib/types";

interface OperationsScreenProps {
  transactions: TransactionRow[];
  categories: DdsCategoryOut[];
  onRetagPayment: (paymentId: string, ddsCategoryId: number) => Promise<void>;
  onPreviewRefund: (paymentId: string, amount: string, reason: string) => Promise<Record<string, unknown> | null>;
  onExecuteRefund: (paymentId: string, amount: string, reason: string) => Promise<Record<string, unknown> | null>;
  busyAction: boolean;
}

export function OperationsScreen({
  transactions,
  categories,
  onRetagPayment,
  onPreviewRefund,
  onExecuteRefund,
  busyAction,
}: OperationsScreenProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const succeededPayments = useMemo(
    () => transactions.filter((t) => t.status === "succeeded"),
    [transactions]
  );

  const [selectedPayId, setSelectedPayId] = useState<string>("");
  const [refundAmount, setRefundAmount] = useState<string>("1000.00");
  const [refundReason, setRefundReason] = useState<string>("Возврат по заявлению клиента");
  const [refundPreview, setRefundPreview] = useState<Record<string, unknown> | null>(null);
  const [refundResult, setRefundResult] = useState<Record<string, unknown> | null>(null);

  const activePayId = selectedPayId || succeededPayments[0]?.id || "";
  const activePay = succeededPayments.find((p) => p.id === activePayId) ?? null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (!q) return true;
      return (
        (tx.description ?? "").toLowerCase().includes(q) ||
        tx.id.toLowerCase().includes(q) ||
        tx.amount_value.includes(q) ||
        tx.dds_category_name.toLowerCase().includes(q)
      );
    });
  }, [transactions, search, statusFilter]);

  const paidNum = toNumber(activePay?.amount_value);
  const refundedNum = toNumber(activePay?.refunded_amount);
  const availNum = Math.max(0, paidNum - refundedNum);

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
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_328px] gap-4 items-stretch">
      {/* Ledger Table */}
      <div className="card-surface p-5 min-w-0 flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по описанию, сумме или ID..."
              className="w-full h-[38px] pl-9 pr-3 rounded-lg border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {[
              { id: "all", label: "Все" },
              { id: "succeeded", label: "Успешные" },
              { id: "canceled", label: "Отмены" },
              { id: "pending", label: "Ожидают" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md font-medium transition ${
                  statusFilter === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pr-2">Операция и дата</th>
                <th className="py-2.5 px-2">Статья ДДС</th>
                <th className="py-2.5 px-2">Статус</th>
                <th className="py-2.5 pl-2 text-right">Сумма</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-slate-400">
                    Операций не найдено
                  </td>
                </tr>
              ) : (
                filtered.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-2 max-w-[205px]">
                      <div className="font-medium text-slate-900 truncate">
                        {tx.description || tx.id.slice(0, 14)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono truncate">
                        {formatDateTime(tx.created_at)} · {tx.payment_method ?? "yookassa"}
                        {tx.cancellation_reason ? ` · ${tx.cancellation_reason}` : ""}
                      </div>
                    </td>
                    <td className="py-2.5 px-2">
                      <select
                        value={tx.dds_category_id ?? ""}
                        onChange={(e) => {
                          const cid = Number(e.target.value);
                          if (cid > 0) void onRetagPayment(tx.id, cid);
                        }}
                        className="h-8 rounded-md border border-slate-300 bg-white px-1.5 text-xs text-slate-800 max-w-[148px] w-full"
                      >
                        <option value="">Без категории</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          tx.status === "succeeded"
                            ? "bg-emerald-50 text-emerald-700"
                            : tx.status === "canceled"
                              ? "bg-rose-50 text-rose-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {tx.status}
                      </span>
                    </td>
                    <td className="py-2.5 pl-2 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRub(tx.amount_value)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Native MCP Refund + HITL Form */}
      <form
        onSubmit={(e) => void handlePreview(e)}
        className="card-surface p-5 flex flex-col gap-3.5"
      >
        <div className="flex items-center gap-2">
          <RotateCcw className="w-4 h-4 text-blue-600" />
          <h3 className="font-display font-bold text-sm text-slate-900">
            Возврат через MCP create_refund (HITL)
          </h3>
        </div>
        <p className="text-xs text-slate-500">
          Проверка остатка через get_payment + get_refunds, чек возврата 54-ФЗ и подтверждение
          оператора.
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
            className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
          >
            {succeededPayments.length === 0 && <option value="">Нет успешных платежей</option>}
            {succeededPayments.map((p) => (
              <option key={p.id} value={p.id}>
                {formatRub(p.amount_value)} — {(p.description || p.id).slice(0, 32)}
              </option>
            ))}
          </select>
        </div>

        {activePay && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Оплачено:</span>
              <span className="font-mono font-semibold tabular-nums">{formatRub(paidNum)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Уже возвращено:</span>
              <span className="font-mono text-rose-600 tabular-nums">{formatRub(refundedNum)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-1.5">
              <span className="font-medium text-slate-700">Доступно к возврату:</span>
              <span className="font-mono font-bold text-emerald-700 tabular-nums">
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
            onChange={(e) => setRefundAmount(e.target.value)}
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
            required
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Основание возврата</label>
          <input
            type="text"
            value={refundReason}
            onChange={(e) => setRefundReason(e.target.value)}
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
            required
          />
        </div>

        {refundPreview && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs space-y-2">
            <div className="font-semibold text-amber-900">
              PolicyGuard OK · Канал: {String(refundPreview.channel_preview)}
            </div>
            <div className="text-amber-800">
              Доступно: {formatRub(String(refundPreview.available_to_refund ?? "0"))} · Чек 54-ФЗ:{" "}
              {refundPreview.receipt_required ? "обязателен" : "выкл"}
            </div>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleExecute()}
              className="w-full h-9 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
            >
              Подтвердить и выполнить возврат (HITL)
            </button>
          </div>
        )}

        {refundResult && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs space-y-1 text-emerald-900">
            <div className="font-semibold inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              Возврат выполнен ({String(refundResult.channel)})
            </div>
            <div className="font-mono text-[11px]">
              ID: {String(refundResult.refund_id)} · чек 54-ФЗ:{" "}
              {String(refundResult.receipt_status ?? "запрошен")}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={busyAction || !activePayId}
          className="mt-auto w-full h-10 rounded-lg btn-accent text-xs font-semibold"
        >
          Проверить остаток через MCP
        </button>
      </form>
    </div>
  );
}
