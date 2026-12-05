"use client";

import React, { useEffect, useState } from "react";
import { Check, Lock, Plus, Trash2 } from "lucide-react";
import {
  formatFullDate,
  formatRecurrence,
  formatRub,
  formatShortDate,
  toNumber,
} from "@/lib/format";
import type { ForecastOut, ObligationOut } from "@/lib/types";

interface CalendarScreenProps {
  forecast: ForecastOut | null;
  obligations: ObligationOut[];
  onCreateObligation: (payload: Record<string, unknown>) => Promise<boolean>;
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
  const [amount, setAmount] = useState("120000");
  const [dueDate, setDueDate] = useState(
    forecast?.series[4]?.date ?? new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)
  );
  const [dateTouched, setDateTouched] = useState(false);
  const [recurrence, setRecurrence] = useState<"once" | "weekly" | "monthly">("monthly");
  const [isCritical, setIsCritical] = useState(true);

  useEffect(() => {
    if (!dateTouched && forecast?.series[4]?.date) {
      setDueDate(forecast.series[4].date);
    }
  }, [forecast, dateTouched]);

  const horizon = forecast?.horizon_days ?? 14;
  const unpaidTotal = obligations
    .filter((o) => !o.is_paid)
    .reduce((acc, o) => acc + toNumber(o.amount_value), 0);
  const safety = toNumber(forecast?.safety_buffer);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const ok = await onCreateObligation({
      title: title.trim(),
      category_name: category,
      amount_value: amount,
      due_date: dueDate,
      recurrence,
      is_critical: isCritical,
    });
    if (ok) setTitle("");
  };

  return (
    <div className="space-y-5">
      {/* 3 KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Текущий остаток</div>
          <div className="mt-1 font-bold text-xl tracking-tight text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.starting_balance ?? 0)}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Запланировано к списанию</div>
          <div className="mt-1 font-bold text-xl tracking-tight text-rose-600 tabular-nums whitespace-nowrap">
            −{formatRub(unpaidTotal)}
          </div>
        </div>
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Минимум остатка ({horizon} дн.)</div>
          <div
            className={`mt-1 font-bold text-xl tracking-tight tabular-nums whitespace-nowrap ${
              forecast?.cash_gap_alert.has_gap ? "text-red-600" : "text-emerald-700"
            }`}
          >
            {formatRub(forecast?.cash_gap_alert.min_base_balance ?? 0)}
          </div>
        </div>
      </div>

      {/* Dynamic Calendar Grid — distinguishes outflow days vs carried deficit days */}
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="font-display font-bold text-sm text-slate-900">
            Сетка платежей на {horizon} дней (нажмите на дату для добавления)
          </h3>
          <div className="flex items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
              День списания
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-100 border border-red-200" />
              Хвост дефицита
            </span>
            <span className="tabular-nums font-medium text-slate-700">
              Резерв: {formatRub(safety)}
            </span>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {(forecast?.series ?? []).map((pt) => {
            const bal = toNumber(pt.base_balance);
            const out = toNumber(pt.scheduled_outflows);
            const isGap = bal < safety;
            const isOutflowDay = out > 0;
            const isSelected = pt.date === dueDate;
            return (
              <button
                key={pt.date}
                type="button"
                onClick={() => {
                  setDateTouched(true);
                  setDueDate(pt.date);
                }}
                className={`text-left p-2.5 rounded-xl border transition ${
                  isOutflowDay && isGap
                    ? "bg-red-50 border-red-300 border-l-[3px] border-l-rose-600 hover:border-red-400"
                    : isGap
                      ? "bg-red-50/40 border-red-200/70 hover:border-red-300"
                      : isOutflowDay
                        ? "bg-amber-50/70 border-amber-200 border-l-[3px] border-l-amber-500 hover:border-amber-300"
                        : "bg-slate-50/60 border-slate-200 hover:border-slate-300"
                } ${isSelected ? "ring-2 ring-offset-1 ring-blue-500/60 shadow-sm" : ""}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-slate-700">
                    {formatShortDate(pt.date)}
                  </span>
                  {isOutflowDay && (
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
                  )}
                </div>
                {isOutflowDay ? (
                  <div className="text-[11px] font-semibold text-rose-600 mt-1 tabular-nums whitespace-nowrap">
                    −{Math.round(out / 1000)}k ₽
                  </div>
                ) : (
                  <div className="text-[10px] text-slate-400 mt-1">
                    {isGap ? "дефицит" : "без списаний"}
                  </div>
                )}
                <div
                  className={`text-xs font-bold mt-1 tabular-nums whitespace-nowrap ${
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

      {/* Obligations List + Add Form */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_352px] gap-5 items-stretch">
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
                  className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                    ob.is_paid
                      ? "bg-slate-50 border-slate-200 opacity-60"
                      : "bg-white border-slate-200"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-xs text-slate-900">{ob.title}</span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[10px] font-medium text-slate-600">
                        {ob.category_name}
                      </span>
                      {ob.is_critical && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-red-700 text-[10px] font-semibold">
                          <Lock className="w-2.5 h-2.5" /> Критичный
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {formatFullDate(ob.due_date)} · {formatRecurrence(ob.recurrence)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-bold text-xs text-rose-600 tabular-nums whitespace-nowrap">
                      −{formatRub(ob.amount_value)}
                    </span>
                    {!ob.is_paid && (
                      <>
                        {ob.is_critical ? (
                          <span
                            title="Защищено PolicyGuard — критичные выплаты нельзя сдвигать"
                            className="h-7 px-2 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-400 inline-flex items-center gap-1 cursor-not-allowed select-none"
                          >
                            <Lock className="w-2.5 h-2.5" />
                            +3д
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void onShiftObligation(ob, 3)}
                            title="Сдвинуть на +3 дня"
                            className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                          >
                            +3д
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onMarkPaid(ob)}
                          className="h-7 px-2.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-semibold inline-flex items-center gap-1"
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
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Категория</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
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
                className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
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
                onChange={(e) => {
                  setDateTouched(true);
                  setDueDate(e.target.value);
                }}
                className="w-full h-10 rounded-lg border border-slate-300 px-2.5 text-xs tabular-nums ui-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Сумма (₽)</label>
              <input
                type="text"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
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
