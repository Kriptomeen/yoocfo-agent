"use client";

import React, { useState } from "react";
import { Bot, CheckCircle2, Send, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import {
  formatActionKind,
  formatCounterpartyDisplay,
  formatPct,
  formatRub,
  formatShortDate,
  humanizeAgentText,
  humanizeFinancialText,
} from "@/lib/format";
import type {
  ChatHitlDraft,
  ChatResponse,
  CounterpartyOut,
  ForecastOut,
  MemoryRuleHit,
  TenantOut,
} from "@/lib/types";

interface ChatScreenProps {
  tenant: TenantOut | null;
  forecast: ForecastOut | null;
  rules: MemoryRuleHit[];
  counterparties: CounterpartyOut[];
  memoryBackend: string;
  onSendChat: (message: string) => Promise<ChatResponse | null>;
  onApproveDraft: (planId: string) => Promise<boolean>;
  busyAction: boolean;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  response?: ChatResponse;
}

function renderFormattedText(rawText: string): React.ReactNode {
  const text = humanizeFinancialText(rawText);
  const segments = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return segments.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-800 font-mono text-[11px]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function ChatScreen({
  tenant,
  forecast,
  rules,
  counterparties,
  memoryBackend,
  onSendChat,
  onApproveDraft,
  busyAction,
}: ChatScreenProps) {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [approvedPlans, setApprovedPlans] = useState<Record<string, boolean>>({});
  const [turns, setTurns] = useState<ChatTurn[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Привет! Я YooCFO Agent — AI-казначей на базе точного финансового движка, памяти бизнеса и ЮKassa. Задайте вопрос о прогнозе или попросите собрать антикризисный план / выставить счёт.",
    },
  ]);

  const handleSend = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (!text || sending) return;
    setInput("");
    setTurns((prev) => [...prev, { id: `u_${Date.now()}`, role: "user", text }]);
    setSending(true);
    try {
      const resp = await onSendChat(text);
      if (resp) {
        setTurns((prev) => [
          ...prev,
          { id: `a_${Date.now()}`, role: "assistant", text: resp.answer_markdown, response: resp },
        ]);
      }
    } finally {
      setSending(false);
    }
  };

  const handleApprove = async (draft: ChatHitlDraft) => {
    const ok = await onApproveDraft(draft.plan_id);
    if (ok) {
      setApprovedPlans((prev) => ({ ...prev, [draft.plan_id]: true }));
    }
  };

  const gapDateLabel = forecast?.cash_gap_alert.first_gap_date
    ? formatShortDate(forecast.cash_gap_alert.first_gap_date)
    : "ближайший";
  const horizon = forecast?.horizon_days ?? 14;
  const quickChips = [
    {
      label: `Закрыть разрыв (${gapDateLabel}) с учётом правил CFO`,
      prompt: `Закрой разрыв ${gapDateLabel}: дожим отказов СБП и открытые счета с учётом правил CFO`,
    },
    {
      label: `Прогноз на ${horizon} дней и безопасный вывод`,
      prompt: `Какой прогноз остатка на ${horizon} дней и сколько можно безопасно вывести?`,
    },
    {
      label: "Выставить счёт на 45 000 ₽",
      prompt: "Выставь счёт на 45 000 ₽ с учётом правил нашей компании",
    },
  ];

  const hasUserMessages = turns.some((t) => t.role === "user");

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[296px_minmax(0,1fr)] gap-5 items-start">
      {/* Left Context Panel */}
      <div className="card-surface p-5 space-y-4">
        <div>
          <div className="text-xs font-semibold text-slate-900">Контекст AI-казначея</div>
          <div className="text-[11px] text-slate-500 mt-0.5">{tenant?.name ?? "—"}</div>
        </div>
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-slate-500">Остаток:</span>
            <span className="font-bold text-slate-900 tabular-nums">
              {formatRub(forecast?.starting_balance ?? 0)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Резерв:</span>
            <span className="font-semibold text-slate-800 tabular-nums">
              {formatRub(forecast?.safety_buffer ?? 0)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Память:</span>
            <span className="font-mono text-[11px] font-semibold uppercase text-emerald-700">
              {memoryBackend}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            Правила CFO ({rules.length})
          </div>
          {rules.length === 0 ? (
            <div className="text-[11px] text-slate-400">Правила не заданы</div>
          ) : (
            <div className="space-y-1.5 max-h-[300px] overflow-y-auto">
              {rules.map((r, idx) => (
                <div
                  key={r.node_id ?? String(idx)}
                  className="text-[11px] p-2.5 rounded-lg bg-emerald-50 border border-emerald-100 text-emerald-950 leading-relaxed"
                >
                  {r.text}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Chat Area — clean compact height without giant whitespace */}
      <div className="card-surface p-5 flex flex-col min-h-[440px]">
        <div className="flex-1 overflow-y-auto space-y-4 pr-1 max-h-[460px]">
          {turns.map((turn) => (
            <div
              key={turn.id}
              className={`flex ${turn.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[88%] rounded-2xl px-4 py-3 text-xs space-y-2.5 ${
                  turn.role === "user"
                    ? "text-white"
                    : "bg-slate-50 border border-slate-200 text-slate-900"
                }`}
                style={turn.role === "user" ? { backgroundColor: "var(--accent)" } : undefined}
              >
                {turn.role === "assistant" && (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                    <Bot className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                    YooCFO Agent · Decimal Engine · {memoryBackend.toUpperCase()}
                  </div>
                )}

                <div className="whitespace-pre-wrap leading-relaxed tabular-nums">
                  {renderFormattedText(turn.text)}
                </div>

                {/* Transparent Tool Trace */}
                {turn.response && turn.response.tool_trace.length > 0 && (
                  <div className="rounded-xl bg-slate-900 text-slate-200 p-3 font-mono text-[11px] space-y-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-emerald-400 font-semibold">
                      Tool Trace
                    </div>
                    {turn.response.tool_trace.map((st) => (
                      <div key={st.step} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 leading-snug">
                          <span className="text-slate-500">{st.step}.</span>{" "}
                          <span className="text-sky-300">{st.tool}</span>{" "}
                          <span className="text-slate-400">—</span>{" "}
                          <span className="text-slate-200">
                            {humanizeFinancialText(st.summary)}
                          </span>
                        </span>
                        <span className="text-slate-400 shrink-0 tabular-nums">
                          {st.latency_ms} ms
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Immutable HITL Draft Card inside Chat */}
                {turn.response?.hitl_draft && (
                  <div
                    className="rounded-xl border-2 bg-white p-3.5 space-y-2.5"
                    style={{ borderColor: "var(--accent-border)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-semibold"
                        style={{ color: "var(--accent-text)" }}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Черновик #{turn.response.hitl_draft.item_id} ·{" "}
                        {formatActionKind(turn.response.hitl_draft.action_kind)}
                      </span>
                      <span className="font-bold text-sm text-slate-900 tabular-nums whitespace-nowrap">
                        {formatRub(turn.response.hitl_draft.amount)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      Контрагент:{" "}
                      <span className="font-semibold text-slate-900">
                        {formatCounterpartyDisplay(turn.response.hitl_draft.counterparty, counterparties)}
                      </span>{" "}
                      · Скидка: {formatPct(turn.response.hitl_draft.discount_pct)}
                    </div>
                    {turn.response.hitl_draft.memory_badge && (
                      <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-100">
                        {humanizeAgentText(turn.response.hitl_draft.memory_badge)}
                      </div>
                    )}
                    <div
                      className={`text-[11px] font-medium ${
                        turn.response.hitl_draft.policy_ok ? "text-emerald-700" : "text-rose-700"
                      }`}
                    >
                      {turn.response.hitl_draft.policy_reason}
                    </div>
                    {approvedPlans[turn.response.hitl_draft.plan_id] ? (
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="w-4 h-4" />
                        Одобрено и отправлено в ЮKassa
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busyAction || !turn.response.hitl_draft.policy_ok}
                        onClick={() =>
                          turn.response?.hitl_draft && void handleApprove(turn.response.hitl_draft)
                        }
                        className="w-full h-9 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Одобрить и выставить счёт
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Compact Quick Chips — collapse after first user message */}
        {!hasUserMessages && (
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap gap-1.5">
            {quickChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => void handleSend(chip.prompt)}
                className="px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[11px] font-medium text-slate-700 transition"
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        {/* Input Row */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend();
          }}
          className="mt-3 pt-3 border-t border-slate-100 flex gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Спросите про кассовый разрыв или дайте команду выставить счёт..."
            className="flex-1 h-10 rounded-lg border border-slate-300 px-3.5 text-xs ui-input"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="h-10 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            {sending ? "Думаю..." : "Отправить"}
          </button>
        </form>
      </div>
    </div>
  );
}
