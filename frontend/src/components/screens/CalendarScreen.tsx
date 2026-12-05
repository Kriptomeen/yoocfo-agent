"use client";

import React, { useState } from "react";
import { Check, Lock, Plus, Trash2 } from "lucide-react";
import { formatRub, formatShortDate, toNumber } from "@/lib/format";
import type { ForecastOut, ObligationOut } from "@/lib/types";

interface CalendarScreenProps {
  forecast: ForecastOut | null;
  obligations: ObligationOut[];
  onCreateObligation: (payload: Record<string, unknown>) => Promise<void>;
  onShiftObligation: (ob: ObligationOut, days: number) => Promise<void>;
  onMarkPaid: (ob: ObligationOut) => Promise<void>;
  onDeleteObligation: (obId: number) => Promise<void>;
  busyAction: boolean;
}

export function CalendarScreen({
  forecast,
  obligations,
  onCreateObligation,
  onShiftObligation,
  onMarkPaid,
  onDeleteObligation,
  busyAction,
}: CalendarScreenProps) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("ФОТ");
  const [amount, setAmount] = useState("120000.00");
  const [dueDate, setDueDate] = useState(
    forecast?.series[4]?.date ?? new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)
  );
  const [recurrence, setRecurrence] = useState<"once" | "weekly" | "monthly">("monthly");
  const [isCritical, setIsCritical] = useState(true);

  const unpaidTotal = obligations
    .filter((o) => !o.is_paid)
    .reduce((acc, o) => acc + toNumber(o.amount_value), 0);
  const safety = toNumber(forecast?.safety_buffer);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await onCreateObligation({
      title: title.trim(),
      category_name: category,
      amount_value: amount,
      due_date: dueDate,
      recurrence,
      is_critical: isCritical,
    });
    setTitle("");
  };

  return (
    <div className="space-y-5">
      {/* 3 KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Текущий остаток</div>
          <div className="mt-1 font-mono font-bold text-xl text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.starting_balance ?? 0)}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Запланировано к списанию</div>
          <div className="mt-1 font-mono font-bold text-xl text-rose-600 tabular-nums whitespace-nowrap">
            −{formatRub(unpaidTotal)}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Минимум остатка (14 дн.)</div>
          <div
            className={`mt-1 font-mono font-bold text-xl tabular-nums whitespace-nowrap ${
              forecast?.cash_gap_alert.has_gap ? "text-red-600" : "text-emerald-700"
            }`}
          >
            {formatRub(forecast?.cash_gap_alert.min_base_balance ?? 0)}
          </div>
        </div>
      </div>

      {/* 14-day Calendar Grid (7x2) */}
      <div className="card-surface p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-display font-bold text-sm text-slate-900">
            Интерактивная сетка на 14 дней (клик подставит дату в форму)
          </h3>
          <span className="text-xs text-slate-500">Резерв: {formatRub(safety)}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {(forecast?.series ?? []).slice(0, 14).map((pt) => {
            const bal = toNumber(pt.base_balance);
            const out = toNumber(pt.scheduled_outflows);
            const isGap = bal < safety;
            return (
              <button
                key={pt.date}
                type="button"
                onClick={() => setDueDate(pt.date)}
                className={`text-left p-2.5 rounded-xl border transition ${
                  isGap
                    ? "bg-red-50 border-red-300 hover:border-red-400"
                    : out > 0
                      ? "bg-amber-50/70 border-amber-200 hover:border-amber-300"
                      : "bg-slate-50/60 border-slate-200 hover:border-blue-300"
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-700">
                  {formatShortDate(pt.date)}
                </div>
                {out > 0 && (
                  <div className="text-[10px] font-mono text-rose-600 mt-1 tabular-nums whitespace-nowrap">
                    −{Math.round(out / 1000)}k ₽
                  </div>
                )}
                <div
                  className={`text-xs font-mono font-bold mt-1 tabular-nums whitespace-nowrap ${
                    isGap ? "text-red-700" : "text-slate-900"
                  }`}
                >
                  {Math.round(bal / 1000)}k ₽
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Obligations Table + Add Form */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_368px] gap-5 items-stretch">
        <div className="card-surface p-5 min-w-0">
          <h3 className="font-display font-bold text-sm text-slate-900 mb-3">
            План обязательных платежей
          </h3>
          <div className="space-y-2.5">
            {obligations.length === 0 ? (
              <div className="text-xs text-slate-400">Добавьте обязательства справа.</div>
            ) : (
              obligations.map((ob) => (
                <div
                  key={ob.id}
                  className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                    ob.is_paid
                      ? "bg-slate-50 border-slate-200 opacity-60"
                      : "bg-white border-slate-200"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-xs text-slate-900">{ob.title}</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-600">
                        {ob.category_name}
                      </span>
                      {ob.is_critical && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-red-50 text-red-700 text-[10px] font-semibold">
                          <Lock className="w-2.5 h-2.5" /> Критичный
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                      {ob.due_date} · {ob.recurrence}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono font-bold text-xs text-rose-600 tabular-nums whitespace-nowrap">
                      −{formatRub(ob.amount_value)}
                    </span>
                    {!ob.is_paid && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onShiftObligation(ob, 3)}
                          title="Сдвинуть на +3 дня (проверяется PolicyGuard)"
                          className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                        >
                          +3д
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onMarkPaid(ob)}
                          className="h-7 px-2 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          <Check className="w-3 h-3" /> Оплачен
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void onDeleteObligation(ob.id)}
                      className="h-7 w-7 rounded-md hover:bg-rose-50 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="card-surface p-5 flex flex-col gap-3">
          <h3 className="font-display font-bold text-sm text-slate-900">
            Добавить плановый платёж
          </h3>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Название</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Напр. Налог УСН или Аренда"
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Категория</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="ФОТ">ФОТ</option>
                <option value="Налоги">Налоги</option>
                <option value="Аренда">Аренда</option>
                <option value="Подрядчики">Подрядчики</option>
                <option value="Сервисы">Сервисы</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Регулярность</label>
              <select
                value={recurrence}
                onChange={(e) => setRecurrence(e.target.value as "once" | "weekly" | "monthly")}
                className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
              >
                <option value="once">Разовый</option>
                <option value="weekly">Еженедельно</option>
                <option value="monthly">Ежемесячно</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Дата списания</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs font-mono"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Сумма (₽)</label>
              <input
                type="text"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
                required
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 pt-1">
            <input
              type="checkbox"
              checked={isCritical}
              onChange={(e) => setIsCritical(e.target.checked)}
              className="rounded border-slate-300"
            />
            Критичный платёж (PolicyGuard запрещает сдвигать)
          </label>
          <button
            type="submit"
            disabled={busyAction}
            className="mt-auto w-full h-10 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            Добавить в календарь
          </button>
        </form>
      </div>
    </div>
  );
}
