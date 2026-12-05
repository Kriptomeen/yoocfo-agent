"use client";

import React, { useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, Lock, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  formatFullDate,
  formatRecurrence,
  formatRub,
  formatShortDate,
  toNumber,
} from "@/lib/format";
import type { AnalyticsSummary, ForecastOut, ObligationOut } from "@/lib/types";

interface CalendarScreenProps {
  analytics: AnalyticsSummary | null;
  forecast: ForecastOut | null;
  obligations: ObligationOut[];
  onCreateObligation: (payload: Record<string, unknown>) => Promise<boolean>;
  onShiftObligation: (ob: ObligationOut, days: number) => Promise<void>;
  onTogglePaid: (ob: ObligationOut, isPaid: boolean) => Promise<void>;
  onDeleteObligation: (obId: number) => Promise<void>;
  busyAction: boolean;
}

type ObFilter = "all" | "upcoming" | "critical" | "paid";

function weekdayShortRu(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" }).format(d);
}

export function CalendarScreen({
  analytics,
  forecast,
  obligations,
  onCreateObligation,
  onShiftObligation,
  onTogglePaid,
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
  const [filter, setFilter] = useState<ObFilter>("all");

  useEffect(() => {
    if (!dateTouched && forecast?.series[4]?.date) {
      setDueDate(forecast.series[4].date);
    }
  }, [forecast, dateTouched]);

  const horizon = forecast?.horizon_days ?? 14;
  const startingBalance = toNumber(forecast?.starting_balance);
  const safety = toNumber(forecast?.safety_buffer);
  const actualNet = toNumber(analytics?.net_revenue);
  const forecastExpectedIn = (forecast?.series ?? []).reduce(
    (acc, pt) => acc + toNumber(pt.expected_inflows),
    0
  );
  const forecastPlanIn = (forecast?.series ?? []).reduce(
    (acc, pt) => acc + toNumber(pt.plan_inflows),
    0
  );
  const horizonOutflows = (forecast?.series ?? []).reduce(
    (acc, pt) => acc + toNumber(pt.scheduled_outflows),
    0
  );
  const unpaidTotal = obligations
    .filter((o) => !o.is_paid)
    .reduce((acc, o) => acc + toNumber(o.amount_value), 0);
  const criticalTotal = obligations
    .filter((o) => !o.is_paid && o.is_critical)
    .reduce((acc, o) => acc + toNumber(o.amount_value), 0);

  // Coverage ratio: available funds above safety buffer + expected inflows vs horizon outflows
  const spendableNow = Math.max(0, startingBalance - safety);
  const totalOutRef = horizonOutflows > 0 ? horizonOutflows : unpaidTotal;
  const coveragePct =
    totalOutRef > 0
      ? Math.min(100, Math.round(((spendableNow + forecastExpectedIn) / totalOutRef) * 100))
      : 100;

  const obligationsByDate = useMemo(() => {
    const map = new Map<string, ObligationOut[]>();
    for (const ob of obligations) {
      if (ob.is_paid) continue;
      const list = map.get(ob.due_date) ?? [];
      list.push(ob);
      map.set(ob.due_date, list);
    }
    return map;
  }, [obligations]);

  const selectedDayPoint = useMemo(
    () => (forecast?.series ?? []).find((pt) => pt.date === dueDate) ?? null,
    [forecast, dueDate]
  );
  const selectedDayObs = obligationsByDate.get(dueDate) ?? [];

  const filteredObligations = useMemo(() => {
    return obligations.filter((ob) => {
      if (filter === "upcoming") return !ob.is_paid;
      if (filter === "critical") return !ob.is_paid && ob.is_critical;
      if (filter === "paid") return ob.is_paid;
      return true;
    });
  }, [obligations, filter]);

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
      {/* 4 KPIs — 100% live DB inflows, outflows, balance & reserve coverage */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="card-surface p-4">
          <div className="text-xs text-slate-500">Доступно сейчас (с БД)</div>
          <div className="mt-1 font-bold text-xl tracking-tight text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(startingBalance)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            Факт ЮKassa (30д): <span className="font-semibold text-emerald-700">+{formatRub(actualNet)}</span>
          </div>
        </div>
        <div className="card-surface card-surface-hover p-4">
          <div className="text-xs text-slate-600">Приход за {horizon} дн. (прогноз)</div>
          <div className="mt-1 font-bold text-xl tracking-tight text-emerald-700 tabular-nums whitespace-nowrap">
            +{formatRub(forecastExpectedIn + forecastPlanIn)}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600 tabular-nums">
            <span className="whitespace-nowrap">База: {formatRub(forecastExpectedIn, true)}</span>
            <span className="whitespace-nowrap text-emerald-700 font-semibold">
              AI: +{formatRub(forecastPlanIn, true)}
            </span>
          </div>
        </div>
        <div className="card-surface card-surface-hover p-4">
          <div className="text-xs text-slate-600">Расход по календарю ({horizon} дн.)</div>
          <div className="mt-1 font-bold text-xl tracking-tight text-rose-600 tabular-nums whitespace-nowrap">
            −{formatRub(totalOutRef)}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
            Критичных: <span className="font-semibold text-slate-800">{formatRub(criticalTotal, true)}</span>
          </div>
        </div>
        <div className="card-surface card-surface-hover p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-600">Покрытие календаря</span>
            <span
              className={`font-bold tabular-nums ${
                coveragePct >= 100 ? "text-emerald-700" : coveragePct >= 60 ? "text-amber-700" : "text-red-600"
              }`}
            >
              {coveragePct}%
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden my-2">
            <div
              className={`h-full rounded-full transition-all ${
                coveragePct >= 100 ? "bg-emerald-500" : coveragePct >= 60 ? "bg-amber-500" : "bg-red-500"
              }`}
              style={{ width: `${coveragePct}%` }}
            />
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums whitespace-nowrap truncate">
            {forecast?.cash_gap_alert.has_gap
              ? `Пик ${formatShortDate(forecast.cash_gap_alert.worst_gap_date)}: −${formatRub(forecast.cash_gap_alert.max_deficit_amount, true)}`
              : `Выше резерва (${formatRub(safety, true)})`}
          </div>
        </div>
      </div>

      {/* Dynamic Calendar Grid + Selected Day Inspector */}
      <div className="card-surface p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-sm text-slate-900">
              Сетка платёжного календаря на {horizon} дней
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Нажмите на любую дату, чтобы посмотреть детали списаний или запланировать платёж
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
              День списания
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-100 border border-red-200" />
              Хвост дефицита
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
              Безопасный остаток
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {(forecast?.series ?? []).map((pt) => {
            const bal = toNumber(pt.base_balance);
            const inc = toNumber(pt.expected_inflows);
            const planInc = toNumber(pt.plan_inflows);
            const out = toNumber(pt.scheduled_outflows);
            const isGap = bal < safety;
            const gapToReserve = isGap ? safety - bal : 0;
            const isOutflowDay = out > 0;
            const isSelected = pt.date === dueDate;
            const dayObsCount = (obligationsByDate.get(pt.date) ?? []).length;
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
                } ${isSelected ? "ring-2 ring-offset-1 ring-blue-500/70 shadow-sm" : ""}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-slate-900">
                    {formatShortDate(pt.date)}
                  </span>
                  <span className="text-[10px] uppercase text-slate-500 font-semibold">
                    {weekdayShortRu(pt.date)}
                  </span>
                </div>
                {(inc > 0 || planInc > 0) && (
                  <div className="text-[11px] font-semibold text-emerald-700 mt-0.5 tabular-nums whitespace-nowrap">
                    +{Math.round((inc + planInc) / 1000)}k ₽
                  </div>
                )}
                {isOutflowDay ? (
                  <div className="flex items-center justify-between gap-1 mt-0.5">
                    <span className="text-[11px] font-semibold text-rose-700 tabular-nums whitespace-nowrap">
                      −{Math.round(out / 1000)}k ₽
                    </span>
                    {dayObsCount > 0 && (
                      <span className="px-1.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                        {dayObsCount}
                      </span>
                    )}
                  </div>
                ) : (
                  inc === 0 &&
                  planInc === 0 && (
                    <div className="text-[10px] text-slate-500 mt-1">
                      {isGap ? "ниже резерва" : "без операций"}
                    </div>
                  )
                )}
                <div
                  className={`text-xs font-bold mt-1 tabular-nums whitespace-nowrap ${
                    isGap ? "text-red-800" : "text-slate-900"
                  }`}
                >
                  {Math.round(bal / 1000)}k ₽
                </div>
                {isGap && (
                  <div className="text-[10px] font-semibold text-red-700 tabular-nums whitespace-nowrap">
                    −{Math.round(gapToReserve / 1000)}k до резерва
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Selected Day Full Accounting Formula (100% from DB) */}
        <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarDays className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="font-semibold text-slate-900">{formatFullDate(dueDate)}</span>
              {selectedDayPoint && toNumber(selectedDayPoint.base_balance) < safety && (
                <span className="px-2 py-0.5 rounded-md bg-red-100 text-red-700 text-[10px] font-semibold tabular-nums">
                  Ниже резерва ({formatRub(safety)}) на{" "}
                  {formatRub(safety - toNumber(selectedDayPoint.base_balance))}
                </span>
              )}
            </div>
            {selectedDayPoint && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] tabular-nums">
                <span className="text-slate-600">
                  Начало: <strong className="text-slate-900">{formatRub(selectedDayPoint.opening_balance)}</strong>
                </span>
                <span className="text-slate-500 font-semibold">→</span>
                <span className="text-emerald-700">
                  Приход: <strong>+{formatRub(selectedDayPoint.expected_inflows)}</strong>
                  {toNumber(selectedDayPoint.plan_inflows) > 0 && (
                    <span className="ml-1 text-emerald-700">
                      (AI +{formatRub(selectedDayPoint.plan_inflows)})
                    </span>
                  )}
                </span>
                <span className="text-slate-500 font-semibold">→</span>
                <span className="text-rose-700">
                  Расход: <strong>−{formatRub(selectedDayPoint.scheduled_outflows)}</strong>
                </span>
                <span className="text-slate-500 font-semibold">=</span>
                <span
                  className={`font-bold ${
                    toNumber(selectedDayPoint.base_balance) < safety
                      ? "text-red-700"
                      : "text-slate-900"
                  }`}
                >
                  Остаток: {formatRub(selectedDayPoint.base_balance)}
                </span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {selectedDayObs.length > 0 ? (
              selectedDayObs.map((ob) => (
                <span
                  key={ob.id}
                  className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 text-[11px] font-semibold tabular-nums"
                >
                  {ob.title}: −{formatRub(ob.amount_value)}
                </span>
              ))
            ) : (
              <span className="text-[11px] text-slate-500">
                Плановых списаний на выбранную дату нет — дата подставлена в форму справа
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Obligations List + Add Form */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_352px] gap-5 items-stretch">
        <div className="card-surface p-5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
            <h3 className="font-display font-bold text-sm text-slate-900">
              План обязательных платежей ({filteredObligations.length})
            </h3>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(
                [
                  { id: "all", label: "Все" },
                  { id: "upcoming", label: "Предстоящие" },
                  { id: "critical", label: "Критичные" },
                  { id: "paid", label: "Оплачены" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition ${
                    filter === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            {filteredObligations.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                По выбранному фильтру обязательств нет.
              </div>
            ) : (
              filteredObligations.map((ob) => {
                const isSelectedDate = ob.due_date === dueDate && !ob.is_paid;
                return (
                  <div
                    key={ob.id}
                    className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 transition ${
                      ob.is_paid
                        ? "bg-slate-50 border-slate-200 opacity-70"
                        : isSelectedDate
                          ? "bg-blue-50/40 border-blue-300"
                          : "bg-white border-slate-200"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`font-semibold text-xs ${
                            ob.is_paid ? "line-through text-slate-500" : "text-slate-900"
                          }`}
                        >
                          {ob.title}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[10px] font-medium text-slate-600">
                          {ob.category_name}
                        </span>
                        {ob.is_critical && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-red-700 text-[10px] font-semibold">
                            <Lock className="w-2.5 h-2.5" /> Критичный
                          </span>
                        )}
                        {ob.is_paid && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[10px] font-semibold">
                            Оплачен
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {formatFullDate(ob.due_date)} · {formatRecurrence(ob.recurrence)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span className="font-bold text-xs text-rose-600 tabular-nums whitespace-nowrap mr-1">
                        −{formatRub(ob.amount_value)}
                      </span>
                      {!ob.is_paid ? (
                        <>
                          {ob.is_critical ? (
                            <span
                              title="Защищено PolicyGuard — критичные выплаты (ФОТ/налоги) нельзя переносить или удалять"
                              className="h-7 px-2 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-400 inline-flex items-center gap-1 cursor-not-allowed select-none"
                            >
                              <Lock className="w-2.5 h-2.5" />
                              PolicyGuard
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, -3)}
                                title="Сдвинуть раньше на 3 дня"
                                className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                              >
                                −3д
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, 3)}
                                title="Отложить на +3 дня"
                                className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                              >
                                +3д
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, 7)}
                                title="Отложить на +7 дней"
                                className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700"
                              >
                                +7д
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void onTogglePaid(ob, true)}
                            className="h-7 px-2.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-semibold inline-flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" /> Оплачен
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onTogglePaid(ob, false)}
                          className="h-7 px-2.5 rounded-md border border-slate-200 hover:bg-white text-slate-600 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" /> Вернуть
                        </button>
                      )}
                      {(!ob.is_critical || ob.is_paid) && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onDeleteObligation(ob.id)}
                          title="Удалить обязательство"
                          className="h-7 w-7 rounded-md hover:bg-rose-50 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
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
