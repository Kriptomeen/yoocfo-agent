"use client";

import React, { useState } from "react";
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
import { formatRub, formatShortDate, toNumber } from "@/lib/format";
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

  const seriesData = (forecast?.series ?? []).map((pt) => ({
    day: formatShortDate(pt.date),
    pessimistic: toNumber(pt.pessimistic_balance),
    base: toNumber(pt.base_balance),
    optimistic: toNumber(pt.optimistic_balance),
  }));

  const pieData = (analytics?.by_dds_category ?? []).map((c) => ({
    name: c.name,
    value: toNumber(c.amount),
  }));

  const recoverableTotal = toNumber(analytics?.recoverable_declines_rub);
  const projectedMonthlyGmv = Math.round((recoverableTotal * recoveryRatePct) / 100);
  const projectedAnnualGmv = projectedMonthlyGmv * 12;

  const planPct = Math.min(100, Math.max(0, toNumber(forecast?.revenue_plan.completion_pct)));

  return (
    <div className="space-y-5">
      {/* Revenue Plan Progress */}
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div>
            <h2 className="font-display font-bold text-sm text-slate-900">
              Выполнение месячного плана чистой выручки (Net)
            </h2>
            <p className="text-xs text-slate-500">
              Run-rate: {formatRub(forecast?.revenue_plan.historical_daily_run_rate ?? 0)}/день ·
              Нужно: {formatRub(forecast?.revenue_plan.required_daily_net ?? 0)}/день
            </p>
          </div>
          <div className="font-mono text-sm font-bold text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.revenue_plan.actual_net_to_date ?? 0)} /{" "}
            {formatRub(forecast?.revenue_plan.target_amount ?? 0)} ({planPct.toFixed(1)}%)
          </div>
        </div>
        <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
          <div
            className="h-full rounded-full transition-all"
            style={{ width: `${planPct}%`, backgroundColor: "var(--accent)" }}
          />
        </div>
      </div>

      {/* 1x2 Row: DDS Donut + 3-Scenario Forecast */}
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
                <span className="font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {formatRub(cat.amount)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="xl:col-span-2 card-surface p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                3-сценарный прогноз остатка ({forecast?.horizon_days ?? 14} дней)
              </h3>
              <p className="text-xs text-slate-500">
                Красная пунктирная линия — неснижаемый резерв ({formatRub(forecast?.safety_buffer ?? 0)})
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> AI-план
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-600" /> Базовый
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-slate-400" /> Стресс
              </span>
            </div>
          </div>

          <div className="h-[270px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={seriesData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "#64748B" }} />
                <YAxis
                  tick={{ fontSize: 11, fill: "#64748B" }}
                  tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                />
                <Tooltip formatter={(val: number) => formatRub(val)} />
                <ReferenceLine
                  y={toNumber(forecast?.safety_buffer)}
                  stroke="#DC2626"
                  strokeDasharray="4 4"
                />
                <Area
                  type="monotone"
                  dataKey="optimistic"
                  name="AI-план"
                  stroke="#059669"
                  fill="#059669"
                  fillOpacity={0.1}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="base"
                  name="Базовый"
                  stroke="#2563EB"
                  fill="#2563EB"
                  fillOpacity={0.08}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="pessimistic"
                  name="Стресс"
                  stroke="#94A3B8"
                  fill="#94A3B8"
                  fillOpacity={0.04}
                  strokeWidth={1.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Incremental GMV Recovery Calculator + Benchmark */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        <div className="card-surface p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                Калькулятор спасённого инкрементального GMV (СБП)
              </h3>
              <p className="text-xs text-slate-500">
                Возврат технических отказов карт (3d_secure_failed / card_expired) — прямой рост оборота
                мерчанта и ЮKassa
              </p>
            </div>
            <Zap className="w-5 h-5 text-blue-600 shrink-0" />
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-slate-600">Конверсия дожима альтернативной ссылкой СБП</span>
              <span className="font-mono font-bold text-blue-700">{recoveryRatePct}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={95}
              step={5}
              value={recoveryRatePct}
              onChange={(e) => setRecoveryRatePct(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-blue-50/70 border border-blue-100 p-3.5">
              <div className="text-[11px] text-blue-700 font-medium">Доп. выручка / месяц</div>
              <div className="font-mono font-bold text-lg text-blue-950 tabular-nums whitespace-nowrap mt-1">
                +{formatRub(projectedMonthlyGmv)}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-100 p-3.5">
              <div className="text-[11px] text-emerald-700 font-medium">Прогноз GMV / год</div>
              <div className="font-mono font-bold text-lg text-emerald-950 tabular-nums whitespace-nowrap mt-1">
                +{formatRub(projectedAnnualGmv)}
              </div>
            </div>
          </div>
        </div>

        <div className="card-surface p-5 space-y-3">
          <h3 className="font-display font-bold text-sm text-slate-900">
            Сравнение «Вручную в Excel vs YooCFO Agent»
          </h3>
          <div className="divide-y divide-slate-100 text-xs">
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-slate-600">Свод ДДС и 14-дневного прогноза</span>
              <span className="font-mono font-semibold text-slate-900 text-right">
                {analytics?.benchmark_metrics.manual_dds_hours_per_week ?? "3–4 ч/нед"} →{" "}
                <span className="text-emerald-700">
                  {analytics?.benchmark_metrics.automated_sync_seconds ?? "< 3 сек"}
                </span>
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-slate-600">Реакция на технический отказ карты</span>
              <span className="font-mono font-semibold text-slate-900 text-right">
                {analytics?.benchmark_metrics.manual_decline_reaction ?? "2–3 дня"} →{" "}
                <span className="text-emerald-700">
                  {analytics?.benchmark_metrics.agent_decline_reaction ?? "60 сек (СБП)"}
                </span>
              </span>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <span className="text-slate-600">Подписка интегратора (Трек 2)</span>
              <span className="font-mono font-semibold text-blue-700 tabular-nums whitespace-nowrap">
                {formatRub(analytics?.benchmark_metrics.integrator_subscription_rub ?? "4900")}/мес
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Technical Declines Recovery + DAGGER Rules */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
        <div className="card-surface p-5">
          <h3 className="font-display font-bold text-sm text-slate-900 mb-3">
            Технические отказы карт — к дожиму на СБП
          </h3>
          {(analytics?.recoverable_declines ?? []).length === 0 ? (
            <div className="text-xs text-slate-400">
              Активных невосстановленных отказов 3d_secure_failed / card_expired нет.
            </div>
          ) : (
            <div className="space-y-2.5">
              {(analytics?.recoverable_declines ?? []).map((d) => (
                <div
                  key={d.payment_id}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {d.description || d.payment_id.slice(0, 14)}
                    </div>
                    <div className="text-[11px] text-rose-600 font-mono">
                      {d.cancellation_reason} · {formatShortDate(d.created_at)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono font-bold text-xs text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRub(d.amount_value)}
                    </span>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => onRecoverSbp(d.payment_id)}
                      className="h-8 px-2.5 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1"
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

        <div className="card-surface p-5">
          <div className="flex items-center gap-2 mb-3">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <h3 className="font-display font-bold text-sm text-slate-900">
              Правила CFO в когнитивной памяти (DAGGER / SQLite)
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
