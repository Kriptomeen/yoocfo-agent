"use client";

import React, { useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw, Send } from "lucide-react";
import { formatDateTime, formatRub } from "@/lib/format";
import type { ActionPlanOut, InvoiceOut } from "@/lib/types";

interface InvoicesScreenProps {
  invoices: InvoiceOut[];
  activePlan: ActionPlanOut | null;
  onVerifyPayments: (planId: string) => Promise<void>;
  onDeliver: (
    invoiceId: string,
    payload: { channel: "telegram" | "email"; target: string; message_text: string }
  ) => Promise<void>;
  busyAction: boolean;
}

export function InvoicesScreen({
  invoices,
  activePlan,
  onVerifyPayments,
  onDeliver,
  busyAction,
}: InvoicesScreenProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deliverTargetId, setDeliverTargetId] = useState<string | null>(null);
  const [channel, setChannel] = useState<"telegram" | "email">("telegram");
  const [recipient, setRecipient] = useState("@client_demo");
  const [msgText, setMsgText] = useState(
    "Здравствуйте! Направляем ссылку на оплату ЮKassa с фискальным чеком 54-ФЗ."
  );

  const handleCopy = (id: string, url: string) => {
    void navigator.clipboard.writeText(url);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const handleSendDeliver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliverTargetId) return;
    await onDeliver(deliverTargetId, {
      channel,
      target: recipient,
      message_text: msgText,
    });
    setDeliverTargetId(null);
  };

  return (
    <div className="space-y-5">
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-display font-bold text-sm text-slate-900">
              Выставленные счета и платёжные ссылки (MCP ЮKassa + 54-ФЗ)
            </h3>
            <p className="text-xs text-slate-500">
              Отслеживаются точечным опросом get_invoice / get_payment + get_receipts
            </p>
          </div>
          {activePlan && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void onVerifyPayments(activePlan.id)}
              className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? "animate-spin" : ""}`} />
              Проверить оплаты и чеки
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pr-3">Контрагент / Описание</th>
                <th className="py-2.5 px-3">Сумма</th>
                <th className="py-2.5 px-3">Статус и 54-ФЗ</th>
                <th className="py-2.5 pl-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-slate-400">
                    Пока нет выставленных счетов — одобрите план Cash-Guard на «Обзоре кассы» или в
                    «AI-казначее».
                  </td>
                </tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-3 max-w-[300px]">
                      <div className="font-semibold text-slate-900 truncate">
                        {inv.counterparty_slug ?? "Клиент ЮKassa"}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {inv.description ?? inv.id} · {formatDateTime(inv.created_at)}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRub(inv.amount_value)}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          inv.status === "succeeded"
                            ? "bg-emerald-50 text-emerald-700"
                            : inv.status === "canceled"
                              ? "bg-rose-50 text-rose-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {inv.status}
                      </span>
                      <span className="ml-1.5 text-[10px] font-mono text-slate-500">54-ФЗ</span>
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap space-x-1.5">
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
                        onClick={() => setDeliverTargetId(inv.id)}
                        className="h-7 px-2.5 rounded-md btn-accent text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <Send className="w-3 h-3" />
                        Отправить
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 1-click Delivery Modal */}
      {deliverTargetId && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSendDeliver(e)}
            className="card-surface w-full max-w-md p-5 space-y-3.5"
          >
            <h3 className="font-display font-bold text-base text-slate-900">
              Отправка платёжной ссылки клиенту (1 клик)
            </h3>
            <div className="grid grid-cols-2 gap-2">
              {(["telegram", "email"] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannel(ch)}
                  className={`h-9 rounded-lg border text-xs font-semibold ${
                    channel === ch
                      ? "border-blue-600 bg-blue-50 text-blue-700"
                      : "border-slate-200 text-slate-600"
                  }`}
                >
                  {ch === "telegram" ? "Telegram Bot" : "Email"}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder={channel === "telegram" ? "@username" : "client@example.com"}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
              required
            />
            <textarea
              rows={3}
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 p-2.5 text-xs"
              required
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeliverTargetId(null)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600"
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
