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
import {
  formatActionKind,
  formatCounterpartyDisplay,
  formatExecutionStatus,
  formatPaymentStatus,
  formatPct,
  formatPlanStatus,
  formatRub,
  formatShortDate,
  humanizeAgentText,
  humanizeFinancialText,
  toNumber,
} from "@/lib/format";
import type {
  ActionPlanOut,
  AnalyticsSummary,
  CounterpartyOut,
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
  counterparties: CounterpartyOut[];
  activePlan: ActionPlanOut | null;
  maxDiscountPct: number;
  onEditActionItem: (
    planId: string,
    itemId: number,
    payload: { selected?: boolean; discount_pct?: number; expires_hours?: number }
  ) => void;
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
  counterparties,
  activePlan,
  maxDiscountPct,
  onEditActionItem,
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

  const planHasItems = Boolean(activePlan && activePlan.items.length > 0);
  const planSummaryText =
    activePlan && activePlan.items.length > 0 && activePlan.llm_summary
      ? humanizeFinancialText(activePlan.llm_summary)
      : hasGap && forecast
        ? `Дефицит ${formatRub(forecast.cash_gap_alert.max_deficit_amount)} ожидается ${formatShortDate(forecast.cash_gap_alert.first_gap_date).replace(/\.$/, "")}. Агент автоматически отслеживает просроченные счета и технические отказы карт для дожима через СБП.`
        : "Агент мониторит прогноз остатка, технические отказы карт и просроченные счета с учётом правил CFO.";

  return (
    <div className="space-y-5">
      {/* Cash-Gap Status Banner — stays 1-row on 1280px */}
      {hasGap && forecast ? (
        <div className="rounded-xl border border-red-200 bg-red-50/90 px-5 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold text-sm text-red-900 leading-snug">
                {forecast.cash_gap_alert.worst_gap_date &&
                forecast.cash_gap_alert.worst_gap_date !== forecast.cash_gap_alert.first_gap_date ? (
                  <>
                    Пробой резерва с {formatShortDate(forecast.cash_gap_alert.first_gap_date)} · пик{" "}
                    {formatShortDate(forecast.cash_gap_alert.worst_gap_date)}:{" "}
                  </>
                ) : (
                  <>Риск кассового разрыва {formatShortDate(forecast.cash_gap_alert.first_gap_date)}: </>
                )}
                <span className="tabular-nums whitespace-nowrap font-bold">
                  −{formatRub(forecast.cash_gap_alert.max_deficit_amount)}
                </span>{" "}
                ниже резерва ({formatRub(forecast.safety_buffer)})
              </div>
              <div className="text-xs text-red-700/90 mt-0.5 leading-snug">
                Критичные выплаты (ФОТ и налоги) защищены PolicyGuard от переноса — закройте дефицит
                планом Cash-Guard ниже.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("forecast")}
            className="h-9 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
          >
            Открыть 3 сценария
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-5 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-emerald-900 text-sm font-medium min-w-0">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>
              Кассового разрыва на горизонте {forecast?.horizon_days ?? 14} дн. нет — прогнозный
              минимум выше резерва ({formatRub(forecast?.safety_buffer)}).
            </span>
          </div>
          <button
            type="button"
            onClick={onGeneratePlan}
            disabled={busyAction}
            className="h-8 px-3 rounded-lg bg-white border border-emerald-200 text-emerald-700 hover:bg-emerald-100/60 text-xs font-semibold shrink-0 whitespace-nowrap"
          >
            Обновить план Cash-Guard
          </button>
        </div>
      )}

      {/* 4 KPI Cards — unified sans tabular-nums typography */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-stretch">
        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div
            className="absolute top-0 left-0 right-0 h-[3px]"
            style={{ backgroundColor: "var(--accent)" }}
          />
          <div className="text-xs font-medium text-slate-500">Доступно на счёте</div>
          <div className="mt-2 font-bold text-2xl tracking-tight text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(forecast?.starting_balance ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500 whitespace-nowrap">
            Безопасный вывод:{" "}
            <span className="font-semibold text-emerald-700 tabular-nums">
              {formatRub(safeWithdrawal)}
            </span>
          </div>
        </div>

        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-[3px] bg-sky-500" />
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-slate-500">Чистая выручка (Net)</div>
            {forecast && toNumber(forecast.revenue_plan.target_amount) > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px] font-semibold tabular-nums whitespace-nowrap">
                План {Math.round(toNumber(forecast.revenue_plan.completion_pct))}%
              </span>
            )}
          </div>
          <div className="mt-2 font-bold text-2xl tracking-tight text-slate-900 tabular-nums whitespace-nowrap">
            {formatRub(analytics?.net_revenue ?? 0)}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
            <span className="whitespace-nowrap">
              Конверсия:{" "}
              <span className="font-semibold text-slate-800 tabular-nums">
                {formatPct(analytics?.conversion_rate_pct)}
              </span>
            </span>
            <span className="text-slate-300">·</span>
            <span className="whitespace-nowrap">
              СБП:{" "}
              <span className="font-semibold text-slate-800 tabular-nums">
                {formatPct(analytics?.sbp_share_pct)}
              </span>
            </span>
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
            className={`mt-2 font-bold text-2xl tracking-tight tabular-nums whitespace-nowrap ${
              hasGap ? "text-red-600" : "text-slate-900"
            }`}
          >
            {formatRub(forecast?.cash_gap_alert.min_base_balance ?? 0)}
          </div>
          <div className="mt-2 text-xs text-slate-500 whitespace-nowrap">
            {hasGap
              ? `Пик риска: ${formatShortDate(forecast?.cash_gap_alert.worst_gap_date)}`
              : `Резерв соблюдён (≥ ${formatRub(forecast?.safety_buffer ?? 0)})`}
          </div>
        </div>

        <div className="card-surface relative overflow-hidden p-5 flex flex-col justify-between">
          <div className="absolute top-0 left-0 right-0 h-[3px] bg-amber-500" />
          <div className="text-xs font-medium text-slate-500">Спасённый GMV и возвраты</div>
          <div className="mt-2 font-bold text-2xl tracking-tight text-emerald-700 tabular-nums whitespace-nowrap">
            +{formatRub(analytics?.rescued_gmv_rub ?? 0)}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
            <span className="whitespace-nowrap">
              К дожиму СБП:{" "}
              <span className="font-semibold text-amber-700 tabular-nums">
                {formatRub(analytics?.recoverable_declines_rub ?? 0)}
              </span>
            </span>
            <span className="text-slate-300">·</span>
            <span className="whitespace-nowrap">
              Возвраты: {formatRub(analytics?.refunds_total ?? 0)}
            </span>
          </div>
        </div>
      </div>

      {/* PROACTIVE CASH-GUARD HITL CARD — theme-aware & clean on 1280px */}
      <section className="card-surface p-5 border-l-4" style={{ borderLeftColor: "var(--accent)" }}>
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge-accent px-2 py-0.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                Проактивный агент Cash-Guard · HITL
              </span>
              {activePlan && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-600">
                  {formatPlanStatus(activePlan.status)}
                </span>
              )}
            </div>
            <h2 className="font-display font-bold text-base text-slate-900">
              Антикризисный план возврата выручки через ЮKassa
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">{planSummaryText}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activePlan && activePlan.items.some((i) => i.execution_status === "queued") && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => onApprovePlan(activePlan.id)}
                className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Одобрить и выставить
              </button>
            )}
            {activePlan && activePlan.items.some((i) => i.execution_status === "created") && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => onVerifyPlan(activePlan.id)}
                className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? "animate-spin" : ""}`} />
                Проверить оплаты
              </button>
            )}
            <button
              type="button"
              disabled={busyAction}
              onClick={onGeneratePlan}
              className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 whitespace-nowrap"
            >
              Пересобрать план
            </button>
          </div>
        </div>

        {planHasItems && activePlan ? (
          <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-3">
            {activePlan.items.map((item) => {
              const isEditable = item.execution_status === "queued";
              const discountOptions = Array.from(
                new Set([0, 2, Math.min(5, Math.floor(maxDiscountPct)), Math.round(toNumber(item.discount_pct))])
              )
                .filter((d) => d >= 0 && d <= Math.max(maxDiscountPct, toNumber(item.discount_pct)))
                .sort((a, b) => a - b);
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border border-slate-200 p-3.5 flex flex-col justify-between gap-2 transition ${
                    item.selected ? "bg-slate-50/60" : "bg-slate-100/50 opacity-65"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {isEditable && (
                        <input
                          type="checkbox"
                          checked={item.selected}
                          disabled={busyAction}
                          onChange={(e) =>
                            onEditActionItem(activePlan.id, item.id, {
                              selected: e.target.checked,
                            })
                          }
                          aria-label={`Включить действие для ${item.counterparty_slug}`}
                          className="mt-1 rounded border-slate-300 shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-sm text-slate-900 truncate">
                            {formatCounterpartyDisplay(item.counterparty_slug, counterparties)}
                          </span>
                          <span className="badge-accent px-1.5 py-0.5 rounded text-[10px] font-semibold">
                            {formatActionKind(item.action_kind)}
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
                            {formatExecutionStatus(item.execution_status)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-1 line-clamp-2">
                          {humanizeAgentText(item.description)}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-bold text-sm text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRub(item.final_amount)}
                      </div>
                      {isEditable ? (
                        <select
                          aria-label="Скидка"
                          disabled={busyAction}
                          value={Math.round(toNumber(item.discount_pct))}
                          onChange={(e) =>
                            onEditActionItem(activePlan.id, item.id, {
                              discount_pct: Number(e.target.value),
                            })
                          }
                          className="mt-1 h-6 rounded border border-slate-300 bg-white px-1.5 text-[11px] text-slate-700 tabular-nums"
                        >
                          {discountOptions.map((d) => (
                            <option key={d} value={d}>
                              скидка {d}%
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          скидка {formatPct(item.discount_pct)}
                        </div>
                      )}
                    </div>
                  </div>

                  {item.memory_badge_reason && (
                    <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-100 text-emerald-800">
                      {humanizeAgentText(item.memory_badge_reason)}
                    </div>
                  )}

                  {item.error_message && (
                    <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-red-700">
                      {item.error_message}
                    </div>
                  )}

                  {item.payment_link && (
                    <a
                      href={item.payment_link}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium hover:underline inline-flex items-center gap-1"
                      style={{ color: "var(--accent)" }}
                    >
                      Открыть платёжную ссылку ЮKassa
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3">
            <div className="text-xs text-slate-600">
              Активных технических отказов карт и просроченных счетов сейчас нет — вы можете
              сформировать адресный счёт в диалоге с AI-казначеем.
            </div>
            <button
              type="button"
              onClick={() => onNavigate("chat")}
              className="h-8 px-3 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              Выставить счёт через AI
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Main 2:1 Grid: Daily Chart + Right Column */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
        <div className="xl:col-span-2 card-surface p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                Поступления и возвраты (ЮKassa)
              </h3>
              <p className="text-xs text-slate-500">Точные дневные итоги без округления</p>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-sm"
                  style={{ backgroundColor: "var(--accent)" }}
                />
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
                <Bar
                  dataKey="inflow"
                  name="Поступления"
                  fill="var(--accent)"
                  radius={[6, 6, 0, 0]}
                />
                <Bar dataKey="refunds" name="Возвраты" fill="#F43F5E" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            {!hasNonZeroDaily && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6">
                <span className="px-3.5 py-2 rounded-xl bg-white/95 border border-slate-200 text-xs text-slate-500 shadow-sm">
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
                className="text-xs font-medium hover:underline"
                style={{ color: "var(--accent)" }}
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
                    className="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-slate-100 last:border-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-800 truncate">{ob.title}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatShortDate(ob.due_date)} · {ob.category_name}
                        {ob.is_critical ? " · Критичный" : ""}
                      </div>
                    </div>
                    <div className="font-semibold text-rose-600 tabular-nums whitespace-nowrap shrink-0">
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
                className="text-xs font-medium hover:underline"
                style={{ color: "var(--accent)" }}
              >
                Все →
              </button>
            </div>
            <div className="space-y-2.5">
              {recentTx.length === 0 ? (
                <div className="text-xs text-slate-400">Нажмите «Обновить» для синхронизации</div>
              ) : (
                recentTx.map((tx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-slate-100 last:border-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-800 truncate">
                        {tx.description || tx.id.slice(0, 12)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {tx.dds_category_name} · {formatPaymentStatus(tx.status)}
                      </div>
                    </div>
                    <div
                      className={`font-semibold tabular-nums whitespace-nowrap shrink-0 ${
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
