"use client";

import React, { useMemo, useState } from "react";
import { ArrowUpRight, ShieldCheck, Zap } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatCancelReason, formatRub, formatShortDate, toNumber } from "@/lib/format";
import type { AnalyticsSummary, ForecastOut, MemoryRuleHit } from "@/lib/types";

interface ForecastScreenProps {
  analytics: AnalyticsSummary | null;
  forecast: ForecastOut | null;
  rules: MemoryRuleHit[];
  onRecoverSbp: (paymentId: string) => void;
  busyAction: boolean;
}

const PIE_COLORS = ["#2563EB", "#059669", "#4F46E5", "#D97706", "#64748B"];

export function ForecastScreen({
  analytics,
  forecast,
  rules,
  onRecoverSbp,
  busyAction,
}: ForecastScreenProps) {
  const [recoveryRatePct, setRecoveryRatePct] = useState<number>(60);
  const [customDeclinesBase, setCustomDeclinesBase] = useState<number | null>(null);

  const seriesData = useMemo(
    () =>
      (forecast?.series ?? []).map((pt) => ({
        day: formatShortDate(pt.date),
        pessimistic: toNumber(pt.pessimistic_balance),
        base: toNumber(pt.base_balance),
        optimistic: toNumber(pt.optimistic_balance),
      })),
    [forecast]
  );

  // Dual-color SVG gradient stop: above 0 -> positive accent, below 0 -> danger red deficit
  const zeroOffsetPct = useMemo(() => {
    if (seriesData.length === 0) return 0;
    const vals = seriesData.flatMap((d) => [d.base, d.optimistic, d.pessimistic]);
    const maxV = Math.max(...vals, 0);
    const minV = Math.min(...vals, 0);
    if (maxV <= 0) return 0;
    if (minV >= 0) return 100;
    return Math.round((maxV / (maxV - minV)) * 100);
  }, [seriesData]);

  const scenariosCoincide = useMemo(
    () =>
      seriesData.length > 0 &&
      seriesData.every((d) => d.base === d.optimistic && d.base === d.pessimistic),
    [seriesData]
  );

  const pieData = (analytics?.by_dds_category ?? []).map((c) => ({
    name: c.name,
    value: toNumber(c.amount),
  }));

  const actualRecoverable = toNumber(analytics?.recoverable_declines_rub);
  const isSimulatedBase = customDeclinesBase !== null || actualRecoverable <= 0;
  const effectiveDeclinesBase =
    customDeclinesBase !== null
      ? customDeclinesBase
      : actualRecoverable > 0
        ? actualRecoverable
        : 150000;
  const projectedMonthlyGmv = Math.round((effectiveDeclinesBase * recoveryRatePct) / 100);
  const projectedAnnualGmv = projectedMonthlyGmv * 12;

  const planPct = Math.min(100, Math.max(0, toNumber(forecast?.revenue_plan.completion_pct)));
  const projectedEom = toNumber(forecast?.revenue_plan.projected_month_end_net);
  const projectedGap = toNumber(forecast?.revenue_plan.projected_gap_to_target);

  return (
    <div className="space-y-5">
      {/* Revenue Plan Progress */}
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <div>
            <h2 className="font-display font-bold text-sm text-slate-900">
              Выполнение месячного плана чистой выручки (Net)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Текущий темп:{" "}
              <span className="font-semibold text-slate-700 tabular-nums">
                {formatRub(forecast?.revenue_plan.historical_daily_run_rate ?? 0, true)}/день
              </span>{" "}
              · Нужно:{" "}
              <span className="font-semibold text-slate-700 tabular-nums">
                {formatRub(forecast?.revenue_plan.required_daily_net ?? 0, true)}/день
              </span>{" "}
              · Прогноз к концу мес.:{" "}
              <span
                className={`font-semibold tabular-nums ${
                  projectedGap >= 0 ? "text-emerald-700" : "text-amber-700"
                }`}
              >
                {formatRub(projectedEom, true)}
              </span>
            </p>
          </div>
          <div className="text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.revenue_plan.actual_net_to_date ?? 0, true)} /{" "}
            {formatRub(forecast?.revenue_plan.target_amount ?? 0, true)}{" "}
            <span className="text-slate-500 font-semibold">({planPct.toFixed(0)}%)</span>
          </div>
        </div>
        <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${planPct}%`, backgroundColor: "var(--accent)" }}
          />
        </div>
      </div>

      {/* 1x2 Row: DDS Donut + 3-Scenario Forecast with Dual-Color Deficit Fill */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
        <div className="card-surface p-5 flex flex-col">
          <h3 className="font-display font-bold text-sm text-slate-900 mb-1">
            Структура выручки по ДДС
          </h3>
          <p className="text-xs text-slate-500 mb-3">Автоклассификация GigaChat + правила CFO</p>
          <div className="h-[220px] w-full relative">
            {pieData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={56}
                    outerRadius={84}
                    paddingAngle={2}
                  >
                    {pieData.map((_entry, idx) => (
                      <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(val: number) => formatRub(val)} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex flex-col items-center justify-center">
                <div className="w-[152px] h-[152px] rounded-full border-[18px] border-slate-100 flex items-center justify-center text-center px-3">
                  <span className="text-[11px] font-medium text-slate-400 leading-tight">
                    Нет оплаченных поступлений
                  </span>
                </div>
              </div>
            )}
          </div>
          <div className="space-y-1.5 mt-2">
            {(analytics?.by_dds_category ?? []).map((cat, idx) => (
              <div key={cat.code} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 min-w-0 truncate">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }}
                  />
                  <span className="truncate text-slate-700">{cat.name}</span>
                </span>
                <span className="font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {formatRub(cat.amount)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="xl:col-span-2 card-surface p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display font-bold text-sm text-slate-900">
                  3-сценарный прогноз остатка ({forecast?.horizon_days ?? 14} дней)
                </h3>
                {scenariosCoincide && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[10px] font-medium text-slate-600">
                    Сценарии совпадут до сборки плана AI
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Красная линия — неснижаемый резерв ({formatRub(forecast?.safety_buffer ?? 0)}) ·
                Зона ниже 0 — кассовый разрыв
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-4 border-t-2 border-dashed border-emerald-600" /> AI-план
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className="w-4 border-t-[2.5px]"
                  style={{ borderColor: "var(--accent)" }}
                />{" "}
                Базовый
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-4 border-t-2 border-dotted border-slate-600" /> Стресс
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-4 border-t-2 border-dashed border-red-600" /> Резерв
              </span>
            </div>
          </div>

          <div className="h-[270px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={seriesData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="cashSplitFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.18} />
                    <stop offset={`${zeroOffsetPct}%`} stopColor="var(--accent)" stopOpacity={0.04} />
                    <stop offset={`${zeroOffsetPct}%`} stopColor="#DC2626" stopOpacity={0.16} />
                    <stop offset="100%" stopColor="#DC2626" stopOpacity={0.28} />
                  </linearGradient>
                  <linearGradient id="cashSplitStroke" x1="0" y1="0" x2="0" y2="1">
                    <stop offset={`${zeroOffsetPct}%`} stopColor="var(--accent)" stopOpacity={1} />
                    <stop offset={`${zeroOffsetPct}%`} stopColor="#DC2626" stopOpacity={1} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "#64748B" }} />
                <YAxis
                  tick={{ fontSize: 11, fill: "#64748B" }}
                  tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                />
                <Tooltip formatter={(val: number) => formatRub(val)} />
                <ReferenceLine y={0} stroke="#94A3B8" strokeWidth={1} />
                <ReferenceLine
                  y={toNumber(forecast?.safety_buffer)}
                  stroke="#DC2626"
                  strokeDasharray="4 4"
                  ifOverflow="extendDomain"
                />
                <Area
                  type="monotone"
                  dataKey="optimistic"
                  name="AI-план"
                  stroke="#059669"
                  fill="none"
                  strokeDasharray="6 4"
                  strokeWidth={2.25}
                />
                <Area
                  type="monotone"
                  dataKey="base"
                  name="Базовый"
                  stroke="url(#cashSplitStroke)"
                  fill="url(#cashSplitFill)"
                  strokeWidth={2.5}
                />
                <Area
                  type="monotone"
                  dataKey="pessimistic"
                  name="Стресс"
                  stroke="#475569"
                  fill="none"
                  strokeDasharray="2 3"
                  strokeWidth={1.75}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Incremental GMV Recovery Calculator + Benchmark */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        <div className="card-surface p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display font-bold text-sm text-slate-900">
                  Калькулятор спасённого GMV через СБП
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                    isSimulatedBase
                      ? "bg-amber-50 text-amber-800 border border-amber-200"
                      : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  }`}
                >
                  {isSimulatedBase ? "Симуляция масштаба" : "Факт из ЮKassa"}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Дожим технических отказов карт — прямой рост оборота магазина и ЮKassa
              </p>
            </div>
            <Zap className="w-5 h-5 shrink-0" style={{ color: "var(--accent)" }} />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-600">База технических отказов карт / мес:</span>
              <div className="flex items-center gap-1.5">
                {actualRecoverable > 0 && (
                  <button
                    type="button"
                    onClick={() => setCustomDeclinesBase(null)}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold border transition ${
                      customDeclinesBase === null
                        ? "badge-accent"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    Факт ({Math.round(actualRecoverable / 1000)}k)
                  </button>
                )}
                {[150000, 500000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCustomDeclinesBase(preset)}
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold border transition ${
                      effectiveDeclinesBase === preset && isSimulatedBase
                        ? "badge-accent"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {preset / 1000}k ₽
                  </button>
                ))}
              </div>
            </div>
            <input
              type="range"
              min={10000}
              max={1000000}
              step={5000}
              value={effectiveDeclinesBase}
              onChange={(e) => setCustomDeclinesBase(Number(e.target.value))}
              className="w-full"
              style={{ accentColor: "var(--accent)" }}
            />
            <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
              <span>10 000 ₽</span>
              <span className="font-semibold text-slate-800">
                База отказов: {formatRub(effectiveDeclinesBase)}/мес
              </span>
              <span>1 000 000 ₽</span>
            </div>
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-slate-600">Конверсия дожима альтернативной ссылкой СБП</span>
              <span className="font-bold tabular-nums" style={{ color: "var(--accent)" }}>
                {recoveryRatePct}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={95}
              step={5}
              value={recoveryRatePct}
              onChange={(e) => setRecoveryRatePct(Number(e.target.value))}
              className="w-full"
              style={{ accentColor: "var(--accent)" }}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl p-3.5 badge-accent">
              <div className="text-[11px] font-medium opacity-90">Доп. выручка / месяц</div>
              <div className="font-bold text-lg text-slate-950 tabular-nums whitespace-nowrap mt-1">
                +{formatRub(projectedMonthlyGmv)}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3.5">
              <div className="text-[11px] text-emerald-700 font-medium">Прогноз GMV / год</div>
              <div className="font-bold text-lg text-emerald-950 tabular-nums whitespace-nowrap mt-1">
                +{formatRub(projectedAnnualGmv)}
              </div>
            </div>
          </div>
        </div>

        <div className="card-surface p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                Вручную в Excel vs YooCFO Agent
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Окупаемость для малого бизнеса с оборотом от 500 000 ₽/мес
              </p>
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-slate-700 font-medium">Свод ДДС и прогноза на 14 дней</span>
                <span className="inline-flex items-center gap-2.5 font-semibold whitespace-nowrap shrink-0 tabular-nums">
                  <span className="text-slate-500 line-through">
                    {analytics?.benchmark_metrics.manual_dds_hours_per_week ?? "3–4 ч/нед"}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-emerald-800">
                    {analytics?.benchmark_metrics.automated_sync_seconds ?? "< 3 сек"}
                  </span>
                </span>
              </div>
              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-slate-700 font-medium">Реакция на технический отказ карты</span>
                <span className="inline-flex items-center gap-2.5 font-semibold whitespace-nowrap shrink-0 tabular-nums">
                  <span className="text-slate-500 line-through">
                    {analytics?.benchmark_metrics.manual_decline_reaction ?? "2–3 дня"}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-emerald-800">
                    {analytics?.benchmark_metrics.agent_decline_reaction ?? "60 сек (СБП)"}
                  </span>
                </span>
              </div>
              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-slate-700 font-medium">Контроль скидок и чеков 54-ФЗ</span>
                <span className="inline-flex items-center gap-2.5 font-semibold whitespace-nowrap shrink-0">
                  <span className="text-slate-500 line-through">Вручную</span>
                  <span className="px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-emerald-800">
                    PolicyGuard + DAGGER
                  </span>
                </span>
              </div>
              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-slate-700 font-medium">Подписка интегратора (Трек 2)</span>
                <span
                  className="font-bold text-sm tabular-nums whitespace-nowrap shrink-0"
                  style={{ color: "var(--accent)" }}
                >
                  {formatRub(analytics?.benchmark_metrics.integrator_subscription_rub ?? "4900")}/мес
                </span>
              </div>
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-[11px] text-slate-600 flex items-center justify-between gap-2">
            <span>Потенциал окупаемости подписки за счёт дожима СБП:</span>
            <span className="font-bold text-emerald-700 tabular-nums whitespace-nowrap">
              ×{Math.max(1, Math.round(projectedMonthlyGmv / 4900))} в мес.
            </span>
          </div>
        </div>
      </div>

      {/* Technical Declines Recovery + CFO Rules */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        <div className="card-surface p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="font-display font-bold text-sm text-slate-900 mb-3">
              Технические отказы карт — к дожиму на СБП
            </h3>
            {(analytics?.recoverable_declines ?? []).length === 0 ? (
              <div className="text-xs text-slate-500">
                Активных невосстановленных отказов 3-D Secure или истёкших карт сейчас нет.
              </div>
            ) : (
              <div className="space-y-2.5">
                {(analytics?.recoverable_declines ?? []).map((d) => (
                  <div
                    key={d.payment_id}
                    className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-slate-900 leading-snug">
                        {d.description || d.payment_id.slice(0, 14)}
                      </div>
                      <div className="text-[11px] text-rose-700 font-medium mt-0.5">
                        {formatCancelReason(d.cancellation_reason)} · {formatShortDate(d.created_at)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-bold text-xs text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRub(d.amount_value)}
                      </span>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => onRecoverSbp(d.payment_id)}
                        className="h-8 px-3 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        Дожать СБП
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {(analytics?.recoverable_declines ?? []).length > 0 && (
            <div className="rounded-xl bg-amber-50/70 border border-amber-200/80 px-3.5 py-2.5 text-[11px] text-amber-900 flex items-center justify-between gap-2">
              <span>Кандидатов к мгновенному дожиму через СБП без 3-D Secure:</span>
              <span className="font-bold tabular-nums whitespace-nowrap">
                {(analytics?.recoverable_declines ?? []).length} · {formatRub(actualRecoverable)}
              </span>
            </div>
          )}
        </div>

        <div className="card-surface p-5">
          <div className="flex items-center gap-2 mb-3">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <h3 className="font-display font-bold text-sm text-slate-900">
              Активные правила CFO в памяти бизнеса
            </h3>
          </div>
          {rules.length === 0 ? (
            <div className="text-xs text-slate-400">
              Добавьте текстовые правила директора в разделе «Настройки и API».
            </div>
          ) : (
            <div className="space-y-2">
              {rules.map((r, i) => (
                <div
                  key={r.node_id ?? String(i)}
                  className="text-xs p-3 rounded-xl bg-emerald-50/70 border border-emerald-100 text-emerald-950"
                >
                  {r.text}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
