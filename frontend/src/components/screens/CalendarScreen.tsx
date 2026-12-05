"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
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

const OBLIGATION_CATEGORIES = ["ФОТ", "Налоги", "Аренда", "Подрядчики", "Сервисы"] as const;

const RECURRENCE_OPTIONS: { id: "once" | "weekly" | "monthly"; label: string }[] = [
  { id: "once", label: "Разовый" },
  { id: "weekly", label: "Неделя" },
  { id: "monthly", label: "Месяц" },
];

const MONTHS_SHORT_RU = [
  "янв",
  "фев",
  "мар",
  "апр",
  "май",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

function weekdayShortRu(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("ru-RU", { weekday: "short", timeZone: "UTC" }).format(d);
}

function splitDayMonthRu(iso: string): { day: string; month: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return { day: "—", month: "" };
  const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
  return {
    day: String(Number(m[3])),
    month: MONTHS_SHORT_RU[monthIdx] ?? "",
  };
}

function formatCompactRub(value: number, signed = false): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : signed && value > 0 ? "+" : "";
  if (abs === 0) return "0 ₽";
  if (abs < 1000) return `${sign}${Math.round(abs)} ₽`;
  const k = abs / 1000;
  const rounded = k >= 10 || Math.abs(k - Math.round(k)) < 0.05 ? Math.round(k) : Number(k.toFixed(1));
  return `${sign}${rounded}k ₽`;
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
  const [category, setCategory] = useState<string>("ФОТ");
  const [amount, setAmount] = useState("120000");
  const [dueDate, setDueDate] = useState(
    forecast?.series[4]?.date ?? new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)
  );
  const [dateTouched, setDateTouched] = useState(false);
  const [recurrence, setRecurrence] = useState<"once" | "weekly" | "monthly">("monthly");
  const [isCritical, setIsCritical] = useState(true);
  const [filter, setFilter] = useState<ObFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    if (!dateTouched && forecast?.series[4]?.date) {
      setDueDate(forecast.series[4].date);
    }
  }, [forecast, dateTouched]);

  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCreateOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [createOpen]);

  const series = forecast?.series ?? [];
  const horizon = forecast?.horizon_days ?? 14;
  const startingBalance = toNumber(forecast?.starting_balance);
  const safety = toNumber(forecast?.safety_buffer);
  const actualNet = toNumber(analytics?.net_revenue);

  const forecastExpectedIn = series.reduce((acc, pt) => acc + toNumber(pt.expected_inflows), 0);
  const forecastPlanIn = series.reduce((acc, pt) => acc + toNumber(pt.plan_inflows), 0);
  const horizonOutflows = series.reduce((acc, pt) => acc + toNumber(pt.scheduled_outflows), 0);

  const unpaidObligations = useMemo(
    () => obligations.filter((o) => !o.is_paid),
    [obligations]
  );
  const unpaidTotal = unpaidObligations.reduce((acc, o) => acc + toNumber(o.amount_value), 0);
  const criticalTotal = unpaidObligations
    .filter((o) => o.is_critical)
    .reduce((acc, o) => acc + toNumber(o.amount_value), 0);
  const flexibleTotal = Math.max(0, unpaidTotal - criticalTotal);

  const maxBalance = useMemo(() => {
    const peak = Math.max(
      startingBalance,
      safety * 2,
      ...series.map((pt) => toNumber(pt.base_balance))
    );
    return peak > 0 ? peak : 1;
  }, [series, startingBalance, safety]);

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
    () => series.find((pt) => pt.date === dueDate) ?? null,
    [series, dueDate]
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
    if (ok) {
      setTitle("");
      setCreateOpen(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 4 Compact Treasury KPI Cards — 100% live DB inflows, outflows, balance & coverage */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="card-surface card-surface-hover p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-600">Доступно сейчас</span>
            <span className="w-6 h-6 rounded-lg bg-slate-100 text-slate-700 inline-flex items-center justify-center shrink-0">
              <Wallet className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-bold text-lg tracking-tight text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(startingBalance)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums truncate">
            Факт ЮKassa:{" "}
            <span className="font-semibold text-emerald-700">+{formatRub(actualNet, true)}</span>
          </div>
        </div>

        <div className="card-surface card-surface-hover p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-600">
              Приход за {horizon} дн.
            </span>
            <span className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-700 inline-flex items-center justify-center shrink-0">
              <ArrowUpRight className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-bold text-lg tracking-tight text-emerald-700 tabular-nums whitespace-nowrap">
            +{formatRub(forecastExpectedIn + forecastPlanIn)}
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
            <span>База: {formatRub(forecastExpectedIn, true)}</span>
            <span className="text-slate-300">·</span>
            <span className="text-emerald-700 font-semibold">
              AI +{formatRub(forecastPlanIn, true)}
            </span>
          </div>
        </div>

        <div className="card-surface card-surface-hover p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-600">
              Списания ({horizon} дн.)
            </span>
            <span className="w-6 h-6 rounded-lg bg-rose-50 text-rose-700 inline-flex items-center justify-center shrink-0">
              <ArrowDownRight className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-bold text-lg tracking-tight text-rose-700 tabular-nums whitespace-nowrap">
            −{formatRub(totalOutRef)}
          </div>
          <div className="mt-1 text-[11px] text-slate-600 tabular-nums whitespace-nowrap truncate">
            Критичных:{" "}
            <span className="font-semibold text-slate-900">{formatRub(criticalTotal, true)}</span>
          </div>
        </div>

        <div className="card-surface card-surface-hover p-3.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-600">Покрытие календаря</span>
            <span
              className={`text-xs font-bold tabular-nums px-1.5 py-0.5 rounded-md ${
                coveragePct >= 100
                  ? "bg-emerald-50 text-emerald-700"
                  : coveragePct >= 60
                    ? "bg-amber-50 text-amber-800"
                    : "bg-rose-50 text-rose-700"
              }`}
            >
              {coveragePct}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden my-2">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                coveragePct >= 100
                  ? "bg-emerald-500"
                  : coveragePct >= 60
                    ? "bg-amber-500"
                    : "bg-rose-500"
              }`}
              style={{ width: `${coveragePct}%` }}
            />
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums whitespace-nowrap truncate">
            {forecast?.cash_gap_alert.has_gap ? (
              <span className="text-rose-700 font-medium">
                Пик {formatShortDate(forecast.cash_gap_alert.worst_gap_date)}: −
                {formatRub(forecast.cash_gap_alert.max_deficit_amount, true)}
              </span>
            ) : (
              <span className="text-emerald-700 font-medium">
                Выше резерва ({formatRub(safety, true)})
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 14-Day Treasury Liquidity Grid + Selected Day Accounting Strip */}
      <div className="card-surface p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-sm text-slate-900">
              Сетка платёжного календаря на {horizon} дней
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Выберите дату для детальной формулы остатка или быстрого планирования списания
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              Списание
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-200 ring-1 ring-rose-300" />
              Ниже резерва ({formatCompactRub(safety)})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              Выше резерва
            </span>
          </div>
        </div>

        {/* 7-column 2-week structured grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
          {series.map((pt, idx) => {
            const bal = toNumber(pt.base_balance);
            const inc = toNumber(pt.expected_inflows);
            const planInc = toNumber(pt.plan_inflows);
            const totalIn = inc + planInc;
            const out = toNumber(pt.scheduled_outflows);
            const isGap = bal < safety;
            const isNegative = bal < 0;
            const gapToReserve = isGap ? safety - bal : 0;
            const isOutflowDay = out > 0;
            const isSelected = pt.date === dueDate;
            const dayObsCount = (obligationsByDate.get(pt.date) ?? []).length;
            const liqPct = isNegative
              ? 100
              : Math.max(8, Math.min(100, Math.round((bal / maxBalance) * 100)));

            return (
              <button
                key={pt.date}
                type="button"
                aria-pressed={isSelected}
                onClick={() => {
                  setDateTouched(true);
                  setDueDate(pt.date);
                }}
                className={`group relative text-left p-2.5 rounded-xl border min-h-[96px] flex flex-col justify-between transition ${
                  isOutflowDay && isGap
                    ? "bg-rose-50/90 border-rose-300 hover:border-rose-400"
                    : isGap
                      ? "bg-rose-50/35 border-rose-200/75 hover:border-rose-300"
                      : isOutflowDay
                        ? "bg-amber-50/60 border-amber-200 hover:border-amber-300"
                        : "bg-white border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/60"
                } ${
                  isSelected
                    ? "ring-2 ring-blue-500/80 ring-offset-1 border-blue-400 shadow-sm z-10"
                    : ""
                }`}
              >
                {/* Row 1: Date + Weekday / Outflow count badge */}
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-[11px] font-bold text-slate-900 whitespace-nowrap">
                      {formatShortDate(pt.date)}
                    </span>
                    {idx === 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" title="Сегодня" />
                    )}
                  </div>
                  {dayObsCount > 0 ? (
                    <span
                      title={`Запланировано списаний: ${dayObsCount}`}
                      className="px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-bold leading-none shrink-0"
                    >
                      {dayObsCount}
                    </span>
                  ) : (
                    <span className="text-[10px] uppercase text-slate-400 font-semibold">
                      {weekdayShortRu(pt.date)}
                    </span>
                  )}
                </div>

                {/* Row 2: Cash movement pills (only real non-zero movements) */}
                <div className="my-1 flex flex-col gap-0.5 min-h-[26px] justify-center">
                  {totalIn >= 1 && (
                    <span className="text-[10px] font-semibold text-emerald-700 tabular-nums whitespace-nowrap leading-tight">
                      {formatCompactRub(totalIn, true)}
                    </span>
                  )}
                  {isOutflowDay && (
                    <span className="inline-flex items-center self-start px-1.5 py-0.5 rounded bg-rose-100/90 text-rose-800 text-[10px] font-bold tabular-nums whitespace-nowrap leading-none">
                      {formatCompactRub(-out)}
                    </span>
                  )}
                  {totalIn < 1 && !isOutflowDay && (
                    <span className="text-[10px] text-slate-400 leading-tight">
                      {isGap ? `−${formatCompactRub(gapToReserve)} рез.` : "без движений"}
                    </span>
                  )}
                </div>

                {/* Row 3: Ending balance + thin liquidity bar */}
                <div>
                  <div className="flex items-baseline justify-between gap-1">
                    <span
                      className={`text-xs font-bold tabular-nums whitespace-nowrap ${
                        isNegative
                          ? "text-rose-700"
                          : isGap
                            ? "text-rose-800"
                            : "text-slate-900"
                      }`}
                    >
                      {formatCompactRub(bal)}
                    </span>
                    {isOutflowDay && isGap && (
                      <span className="text-[9px] font-semibold text-rose-700 tabular-nums whitespace-nowrap">
                        −{Math.round(gapToReserve / 1000)}k
                      </span>
                    )}
                  </div>
                  <div className="mt-1 h-1 w-full rounded-full bg-slate-200/70 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        isNegative
                          ? "bg-rose-600"
                          : isGap
                            ? "bg-rose-400"
                            : "bg-emerald-500"
                      }`}
                      style={{ width: `${liqPct}%` }}
                    />
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Day Accounting Equation Bar (100% live DB breakdown) */}
        <div className="rounded-xl bg-slate-50/90 border border-slate-200/90 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-white border border-slate-200 inline-flex items-center justify-center shrink-0">
                <CalendarDays className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              </span>
              <div>
                <div className="text-xs font-bold text-slate-900 leading-tight">
                  {formatFullDate(dueDate)}
                </div>
                <div className="text-[10px] text-slate-500">
                  {selectedDayObs.length > 0
                    ? `Списаний на дату: ${selectedDayObs.length}`
                    : "Плановых списаний на выбранную дату нет"}
                </div>
              </div>
              {selectedDayPoint && toNumber(selectedDayPoint.base_balance) < safety && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-rose-800 text-[11px] font-semibold tabular-nums">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  Дефицит до резерва: −
                  {formatRub(safety - toNumber(selectedDayPoint.base_balance))}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selectedDayObs.map((ob) => (
                <span
                  key={ob.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-800 text-[11px] font-semibold tabular-nums"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
                  {ob.title}: −{formatRub(ob.amount_value)}
                </span>
              ))}
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold inline-flex items-center gap-1 transition whitespace-nowrap"
              >
                <Plus className="w-3 h-3" style={{ color: "var(--accent)" }} />
                Запланировать на {formatShortDate(dueDate)}
              </button>
            </div>
          </div>

          {selectedDayPoint && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200/80">
              <div className="rounded-lg bg-white border border-slate-200/70 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                  Начало дня
                </div>
                <div className="mt-0.5 text-xs font-bold text-slate-900 tabular-nums">
                  {formatRub(selectedDayPoint.opening_balance)}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-slate-200/70 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                  + Приход
                </div>
                <div className="mt-0.5 text-xs font-bold text-emerald-700 tabular-nums">
                  +{formatRub(selectedDayPoint.expected_inflows)}
                  {toNumber(selectedDayPoint.plan_inflows) > 0 && (
                    <span className="ml-1 text-[10px] font-semibold text-emerald-600">
                      (AI +{formatRub(selectedDayPoint.plan_inflows, true)})
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-slate-200/70 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                  − Расход
                </div>
                <div className="mt-0.5 text-xs font-bold text-rose-700 tabular-nums">
                  −{formatRub(selectedDayPoint.scheduled_outflows)}
                </div>
              </div>
              <div
                className={`rounded-lg border px-3 py-2 ${
                  toNumber(selectedDayPoint.base_balance) < safety
                    ? "bg-rose-50/80 border-rose-200"
                    : "bg-emerald-50/50 border-emerald-200/80"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                  = Остаток дня
                </div>
                <div
                  className={`mt-0.5 text-xs font-bold tabular-nums ${
                    toNumber(selectedDayPoint.base_balance) < safety
                      ? "text-rose-800"
                      : "text-emerald-800"
                  }`}
                >
                  {formatRub(selectedDayPoint.base_balance)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Full-Width Obligations Ledger (zero asymmetric dead space) */}
      <div className="card-surface overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <h3 className="font-display font-bold text-sm text-slate-900">
              План обязательных платежей
            </h3>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold tabular-nums">
              {filteredObligations.length}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-[11px]">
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
                  className={`px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap ${
                    filter === tab.id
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
              onClick={() => setCreateOpen(true)}
              className="h-8 px-3 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Новый платёж
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredObligations.length === 0 ? (
            <div className="py-10 px-5 text-center text-xs text-slate-500">
              По выбранному фильтру обязательств нет.
            </div>
          ) : (
            filteredObligations.map((ob) => {
              const isSelectedDate = ob.due_date === dueDate && !ob.is_paid;
              const { day, month } = splitDayMonthRu(ob.due_date);
              return (
                <div
                  key={ob.id}
                  className={`px-5 py-3 flex flex-wrap md:flex-nowrap items-center justify-between gap-3 transition-colors ${
                    ob.is_paid
                      ? "bg-slate-50/70 opacity-70"
                      : isSelectedDate
                        ? "bg-blue-50/40"
                        : "hover:bg-slate-50/80"
                  }`}
                >
                  {/* Date Badge + Title + Meta */}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => {
                        setDateTouched(true);
                        setDueDate(ob.due_date);
                      }}
                      title={`Показать ${formatFullDate(ob.due_date)} в сетке`}
                      className={`w-10 h-10 rounded-xl border flex flex-col items-center justify-center shrink-0 transition ${
                        ob.is_paid
                          ? "bg-slate-100 border-slate-200 text-slate-500"
                          : isSelectedDate
                            ? "bg-blue-600 border-blue-600 text-white shadow-xs"
                            : ob.is_critical
                              ? "bg-rose-50 border-rose-200 text-rose-800 hover:border-rose-300"
                              : "bg-slate-50 border-slate-200 text-slate-800 hover:border-slate-300"
                      }`}
                    >
                      <span className="text-xs font-bold leading-none tabular-nums">{day}</span>
                      <span
                        className={`text-[9px] uppercase font-semibold mt-0.5 leading-none ${
                          isSelectedDate ? "text-blue-100" : "opacity-75"
                        }`}
                      >
                        {month}
                      </span>
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`font-semibold text-xs truncate ${
                            ob.is_paid ? "line-through text-slate-500" : "text-slate-900"
                          }`}
                        >
                          {ob.title}
                        </span>
                        {ob.is_critical && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-50 border border-rose-200/80 text-rose-700 text-[10px] font-semibold shrink-0">
                            <Lock className="w-2.5 h-2.5" />
                            Критичный
                          </span>
                        )}
                        {ob.is_paid && (
                          <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-emerald-700 text-[10px] font-semibold shrink-0">
                            Оплачен
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-600">{ob.category_name}</span>
                        <span className="text-slate-300">·</span>
                        <span>{formatRecurrence(ob.recurrence)}</span>
                        <span className="text-slate-300">·</span>
                        <span className="tabular-nums">{formatFullDate(ob.due_date)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Single-Line Right Controls: Amount + Actions */}
                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
                    <span
                      className={`font-bold text-[13px] tabular-nums whitespace-nowrap min-w-[96px] text-right ${
                        ob.is_paid ? "text-slate-500 line-through" : "text-rose-700"
                      }`}
                    >
                      −{formatRub(ob.amount_value)}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {!ob.is_paid ? (
                        <>
                          {ob.is_critical ? (
                            <span
                              title="Защищено PolicyGuard — критичные выплаты (ФОТ/налоги) нельзя переносить или удалять"
                              className="h-7 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500 inline-flex items-center gap-1 cursor-not-allowed select-none"
                            >
                              <ShieldCheck className="w-3 h-3 text-slate-400" />
                              PolicyGuard
                            </span>
                          ) : (
                            <div className="inline-flex rounded-lg border border-slate-200 bg-white overflow-hidden divide-x divide-slate-200">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, -3)}
                                title="Сдвинуть раньше на 3 дня"
                                className="h-7 px-2 hover:bg-slate-50 text-[11px] font-medium text-slate-700 transition"
                              >
                                −3д
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, 3)}
                                title="Отложить на +3 дня"
                                className="h-7 px-2 hover:bg-slate-50 text-[11px] font-medium text-slate-700 transition"
                              >
                                +3д
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void onShiftObligation(ob, 7)}
                                title="Отложить на +7 дней"
                                className="h-7 px-2 hover:bg-slate-50 text-[11px] font-medium text-slate-700 transition"
                              >
                                +7д
                              </button>
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void onTogglePaid(ob, true)}
                            className="h-7 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/70 text-emerald-800 text-[11px] font-semibold inline-flex items-center gap-1 transition"
                          >
                            <Check className="w-3 h-3" />
                            Оплачен
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onTogglePaid(ob, false)}
                          className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 transition"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Вернуть
                        </button>
                      )}
                      {(!ob.is_critical || ob.is_paid) && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onDeleteObligation(ob.id)}
                          title="Удалить обязательство"
                          aria-label={`Удалить обязательство ${ob.title}`}
                          className="h-7 w-7 rounded-lg border border-transparent hover:border-rose-200 hover:bg-rose-50 text-slate-400 hover:text-rose-700 inline-flex items-center justify-center transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Summary Footer Strip */}
        <div className="px-5 py-3 bg-slate-50/90 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Критичные (ФОТ/налоги):{" "}
              <strong className="text-slate-900">−{formatRub(criticalTotal, true)}</strong>
            </span>
            <span className="text-slate-300">·</span>
            <span>
              Гибкие (можно сдвинуть):{" "}
              <strong className="text-slate-900">−{formatRub(flexibleTotal, true)}</strong>
            </span>
          </div>
          <span className="font-bold text-rose-700">
            Итого к оплате: −{formatRub(unpaidTotal, true)}
          </span>
        </div>
      </div>

      {/* Add Planned Payment Modal (clean 1-row category chips, segmented recurrence, PolicyGuard switch) */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="card-surface w-full max-w-md p-5 flex flex-col gap-3.5 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
                <h3 className="font-display font-bold text-sm text-slate-900">
                  Новый плановый платёж
                </h3>
                <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md tabular-nums">
                  {formatShortDate(dueDate)}
                </span>
              </div>
              <button
                type="button"
                aria-label="Закрыть окно добавления платежа"
                onClick={() => setCreateOpen(false)}
                className="h-7 w-7 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-800 inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label htmlFor="ob-title" className="text-[11px] font-semibold text-slate-700">
                Название платежа
              </label>
              <input
                id="ob-title"
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Напр. Налог УСН или Аренда офиса"
                className="w-full h-9 rounded-lg border border-slate-200 bg-slate-50/60 focus:bg-white px-3 text-xs text-slate-900 placeholder:text-slate-400 ui-input"
                required
              />
            </div>

            {/* Category Interactive Chips — all 5 fit cleanly on a single row */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-700 block">Категория</span>
              <div className="flex flex-wrap gap-1.5">
                {OBLIGATION_CATEGORIES.map((cat) => {
                  const active = category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategory(cat)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition ${
                        active
                          ? "bg-slate-900 border-slate-900 text-white shadow-xs"
                          : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300"
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Recurrence Segmented Control */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-700 block">Регулярность</span>
              <div className="grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 text-[11px]">
                {RECURRENCE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={recurrence === opt.id}
                    onClick={() => setRecurrence(opt.id)}
                    className={`py-1.5 rounded-md font-semibold transition ${
                      recurrence === opt.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Date + Amount */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="ob-date" className="text-[11px] font-semibold text-slate-700">
                  Дата списания
                </label>
                <input
                  id="ob-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => {
                    setDateTouched(true);
                    setDueDate(e.target.value);
                  }}
                  className="w-full h-9 rounded-lg border border-slate-200 bg-slate-50/60 focus:bg-white px-2.5 text-xs tabular-nums ui-input"
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="ob-amount" className="text-[11px] font-semibold text-slate-700">
                  Сумма (₽)
                </label>
                <input
                  id="ob-amount"
                  type="text"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full h-9 rounded-lg border border-slate-200 bg-slate-50/60 focus:bg-white px-3 text-xs font-semibold tabular-nums ui-input"
                  required
                />
              </div>
            </div>

            {/* PolicyGuard Protection Toggle Card */}
            <button
              type="button"
              role="switch"
              aria-checked={isCritical}
              onClick={() => setIsCritical((v) => !v)}
              className={`w-full rounded-xl border px-3 py-2.5 text-left flex items-center justify-between gap-2.5 transition ${
                isCritical
                  ? "bg-rose-50/70 border-rose-200 text-rose-900"
                  : "bg-slate-50/70 border-slate-200 text-slate-700 hover:bg-slate-100/70"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Lock
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isCritical ? "text-rose-600" : "text-slate-400"
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold leading-tight">
                    Критичный платёж (PolicyGuard)
                  </div>
                  <div className="text-[10px] opacity-80 leading-tight mt-0.5">
                    {isCritical
                      ? "Запрещено сдвигать или удалять"
                      : "Гибкий — можно переносить при разрыве"}
                  </div>
                </div>
              </div>
              <span
                aria-hidden="true"
                className={`w-8 h-4.5 rounded-full p-0.5 transition-colors inline-flex items-center shrink-0 ${
                  isCritical ? "bg-rose-600 justify-end" : "bg-slate-300 justify-start"
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full bg-white shadow-xs" />
              </span>
            </button>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={busyAction}
                className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Добавить в календарь
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
