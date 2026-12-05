"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  RotateCcw,
  Search,
  ShieldCheck,
  UserPlus,
  X,
} from "lucide-react";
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

const CAT_DOT_COLORS = [
  "bg-blue-500",
  "bg-emerald-500",
  "bg-indigo-500",
  "bg-amber-500",
  "bg-violet-500",
  "bg-slate-400",
];

type OpenPopover = { txId: string; kind: "cp" | "dds" } | null;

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
  const [openPop, setOpenPop] = useState<OpenPopover>(null);
  const [refundOpen, setRefundOpen] = useState(false);

  const tableWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openPop) return;
    const onDown = (e: MouseEvent) => {
      if (tableWrapRef.current && !tableWrapRef.current.contains(e.target as Node)) {
        setOpenPop(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenPop(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openPop]);

  const succeededPayments = useMemo(
    () => transactions.filter((t) => t.status === "succeeded"),
    [transactions]
  );

  const summary = useMemo(() => {
    let paidSum = 0;
    let paidCount = 0;
    let pendingSum = 0;
    let pendingCount = 0;
    let canceledSum = 0;
    let canceledCount = 0;
    for (const tx of transactions) {
      const amt = toNumber(tx.amount_value);
      if (tx.status === "succeeded") {
        paidSum += amt;
        paidCount += 1;
      } else if (tx.status === "canceled") {
        canceledSum += amt;
        canceledCount += 1;
      } else {
        pendingSum += amt;
        pendingCount += 1;
      }
    }
    return { paidSum, paidCount, pendingSum, pendingCount, canceledSum, canceledCount };
  }, [transactions]);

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

  const catColorById = useMemo(() => {
    const map = new Map<number, string>();
    categories.forEach((c, idx) => {
      map.set(c.id, CAT_DOT_COLORS[idx % CAT_DOT_COLORS.length]);
    });
    return map;
  }, [categories]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/ё/g, "е");
    return transactions.filter((tx) => {
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (!q) return true;
      const cpName = tx.counterparty_slug
        ? (cpBySlug.get(tx.counterparty_slug)?.name ?? tx.counterparty_slug)
        : "";
      const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
      return (
        norm(tx.description ?? "").includes(q) ||
        norm(tx.id).includes(q) ||
        tx.amount_value.includes(q) ||
        norm(tx.dds_category_name).includes(q) ||
        norm(cpName).includes(q)
      );
    });
  }, [transactions, search, statusFilter, cpBySlug]);

  const paidNum = toNumber(activePay?.amount_value);
  const refundedNum = toNumber(activePay?.refunded_amount);
  const availNum = Math.max(0, paidNum - refundedNum);

  const openRefundModalFor = (paymentId?: string) => {
    setOpenPop(null);
    if (paymentId) {
      setSelectedPayId(paymentId);
      const target = succeededPayments.find((p) => p.id === paymentId);
      if (target) {
        const avail = Math.max(
          0,
          toNumber(target.amount_value) - toNumber(target.refunded_amount)
        );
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
      {/* Compact Financial Ledger Strip (click any metric to filter) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === "succeeded" ? "all" : "succeeded")}
          className={`card-surface card-surface-hover px-4 py-3 text-left flex items-center justify-between gap-3 transition ${
            statusFilter === "succeeded" ? "ring-2 ring-emerald-500/60 border-emerald-300" : ""
          }`}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-600 inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Оплаченные ({summary.paidCount})
            </div>
            <div className="mt-0.5 text-base font-bold text-emerald-700 tabular-nums whitespace-nowrap">
              +{formatRub(summary.paidSum, true)}
            </div>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700">
            54-ФЗ
          </span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === "pending" ? "all" : "pending")}
          className={`card-surface card-surface-hover px-4 py-3 text-left flex items-center justify-between gap-3 transition ${
            statusFilter === "pending" ? "ring-2 ring-amber-500/60 border-amber-300" : ""
          }`}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-600 inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              Ожидают оплаты ({summary.pendingCount})
            </div>
            <div className="mt-0.5 text-base font-bold text-slate-900 tabular-nums whitespace-nowrap">
              {formatRub(summary.pendingSum, true)}
            </div>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-50 text-amber-800">
            В работе
          </span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === "canceled" ? "all" : "canceled")}
          className={`card-surface card-surface-hover px-4 py-3 text-left flex items-center justify-between gap-3 transition ${
            statusFilter === "canceled" ? "ring-2 ring-rose-500/60 border-rose-300" : ""
          }`}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-600 inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-500" />
              Отмены и отказы ({summary.canceledCount})
            </div>
            <div className="mt-0.5 text-base font-bold text-rose-700 tabular-nums whitespace-nowrap">
              {formatRub(summary.canceledSum, true)}
            </div>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-rose-50 text-rose-700">
            СБП дожим
          </span>
        </button>
      </div>

      {/* Main Stripe/Mercury Style Ledger Card */}
      <div ref={tableWrapRef} className="card-surface overflow-visible flex flex-col">
        {/* Toolbar */}
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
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
              className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 bg-slate-50/60 focus:bg-white text-xs text-slate-900 placeholder:text-slate-500 ui-input"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-xs">
              {[
                { id: "all", label: `Все (${transactions.length})` },
                { id: "succeeded", label: "Оплачены" },
                { id: "canceled", label: "Отмены" },
                { id: "pending", label: "Ожидают" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap ${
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

        {/* Clean High-Density Table (zero ugly native <select> boxes, zero horizontal scroll on desktop) */}
        <div className="overflow-x-auto lg:overflow-visible">
          <table className="w-full min-w-[840px] lg:min-w-0 table-fixed text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50/90 border-b border-slate-200/80 text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                <th className="py-2.5 pl-4 pr-3">Операция и дата</th>
                <th className="py-2.5 px-2.5 w-[195px]">Контрагент</th>
                <th className="py-2.5 px-2.5 w-[176px]">Статья ДДС</th>
                <th className="py-2.5 px-2.5 w-[138px]">Статус</th>
                <th className="py-2.5 pl-2 pr-4 w-[136px] text-right">Сумма</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-500">
                    Операций по выбранному фильтру не найдено
                  </td>
                </tr>
              ) : (
                filtered.map((tx, rowIdx) => {
                  const linkedCp = tx.counterparty_slug
                    ? cpBySlug.get(tx.counterparty_slug)
                    : undefined;
                  const displayTitle =
                    tx.description?.trim() || `Платёж по счёту ЮKassa #${tx.id.slice(0, 8)}`;
                  const isCpOpen = openPop?.txId === tx.id && openPop.kind === "cp";
                  const isDdsOpen = openPop?.txId === tx.id && openPop.kind === "dds";
                  const openUpward = rowIdx >= Math.max(2, filtered.length - 2);
                  const catDot =
                    (tx.dds_category_id ? catColorById.get(tx.dds_category_id) : null) ??
                    "bg-slate-400";

                  return (
                    <tr
                      key={tx.id}
                      className="group hover:bg-slate-50/90 transition-colors"
                    >
                      {/* 1. Operation & Date */}
                      <td className="py-2.5 pl-4 pr-3 align-middle">
                        <div className="font-semibold text-slate-900 leading-snug truncate" title={displayTitle}>
                          {displayTitle}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums flex items-center gap-1.5 truncate">
                          <span className="shrink-0">{formatDateTime(tx.created_at)}</span>
                          <span className="text-slate-300 shrink-0">·</span>
                          <span className="shrink-0">{formatPaymentMethod(tx.payment_method)}</span>
                          {tx.cancellation_reason && (
                            <>
                              <span className="text-slate-300 shrink-0">·</span>
                              <span className="text-rose-600 font-medium truncate">
                                {formatCancelReason(tx.cancellation_reason)}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      {/* 2. Counterparty — clean clickable pill + floating popover */}
                      <td className="py-2.5 px-2.5 align-middle relative">
                        <button
                          type="button"
                          aria-label={`Изменить контрагента для операции ${displayTitle}`}
                          aria-expanded={isCpOpen}
                          onClick={() =>
                            setOpenPop(isCpOpen ? null : { txId: tx.id, kind: "cp" })
                          }
                          className={`w-full text-left rounded-lg px-2 py-1 -mx-1 transition inline-flex items-center justify-between gap-1.5 ${
                            isCpOpen
                              ? "bg-slate-100 ring-1 ring-slate-300"
                              : "hover:bg-slate-100/90"
                          }`}
                        >
                          {linkedCp ? (
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <span className="w-6 h-6 rounded-full bg-slate-900 text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                                {linkedCp.name.trim().charAt(0).toUpperCase()}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div
                                  className="text-xs font-semibold text-slate-900 truncate leading-tight"
                                  title={linkedCp.name}
                                >
                                  {linkedCp.name}
                                </div>
                                {(linkedCp.email || linkedCp.phone) && (
                                  <div className="text-[10px] text-emerald-700 font-medium truncate leading-tight mt-0.5">
                                    54-ФЗ · {linkedCp.email || linkedCp.phone}
                                  </div>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 group-hover:text-slate-800 truncate">
                              <UserPlus className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">Привязать клиента</span>
                            </span>
                          )}
                          <ChevronDown
                            aria-hidden="true"
                            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                              isCpOpen ? "rotate-180 text-slate-700" : ""
                            }`}
                          />
                        </button>

                        {isCpOpen && (
                          <div
                            className={`absolute left-2 z-40 w-[300px] rounded-xl border border-slate-200 bg-white shadow-xl py-1.5 ${
                              openUpward ? "bottom-full mb-1" : "top-full mt-1"
                            }`}
                          >
                            <div className="px-3 py-1 text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                              Привязать контрагента (54-ФЗ)
                            </div>
                            <div className="max-h-[210px] overflow-y-auto divide-y divide-slate-50">
                              {counterparties.map((cp) => {
                                const selected = linkedCp?.slug === cp.slug;
                                return (
                                  <button
                                    key={cp.id}
                                    type="button"
                                    onClick={() => {
                                      setOpenPop(null);
                                      void onAssignCounterparty(tx.id, cp.slug);
                                    }}
                                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition ${
                                      selected ? "bg-sky-50/80" : "hover:bg-slate-50"
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <div className="text-xs font-semibold text-slate-900 truncate">
                                        {cp.name}
                                      </div>
                                      <div className="text-[10px] text-slate-500 truncate">
                                        {cp.email || cp.phone || cp.inn || cp.slug}
                                      </div>
                                    </div>
                                    {selected && (
                                      <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                              {linkedCp && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPop(null);
                                    void onAssignCounterparty(tx.id, "");
                                  }}
                                  className="w-full px-3 py-2 text-left text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700 transition"
                                >
                                  Снять привязку
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 3. DDS Category — clean chip button + floating popover */}
                      <td className="py-2.5 px-2.5 align-middle relative">
                        <button
                          type="button"
                          aria-label={`Изменить статью ДДС для операции ${displayTitle}`}
                          aria-expanded={isDdsOpen}
                          onClick={() =>
                            setOpenPop(isDdsOpen ? null : { txId: tx.id, kind: "dds" })
                          }
                          className={`inline-flex items-center gap-1.5 h-7 px-2 rounded-lg border text-[11px] font-medium transition max-w-full ${
                            isDdsOpen
                              ? "bg-slate-100 border-slate-300 text-slate-900"
                              : "bg-slate-50 border-slate-200/80 text-slate-800 hover:bg-slate-100 hover:border-slate-300"
                          }`}
                        >
                          <span className={`w-2 h-2 rounded-full shrink-0 ${catDot}`} />
                          <span className="truncate">{tx.dds_category_name || "Без категории"}</span>
                          <ChevronDown
                            aria-hidden="true"
                            className={`w-3 h-3 text-slate-400 shrink-0 transition-transform ${
                              isDdsOpen ? "rotate-180 text-slate-700" : ""
                            }`}
                          />
                        </button>

                        {isDdsOpen && (
                          <div
                            className={`absolute left-2 z-40 w-[230px] rounded-xl border border-slate-200 bg-white shadow-xl py-1.5 ${
                              openUpward ? "bottom-full mb-1" : "top-full mt-1"
                            }`}
                          >
                            <div className="px-3 py-1 text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                              Статья ДДС (обучает CFO)
                            </div>
                            <div className="max-h-[210px] overflow-y-auto">
                              {categories.map((c) => {
                                const selected = tx.dds_category_id === c.id;
                                const dot = catColorById.get(c.id) ?? "bg-slate-400";
                                return (
                                  <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => {
                                      setOpenPop(null);
                                      void onRetagPayment(tx.id, c.id);
                                    }}
                                    className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition ${
                                      selected
                                        ? "bg-sky-50/80 font-semibold text-slate-900"
                                        : "text-slate-700 hover:bg-slate-50"
                                    }`}
                                  >
                                    <span className="inline-flex items-center gap-2 min-w-0 truncate">
                                      <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
                                      <span className="truncate">{c.name}</span>
                                    </span>
                                    {selected && (
                                      <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 4. Status Pill */}
                      <td className="py-2.5 px-2.5 align-middle whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            tx.status === "succeeded"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200/80"
                              : tx.status === "canceled"
                                ? "bg-rose-50 text-rose-800 border-rose-200/80"
                                : "bg-amber-50 text-amber-800 border-amber-200/80"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              tx.status === "succeeded"
                                ? "bg-emerald-500"
                                : tx.status === "canceled"
                                  ? "bg-rose-500"
                                  : "bg-amber-500"
                            }`}
                          />
                          {formatPaymentStatus(tx.status)}
                        </span>
                      </td>

                      {/* 5. Amount + Compact Inline Refund Icon Trigger */}
                      <td className="py-2.5 pl-2 pr-4 align-middle text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          {tx.status === "succeeded" && (
                            <button
                              type="button"
                              title="Оформить возврат 54-ФЗ"
                              aria-label={`Оформить возврат 54-ФЗ для операции ${displayTitle}`}
                              onClick={() => openRefundModalFor(tx.id)}
                              className="h-6 w-6 rounded-md border border-transparent hover:border-rose-200 hover:bg-rose-50 text-slate-400 group-hover:text-slate-600 hover:text-rose-700 inline-flex items-center justify-center shrink-0 transition"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <span
                            className={`font-bold text-[13px] tabular-nums ${
                              tx.status === "succeeded"
                                ? "text-emerald-700"
                                : tx.status === "canceled"
                                  ? "text-slate-500 line-through decoration-rose-400/70"
                                  : "text-slate-900"
                            }`}
                          >
                            {tx.status === "succeeded" ? "+" : ""}
                            {formatRub(tx.amount_value)}
                          </span>
                        </div>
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
                {succeededPayments.length === 0 && (
                  <option value="">Нет оплаченных платежей</option>
                )}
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
