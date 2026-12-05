"use client";

import React from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatRub, formatShortDate, toNumber } from "@/lib/format";
import type {
  ActionPlanOut,
  AnalyticsSummary,
  ForecastOut,
  NavTab,
  ObligationOut,
  TransactionRow,
} from "@/lib/types";

interface OverviewScreenProps {
  analytics: AnalyticsSummary | null;
  forecast: ForecastOut | null;
  obligations: ObligationOut[];
  transactions: TransactionRow[];
  activePlan: ActionPlanOut | null;
  onApprovePlan: (planId: string) => void;
  onVerifyPlan: (planId: string) => void;
  onGeneratePlan: () => void;
  busyAction: boolean;
  onNavigate: (tab: NavTab) => void;
}

export function OverviewScreen({
  analytics,
  forecast,
  obligations,
  transactions,
  activePlan,
  onApprovePlan,
  onVerifyPlan,
  onGeneratePlan,
  busyAction,
  onNavigate,
}: OverviewScreenProps) {
  const hasGap = forecast?.cash_gap_alert.has_gap ?? false;
  const startingBalance = toNumber(forecast?.starting_balance);
  const safetyBuffer = toNumber(forecast?.safety_buffer);
  const safeWithdrawal = Math.max(0, startingBalance - safetyBuffer);

  const chartData = (analytics?.daily_series ?? []).slice(-14).map((p) => ({
    day: formatShortDate(p.date),
    inflow: toNumber(p.inflow),
    refunds: toNumber(p.refunds),
  }));
  const hasNonZeroDaily = chartData.some((d) => d.inflow > 0 || d.refunds > 0);

  const upcomingObs = obligations.filter((o) => !o.is_paid).slice(0, 4);
  const recentTx = transactions.slice(0, 4);

  return (
    <div className="space-y-5">
      {/* Cash-Gap Status Banner */}
      {hasGap && forecast ? (
        <div className="rounded-xl border border-red-200 bg-red-50/90 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-sm text-red-900">
                Обнаружен риск кассового разрыва {formatShortDate(forecast.cash_gap_alert.first_gap_date)}:{" "}
                <span className="font-mono tabular-nums whitespace-nowrap">
                  −{formatRub(forecast.cash_gap_alert.max_deficit_amount)}
                </span>{" "}
                ниже резерва ({formatRub(forecast.safety_buffer)})
              </div>
              <div className="text-xs text-red-700 mt-0.5">
                Критичные обязательства (ФОТ/налоги) заблокированы PolicyGuard от переноса — закройте разрыв
                проактивным планом Cash-Guard ниже.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("forecast")}
            className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            Открыть 3 сценария
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-5 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-emerald-900 text-sm font-medium">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>
              Кассового разрыва на горизонте {forecast?.horizon_days ?? 14} дн. нет — прогнозный минимум
              выше неснижаемого резерва ({formatRub(forecast?.safety_buffer)}).
            </span>
          </div>
          <button
            type="button"
            onClick={onGeneratePlan}
            disabled={busyAction}
            className="h-8 px-3 rounded-lg bg-white border border-emerald-200 text-emerald-700 hover:bg-emerald-100/60 text-xs font-semibold shrink-0"
          >
            Обновить план Cash-Guard
          </button>
        </div>
      )}

      {/* 4 KPI Cards with overflow-hidden top color strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-stretch">
        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: "var(--accent)" }} />
          <div className="text-xs font-medium text-slate-500">Доступно на счёте</div>
          <div className="mt-2 font-mono font-bold text-2xl text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.starting_balance ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Безопасный вывод:{" "}
            <span className="font-mono font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
              {formatRub(safeWithdrawal)}
            </span>
          </div>
        </div>

        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-[3px] bg-emerald-500" />
          <div className="text-xs font-medium text-slate-500">Чистая выручка (Net)</div>
          <div className="mt-2 font-mono font-bold text-2xl text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(analytics?.net_revenue ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Конверсия:{" "}
            <span className="font-mono font-semibold text-slate-800 tabular-nums">
              {analytics?.conversion_rate_pct ?? "0.00"}%
            </span>{" "}
            · СБП: {analytics?.sbp_share_pct ?? "0.00"}%
          </div>
        </div>

        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div
            className={`absolute top-0 left-0 right-0 h-[3px] ${hasGap ? "bg-red-500" : "bg-indigo-500"}`}
          />
          <div className="text-xs font-medium text-slate-500">
            Минимум за {forecast?.horizon_days ?? 14} дней
          </div>
          <div
            className={`mt-2 font-mono font-bold text-2xl tabular-nums whitespace-nowrap ${
              hasGap ? "text-red-600" : "text-slate-900"
            }`}
          >
            {formatRub(forecast?.cash_gap_alert.min_base_balance ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {hasGap
              ? `Пик риска: ${formatShortDate(forecast?.cash_gap_alert.worst_gap_date)}`
              : `Резерв соблюдён (≥ ${formatRub(forecast?.safety_buffer ?? 0)})`}
          </div>
        </div>

        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-[3px] bg-amber-500" />
          <div className="text-xs font-medium text-slate-500">Спасённый GMV и возвраты</div>
          <div className="mt-2 font-mono font-bold text-2xl text-emerald-700 tabular-nums whitespace-nowrap">
            +{formatRub(analytics?.rescued_gmv_rub ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            К дожиму СБП:{" "}
            <span className="font-mono font-semibold text-amber-700 tabular-nums whitespace-nowrap">
              {formatRub(analytics?.recoverable_declines_rub ?? 0)}
            </span>{" "}
            · Возвраты: {formatRub(analytics?.refunds_total ?? 0)}
          </div>
        </div>
      </div>

      {/* PROACTIVE CASH-GUARD HITL CARD RIGHT ON SCREEN 1 */}
      <section className="card-surface p-5 border-l-4" style={{ borderLeftColor: "var(--accent)" }}>
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="space-y-1 min-w-0">
            <div className="inline-flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-50 text-blue-700 inline-flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                Проактивный агент Cash-Guard · HITL
              </span>
              {activePlan && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-slate-100 text-slate-600">
                  статус: {activePlan.status}
                </span>
              )}
            </div>
            <h2 className="font-display font-bold text-base text-slate-900">
              Антикризисный план возврата выручки через MCP ЮKassa
            </h2>
            <p className="text-xs text-slate-600">
              {activePlan?.llm_summary ??
                "Агент проверит прогноз, найдёт технические отказы карт (3d_secure_failed / card_expired) и применит правила CFO из памяти DAGGER."}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activePlan && activePlan.items.some((i) => i.execution_status === "queued") && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => onApprovePlan(activePlan.id)}
                className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Одобрить и выставить (MCP)
              </button>
            )}
            {activePlan && activePlan.items.some((i) => i.execution_status === "created") && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => onVerifyPlan(activePlan.id)}
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? "animate-spin" : ""}`} />
                Проверить оплаты и чеки
              </button>
            )}
            <button
              type="button"
              disabled={busyAction}
              onClick={onGeneratePlan}
              className="h-9 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700"
            >
              Пересобрать план
            </button>
          </div>
        </div>

        {activePlan && activePlan.items.length > 0 ? (
          <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-3">
            {activePlan.items.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 flex flex-col justify-between gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-slate-900 truncate">
                        {item.counterparty_slug}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-blue-50 text-blue-700">
                        {item.action_kind}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          item.execution_status === "paid"
                            ? "bg-emerald-100 text-emerald-800"
                            : item.execution_status === "created"
                              ? "bg-amber-100 text-amber-800"
                              : item.execution_status === "failed"
                                ? "bg-red-100 text-red-700"
                                : "bg-slate-200 text-slate-700"
                        }`}
                      >
                        {item.execution_status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1 line-clamp-2">{item.description}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono font-bold text-sm text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRub(item.final_amount)}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      скидка {item.discount_pct}%
                    </div>
                  </div>
                </div>

                {item.memory_badge_reason && (
                  <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-100 text-emerald-800">
                    {item.memory_badge_reason}
                  </div>
                )}

                {item.payment_link && (
                  <a
                    href={item.payment_link}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1"
                  >
                    Открыть платёжную ссылку ЮKassa
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 text-xs text-slate-500">
            Нажмите «Пересобрать план» или «Проверить риск автономно», чтобы агент собрал черновики
            счетов и СБП-дожима.
          </div>
        )}
      </section>

      {/* Main 2:1 Grid: Daily Chart + Right Column */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
        <div className="xl:col-span-2 card-surface p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                Поступления и возвраты (ЮKassa MCP)
              </h3>
              <p className="text-xs text-slate-500">Точные дневные корзины в Decimal</p>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" />
                Поступления
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                Возвраты
              </span>
            </div>
          </div>

          <div className="h-[260px] w-full relative">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "#64748B" }} />
                <YAxis
                  tick={{ fontSize: 11, fill: "#64748B" }}
                  domain={hasNonZeroDaily ? ["auto", "auto"] : [0, 20000]}
                  ticks={hasNonZeroDaily ? undefined : [0, 10000, 20000]}
                  tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
                />
                <Tooltip formatter={(value: number) => formatRub(value)} />
                <Bar dataKey="inflow" name="Поступления" fill="#2563EB" radius={[6, 6, 0, 0]} />
                <Bar dataKey="refunds" name="Возвраты" fill="#F43F5E" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {!hasNonZeroDaily && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6">
                <span className="px-3 py-1.5 rounded-lg bg-white/90 border border-slate-200 text-xs text-slate-500 shadow-sm">
                  Оплаченных поступлений за период пока нет — ожидаются подтверждения платежей
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Upcoming Obligations + Recent Payments */}
        <div className="space-y-5 flex flex-col">
          <div className="card-surface p-5 flex-1">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-sm text-slate-900">Ближайшие списания</h3>
              <button
                type="button"
                onClick={() => onNavigate("calendar")}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Календарь →
              </button>
            </div>
            <div className="space-y-2.5">
              {upcomingObs.length === 0 ? (
                <div className="text-xs text-slate-400">Нет запланированных списаний</div>
              ) : (
                upcomingObs.map((ob) => (
                  <div
                    key={ob.id}
                    className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-slate-100 last:border-0"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 truncate">{ob.title}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatShortDate(ob.due_date)} · {ob.category_name}
                        {ob.is_critical ? " · Критичный" : ""}
                      </div>
                    </div>
                    <div className="font-mono font-semibold text-rose-600 tabular-nums whitespace-nowrap">
                      −{formatRub(ob.amount_value)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="card-surface p-5 flex-1">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display font-bold text-sm text-slate-900">Последние операции</h3>
              <button
                type="button"
                onClick={() => onNavigate("operations")}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Все →
              </button>
            </div>
            <div className="space-y-2.5">
              {recentTx.length === 0 ? (
                <div className="text-xs text-slate-400">Нажмите «Обновить» для синка MCP</div>
              ) : (
                recentTx.map((tx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-slate-100 last:border-0"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 truncate">
                        {tx.description || tx.id.slice(0, 12)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {tx.dds_category_name} · {tx.status}
                      </div>
                    </div>
                    <div
                      className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
                        tx.status === "succeeded"
                          ? "text-emerald-700"
                          : tx.status === "canceled"
                            ? "text-rose-600"
                            : "text-amber-600"
                      }`}
                    >
                      {formatRub(tx.amount_value)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
