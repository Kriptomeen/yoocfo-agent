"use client";

import React, { useMemo, useState } from "react";
import {
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  RefreshCw,
  Send,
  XCircle,
} from "lucide-react";
import {
  formatCounterpartyDisplay,
  formatDateTime,
  formatInvoiceTimeLeft,
  formatRub,
  getInvoiceLifecycle,
  humanizeAgentText,
  type InvoiceLifecycle,
} from "@/lib/format";
import type { ActionPlanOut, CounterpartyOut, InvoiceOut, NavTab } from "@/lib/types";

interface InvoicesScreenProps {
  invoices: InvoiceOut[];
  counterparties: CounterpartyOut[];
  activePlan: ActionPlanOut | null;
  sendReceipts: boolean;
  nowMs?: number;
  onVerifyPayments: () => Promise<void>;
  onDeliver: (
    invoiceId: string,
    payload: { channel: "telegram" | "email"; target: string; message_text: string }
  ) => Promise<boolean>;
  onNavigate?: (tab: NavTab) => void;
  busyAction: boolean;
}

type InvoicesTab = "active" | "archive";
type ArchiveFilter = "all" | "paid" | "expired" | "canceled";

export function InvoicesScreen({
  invoices,
  counterparties,
  activePlan,
  sendReceipts,
  nowMs,
  onVerifyPayments,
  onDeliver,
  onNavigate,
  busyAction,
}: InvoicesScreenProps) {
  const effectiveNow = nowMs ?? Date.now();
  const [tab, setTab] = useState<InvoicesTab>("active");
  const [archiveFilter, setArchiveFilter] = useState<ArchiveFilter>("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deliverTargetId, setDeliverTargetId] = useState<string | null>(null);
  const [channel, setChannel] = useState<"telegram" | "email">("email");
  const [recipient, setRecipient] = useState("");
  const [msgText, setMsgText] = useState(
    "Здравствуйте! Направляем ссылку на оплату ЮKassa с фискальным чеком 54-ФЗ."
  );

  const classified = useMemo(
    () =>
      invoices.map((inv) => ({
        inv,
        lifecycle: getInvoiceLifecycle(inv, effectiveNow),
      })),
    [invoices, effectiveNow]
  );

  const activeItems = useMemo(
    () => classified.filter((x) => x.lifecycle === "active"),
    [classified]
  );
  const archivedItems = useMemo(
    () => classified.filter((x) => x.lifecycle !== "active"),
    [classified]
  );

  const filteredArchivedItems = useMemo(() => {
    if (archiveFilter === "all") return archivedItems;
    return archivedItems.filter((x) => x.lifecycle === archiveFilter);
  }, [archivedItems, archiveFilter]);

  const paidCount = archivedItems.filter((x) => x.lifecycle === "paid").length;
  const expiredCount = archivedItems.filter((x) => x.lifecycle === "expired").length;
  const canceledCount = archivedItems.filter((x) => x.lifecycle === "canceled").length;
  const paidSum = archivedItems
    .filter((x) => x.lifecycle === "paid")
    .reduce((acc, x) => acc + Number(x.inv.amount_value || 0), 0);

  const visibleItems = tab === "active" ? activeItems : filteredArchivedItems;

  const openDeliverModal = (inv: InvoiceOut) => {
    const cp = counterparties.find((c) => c.slug === inv.counterparty_slug);
    if (cp?.email) {
      setChannel("email");
      setRecipient(cp.email);
    } else if (cp?.phone) {
      setChannel("telegram");
      setRecipient(cp.phone);
    } else {
      setRecipient("");
    }
    setDeliverTargetId(inv.id);
  };

  const handleCopy = (id: string, url: string) => {
    void navigator.clipboard.writeText(url);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const handleSendDeliver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliverTargetId) return;
    const ok = await onDeliver(deliverTargetId, {
      channel,
      target: recipient,
      message_text: msgText,
    });
    if (ok) setDeliverTargetId(null);
  };

  const renderStatusBadge = (lifecycle: InvoiceLifecycle) => {
    if (lifecycle === "paid") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
          <CheckCircle2 className="w-3 h-3" />
          Оплачен
        </span>
      );
    }
    if (lifecycle === "expired") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
          <Clock className="w-3 h-3" />
          Срок истёк
        </span>
      );
    }
    if (lifecycle === "canceled") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200/80">
          <XCircle className="w-3 h-3" />
          Отменён
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/80">
        <Clock className="w-3 h-3" />
        Ожидает оплаты
      </span>
    );
  };

  return (
    <div className="space-y-5">
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-display font-bold text-sm text-slate-900">
              Выставленные счета и платёжные ссылки (54-ФЗ)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Оплаченные и просроченные по времени счета автоматически переносятся в «Архив счетов»
            </p>
          </div>
          {(activePlan || activeItems.length > 0) && (
            <button
              type="button"
              disabled={busyAction || invoices.length === 0}
              onClick={() => void onVerifyPayments()}
              className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? "animate-spin" : ""}`} />
              Проверить оплаты и чеки
            </button>
          )}
        </div>

        {/* Active vs Archive Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-100">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
            <button
              type="button"
              onClick={() => setTab("active")}
              className={`h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                tab === "active"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Активные счета
              <span
                className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] tabular-nums ${
                  tab === "active"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-slate-200/80 text-slate-600"
                }`}
              >
                {activeItems.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTab("archive")}
              className={`h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                tab === "archive"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              Архив счетов
              <span
                className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] tabular-nums ${
                  tab === "archive"
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-slate-200/80 text-slate-600"
                }`}
              >
                {archivedItems.length}
              </span>
            </button>
          </div>

          {tab === "archive" && archivedItems.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: `Все (${archivedItems.length})` },
                  { id: "paid", label: `Оплаченные (${paidCount})` },
                  { id: "expired", label: `Срок истёк (${expiredCount})` },
                  ...(canceledCount > 0
                    ? [{ id: "canceled" as const, label: `Отменённые (${canceledCount})` }]
                    : []),
                ] as Array<{ id: ArchiveFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setArchiveFilter(f.id)}
                  className={`h-7 px-2.5 rounded-full text-[11px] font-medium border transition ${
                    archiveFilter === f.id
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Archive Summary Banner */}
        {tab === "archive" && archivedItems.length > 0 && (
          <div className="mb-4 rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              В архиве: <strong className="text-slate-900">{archivedItems.length}</strong> · Оплачено:{" "}
              <strong className="text-emerald-700">
                {paidCount} ({formatRub(paidSum)})
              </strong>
              {expiredCount > 0 && (
                <>
                  {" "}
                  · Срок оплаты истёк: <strong className="text-slate-800">{expiredCount}</strong>
                </>
              )}
            </span>
            <span className="text-[11px] text-slate-400">
              Счётчик в левой панели показывает только активные счета ({activeItems.length})
            </span>
          </div>
        )}

        {visibleItems.length === 0 ? (
          <div className="py-12 px-4 flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-xl bg-slate-50/50">
            <div className="w-12 h-12 rounded-full bg-white border border-slate-200 shadow-sm flex items-center justify-center mb-3">
              {tab === "archive" ? (
                <Archive className="w-5 h-5 text-slate-400" />
              ) : (
                <FileText className="w-5 h-5 text-slate-400" />
              )}
            </div>
            <div className="font-semibold text-sm text-slate-800">
              {tab === "archive"
                ? "В архиве пока нет счетов по выбранному фильтру"
                : archivedItems.length > 0
                  ? "Активных неоплаченных счетов сейчас нет"
                  : "Выставленных счетов пока нет"}
            </div>
            <p className="text-xs text-slate-500 mt-1 max-w-md leading-relaxed">
              {tab === "archive"
                ? "Сюда автоматически переносятся все оплаченные счета и ссылки, у которых истёк срок оплаты."
                : archivedItems.length > 0
                  ? `Все предыдущие счета (${archivedItems.length}) перенесены в «Архив счетов». Вы можете выставить новый счёт через AI-казначея командой «Выстави счёт /».`
                  : "Одобрите антикризисный план Cash-Guard на главном экране или напишите «Выстави счёт /» в AI-казначее."}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {tab === "active" && archivedItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTab("archive")}
                  className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Archive className="w-3.5 h-3.5" />
                  Открыть архив ({archivedItems.length})
                </button>
              )}
              {onNavigate && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate("chat")}
                    className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    Выставить через AI
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate("overview")}
                    className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold"
                  >
                    План Cash-Guard
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2.5 pr-3">Контрагент / Назначение</th>
                  <th className="py-2.5 px-3">Сумма</th>
                  <th className="py-2.5 px-3">Статус и срок</th>
                  <th className="py-2.5 pl-3 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleItems.map(({ inv, lifecycle }) => {
                  const timeLeft =
                    lifecycle === "active"
                      ? formatInvoiceTimeLeft(inv.expires_at, effectiveNow)
                      : null;
                  const hasDiscount =
                    inv.original_amount_value &&
                    Number(inv.original_amount_value) > Number(inv.amount_value);

                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/70">
                      <td className="py-3 pr-3 max-w-[320px]">
                        <div className="font-semibold text-slate-900 truncate">
                          {formatCounterpartyDisplay(inv.counterparty_slug, counterparties)}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {humanizeAgentText(inv.description ?? inv.id)} ·{" "}
                          {formatDateTime(inv.created_at)}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap tabular-nums">
                        {hasDiscount && (
                          <div className="text-[10px] text-slate-400 line-through">
                            {formatRub(inv.original_amount_value ?? 0)}
                          </div>
                        )}
                        <div className="font-bold text-slate-900">{formatRub(inv.amount_value)}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {renderStatusBadge(lifecycle)}
                          {sendReceipts && (
                            <span className="text-[10px] font-semibold text-slate-500">54-ФЗ</span>
                          )}
                        </div>
                        {lifecycle === "active" && inv.expires_at && (
                          <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
                            До {formatDateTime(inv.expires_at)}
                            {timeLeft ? ` · ${timeLeft}` : ""}
                          </div>
                        )}
                        {lifecycle === "expired" && inv.expires_at && (
                          <div className="text-[10px] text-slate-400 mt-1 tabular-nums">
                            Истёк {formatDateTime(inv.expires_at)}
                          </div>
                        )}
                        {lifecycle === "paid" && inv.linked_payment_id && (
                          <div className="text-[10px] text-emerald-700/80 mt-1 font-mono">
                            Платёж {inv.linked_payment_id.slice(0, 13)}…
                          </div>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap space-x-1.5">
                        {lifecycle === "active" ? (
                          <>
                            {inv.url && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleCopy(inv.id, inv.url ?? "")}
                                  className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1"
                                >
                                  {copiedId === inv.id ? (
                                    <Check className="w-3 h-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  URL
                                </button>
                                <a
                                  href={inv.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="h-7 px-2 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => openDeliverModal(inv)}
                              className="h-7 px-2.5 rounded-md btn-accent text-[11px] font-semibold inline-flex items-center gap-1"
                            >
                              <Send className="w-3 h-3" />
                              Отправить
                            </button>
                          </>
                        ) : (
                          <>
                            {inv.url && (
                              <a
                                href={inv.url}
                                target="_blank"
                                rel="noreferrer"
                                className="h-7 px-2.5 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-medium inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" />
                                Ссылка
                              </a>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 1-click Delivery Modal */}
      {deliverTargetId && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSendDeliver(e)}
            className="card-surface w-full max-w-md p-5 space-y-3.5"
          >
            <h3 className="font-display font-bold text-base text-slate-900">
              Отправка платёжной ссылки клиенту
            </h3>
            <div className="grid grid-cols-2 gap-2">
              {(["telegram", "email"] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannel(ch)}
                  className={`h-9 rounded-lg border text-xs font-semibold transition ${
                    channel === ch
                      ? "badge-accent"
                      : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {ch === "telegram" ? "Telegram" : "Email"}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder={channel === "telegram" ? "@username" : "client@example.com"}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
              required
            />
            <textarea
              rows={3}
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 p-2.5 text-xs ui-input"
              required
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeliverTargetId(null)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={busyAction}
                className="h-9 px-4 rounded-lg btn-accent text-xs font-semibold"
              >
                Отправить ссылку
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
