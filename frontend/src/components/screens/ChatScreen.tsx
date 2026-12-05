"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  Percent,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User,
  X,
  XCircle,
} from "lucide-react";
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
  ApproveExecuteResult,
  ChatHitlDraft,
  ChatResponse,
  CounterpartyOut,
  ForecastOut,
  InvoiceAssistOut,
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
  onGetInvoiceAssist: (counterpartySlug: string) => Promise<InvoiceAssistOut | null>;
  onCreateInvoiceDraft: (payload: {
    counterparty_slug: string;
    description: string;
    amount: string;
    discount_pct?: string | null;
  }) => Promise<ChatResponse | null>;
  onApproveDraft: (planId: string) => Promise<ApproveExecuteResult | null>;
  onRejectDraft: (planId: string) => Promise<boolean>;
  onOpenInvoices: () => void;
  busyAction: boolean;
}

interface CreatedInvoiceNotice {
  invoiceId: string;
  paymentLink: string;
  counterpartyName: string;
  description: string;
  amount: string;
  discountPct: string;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  response?: ChatResponse;
  createdInvoice?: CreatedInvoiceNotice;
}

type InvoiceFlowStage = "idle" | "purpose" | "amount";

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

function parseAmountInput(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, "").replace(",", ".").replace(/[^\d.]/g, "");
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 100) / 100;
}

function extractPurposeFromInput(raw: string): string {
  const bracketMatch = raw.match(/\[([^\]]+)\]/);
  if (bracketMatch && bracketMatch[1].trim()) {
    return bracketMatch[1].trim();
  }
  return raw
    .replace(/^введите\s+назначение\s+платежа\s*/i, "")
    .replace(/^\[|\]$/g, "")
    .trim();
}

export function ChatScreen({
  tenant,
  forecast,
  rules,
  counterparties,
  memoryBackend,
  onSendChat,
  onGetInvoiceAssist,
  onCreateInvoiceDraft,
  onApproveDraft,
  onRejectDraft,
  onOpenInvoices,
  busyAction,
}: ChatScreenProps) {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [draftState, setDraftState] = useState<
    Record<string, "approved" | "rejected">
  >({});
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Привет! Я YooCFO Agent — AI-казначей на базе точного финансового движка, памяти DAGGER и ЮKassa. Задайте вопрос о прогнозе или напишите **«Выстави счёт /»**, чтобы подобрать контрагента, назначение из памяти DAGGER и скидку по дисциплине оплаты.",
    },
  ]);

  // Interactive slash-invoice wizard state
  const [flowStage, setFlowStage] = useState<InvoiceFlowStage>("idle");
  const [selectedCp, setSelectedCp] = useState<CounterpartyOut | null>(null);
  const [assist, setAssist] = useState<InvoiceAssistOut | null>(null);
  const [loadingAssist, setLoadingAssist] = useState(false);
  const [selectedPurpose, setSelectedPurpose] = useState("");
  const [chosenDiscountPct, setChosenDiscountPct] = useState<string>("0.00");
  const [activeDropIdx, setActiveDropIdx] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns.length, sending]);

  // Detect active `/` counterparty picker when in idle stage
  const slashMatch = useMemo(() => {
    if (flowStage !== "idle") return null;
    const idx = input.lastIndexOf("/");
    if (idx === -1) return null;
    // Ignore URLs like https://
    if (idx > 0 && input[idx - 1] === ":") return null;
    if (idx > 0 && input[idx - 1] === "/") return null;
    const query = input.slice(idx + 1);
    if (query.includes("[") || query.includes("]")) return null;
    return { slashIndex: idx, query };
  }, [flowStage, input]);

  const matchedCounterparties = useMemo(() => {
    if (!slashMatch) return [];
    const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
    const q = norm(slashMatch.query.trim());
    if (!q) {
      // Top 3 most recently saved counterparties
      return counterparties.slice(0, 3);
    }
    return counterparties
      .filter(
        (cp) =>
          norm(cp.name).includes(q) ||
          norm(cp.slug).includes(q) ||
          norm(cp.email ?? "").includes(q) ||
          norm(cp.inn ?? "").includes(q)
      )
      .slice(0, 5);
  }, [slashMatch, counterparties]);

  useEffect(() => {
    setActiveDropIdx(0);
  }, [slashMatch?.query]);

  const resetInvoiceFlow = () => {
    setFlowStage("idle");
    setSelectedCp(null);
    setAssist(null);
    setLoadingAssist(false);
    setSelectedPurpose("");
    setChosenDiscountPct("0.00");
  };

  const handleSelectCounterparty = async (cp: CounterpartyOut) => {
    setSelectedCp(cp);
    setSelectedPurpose("");
    setFlowStage("purpose");
    setInput("");
    setLoadingAssist(true);
    setAssist(null);
    try {
      const res = await onGetInvoiceAssist(cp.slug);
      if (res) {
        setAssist(res);
        setChosenDiscountPct(res.recommended_discount_pct);
      }
    } finally {
      setLoadingAssist(false);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  };

  const handleInsertNewPurposeTemplate = () => {
    const template = "Введите назначение платежа []";
    setInput(template);
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const bracketPos = template.indexOf("[]") + 1;
        el.setSelectionRange(bracketPos, bracketPos);
      }
    }, 20);
  };

  const handlePickPurpose = (purpose: string) => {
    const clean = purpose.trim();
    if (!clean) return;
    setSelectedPurpose(clean);
    setFlowStage("amount");
    setInput("");
    setTimeout(() => inputRef.current?.focus(), 30);
  };

  const submitInvoiceDraft = async (rawAmount: string) => {
    if (!selectedCp || !selectedPurpose) return;
    const parsed = parseAmountInput(rawAmount);
    if (parsed === null) return;

    const amountStr = parsed.toFixed(2);
    const discNum = Number(chosenDiscountPct || "0");
    const userSummary = `Выстави счёт /${selectedCp.name} [${selectedPurpose}] ${formatRub(amountStr)}${
      discNum > 0 ? ` (скидка ${discNum}%)` : ""
    }`;

    setInput("");
    setTurns((prev) => [...prev, { id: `u_${Date.now()}`, role: "user", text: userSummary }]);
    setSending(true);
    const cpSlug = selectedCp.slug;
    const purposeCopy = selectedPurpose;
    const discCopy = chosenDiscountPct;
    resetInvoiceFlow();

    try {
      const resp = await onCreateInvoiceDraft({
        counterparty_slug: cpSlug,
        description: purposeCopy,
        amount: amountStr,
        discount_pct: discCopy,
      });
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

  const handleSend = async (rawText?: string) => {
    const text = (rawText ?? input).trim();
    if (sending) return;

    // Step 2: user pressed Enter while entering purpose
    if (flowStage === "purpose" && selectedCp) {
      const extracted = extractPurposeFromInput(text);
      if (!extracted) {
        handleInsertNewPurposeTemplate();
        return;
      }
      handlePickPurpose(extracted);
      return;
    }

    // Step 3: user pressed Enter while entering amount
    if (flowStage === "amount" && selectedCp && selectedPurpose) {
      if (!text) return;
      await submitInvoiceDraft(text);
      return;
    }

    if (!text) return;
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
    const res = await onApproveDraft(draft.plan_id);
    if (!res) return;
    const first = res.items[0];
    if (res.executed_count > 0 && first && first.execution_status === "created") {
      setDraftState((prev) => ({ ...prev, [draft.plan_id]: "approved" }));
      const cpLabel = formatCounterpartyDisplay(draft.counterparty, counterparties);
      const link = first.payment_link || "";
      const invoiceId = first.mcp_object_id || String(first.id);
      setTurns((prev) => [
        ...prev,
        {
          id: `created_${Date.now()}`,
          role: "assistant",
          text: `Счёт **#${invoiceId}** для клиента **${cpLabel}** успешно создан через MCP ЮKassa и продублирован в разделе **«Счета и ссылки»**.`,
          createdInvoice: {
            invoiceId,
            paymentLink: link,
            counterpartyName: cpLabel,
            description: draft.description,
            amount: draft.amount,
            discountPct: draft.discount_pct,
          },
        },
      ]);
    }
  };

  const handleReject = async (draft: ChatHitlDraft) => {
    const ok = await onRejectDraft(draft.plan_id);
    if (ok) {
      setDraftState((prev) => ({ ...prev, [draft.plan_id]: "rejected" }));
      setTurns((prev) => [
        ...prev,
        {
          id: `rejected_${Date.now()}`,
          role: "assistant",
          text: `Черновик счёта **#${draft.item_id}** для клиента **${formatCounterpartyDisplay(draft.counterparty, counterparties)}** отклонён. Запрос в ЮKassa не отправлялся.`,
        },
      ]);
    }
  };

  const handleCopyLink = (url: string) => {
    if (!url) return;
    void navigator.clipboard?.writeText(url);
    setCopiedLink(url);
    setTimeout(() => setCopiedLink((cur) => (cur === url ? null : cur)), 2000);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (slashMatch && matchedCounterparties.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveDropIdx((prev) => (prev + 1) % matchedCounterparties.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveDropIdx(
          (prev) => (prev - 1 + matchedCounterparties.length) % matchedCounterparties.length
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = matchedCounterparties[activeDropIdx] ?? matchedCounterparties[0];
        if (picked) {
          void handleSelectCounterparty(picked);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setInput(input.slice(0, slashMatch.slashIndex));
        return;
      }
    }
    if (e.key === "Escape" && flowStage !== "idle") {
      e.preventDefault();
      resetInvoiceFlow();
      setInput("");
    }
  };

  const parsedAmountPreview = flowStage === "amount" ? parseAmountInput(input) : null;
  const discountNum = Number(chosenDiscountPct || "0");
  const finalAmountPreview =
    parsedAmountPreview !== null
      ? Math.round(parsedAmountPreview * (1 - discountNum / 100) * 100) / 100
      : null;

  const gapDateLabel = forecast?.cash_gap_alert.first_gap_date
    ? formatShortDate(forecast.cash_gap_alert.first_gap_date)
    : "ближайший";
  const horizon = forecast?.horizon_days ?? 14;
  const quickChips = [
    {
      label: "Выстави счёт / (подбор клиента и DAGGER)",
      action: () => {
        resetInvoiceFlow();
        setInput("Выстави счёт /");
        setTimeout(() => inputRef.current?.focus(), 20);
      },
    },
    {
      label: `Закрыть разрыв (${gapDateLabel}) с учётом правил CFO`,
      action: () =>
        void handleSend(
          `Закрой разрыв ${gapDateLabel}: дожим отказов СБП и открытые счета с учётом правил CFO`
        ),
    },
    {
      label: `Прогноз на ${horizon} дней и безопасный вывод`,
      action: () =>
        void handleSend(
          `Какой прогноз остатка на ${horizon} дней и сколько можно безопасно вывести?`
        ),
    },
  ];

  const hasUserMessages = turns.some((t) => t.role === "user");

  const inputPlaceholder =
    flowStage === "purpose"
      ? "Выберите назначение из DAGGER выше или введите своё в []..."
      : flowStage === "amount"
        ? "Введите сумму счёта в ₽ (например, 45 000)..."
        : "Напишите «Выстави счёт /» для подбора клиента или задайте вопрос по кассе...";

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

      {/* Chat Area */}
      <div className="card-surface p-5 flex flex-col min-h-[460px]">
        <div className="flex-1 overflow-y-auto space-y-4 pr-1 max-h-[460px]">
          {turns.map((turn) => (
            <div
              key={turn.id}
              className={`flex ${turn.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[90%] rounded-2xl px-4 py-3 text-xs space-y-2.5 ${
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

                {/* Created Real Invoice Notification Card with Live Link */}
                {turn.createdInvoice && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        Счёт создан в ЮKassa и сохранён в «Счета и ссылки»
                      </span>
                      <span className="font-bold text-sm text-emerald-950 tabular-nums">
                        {formatRub(turn.createdInvoice.amount)}
                      </span>
                    </div>
                    <div className="text-[11px] text-emerald-900 space-y-0.5">
                      <div>
                        <span className="text-emerald-700">Клиент:</span>{" "}
                        <span className="font-semibold">{turn.createdInvoice.counterpartyName}</span>
                      </div>
                      <div>
                        <span className="text-emerald-700">Назначение:</span>{" "}
                        {turn.createdInvoice.description}
                      </div>
                    </div>
                    {turn.createdInvoice.paymentLink && (
                      <div className="rounded-lg bg-white border border-emerald-200 px-3 py-2 flex items-center justify-between gap-2">
                        <a
                          href={turn.createdInvoice.paymentLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-mono text-sky-700 hover:underline truncate inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          {turn.createdInvoice.paymentLink}
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopyLink(turn.createdInvoice?.paymentLink ?? "")}
                          className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 shrink-0"
                        >
                          {copiedLink === turn.createdInvoice.paymentLink ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              Скопировано
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              Копировать
                            </>
                          )}
                        </button>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {turn.createdInvoice.paymentLink && (
                        <a
                          href={turn.createdInvoice.paymentLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="h-8 px-3 rounded-lg btn-accent text-[11px] font-semibold inline-flex items-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Открыть ссылку на оплату
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={onOpenInvoices}
                        className="h-8 px-3 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-[11px] font-semibold text-emerald-900 inline-flex items-center gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Перейти в «Счета и ссылки»
                      </button>
                    </div>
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
                      <div className="text-right">
                        {turn.response.hitl_draft.original_amount &&
                          Number(turn.response.hitl_draft.discount_pct) > 0 && (
                            <span className="text-[11px] text-slate-400 line-through mr-1.5 tabular-nums">
                              {formatRub(turn.response.hitl_draft.original_amount)}
                            </span>
                          )}
                        <span className="font-bold text-sm text-slate-900 tabular-nums whitespace-nowrap">
                          {formatRub(turn.response.hitl_draft.amount)}
                        </span>
                      </div>
                    </div>
                    <div className="text-xs text-slate-600 space-y-1">
                      <div>
                        Контрагент:{" "}
                        <span className="font-semibold text-slate-900">
                          {formatCounterpartyDisplay(
                            turn.response.hitl_draft.counterparty,
                            counterparties
                          )}
                        </span>{" "}
                        · Скидка: {formatPct(turn.response.hitl_draft.discount_pct)}
                      </div>
                      {turn.response.hitl_draft.description && (
                        <div>
                          Назначение:{" "}
                          <span className="text-slate-800">
                            {humanizeAgentText(turn.response.hitl_draft.description)}
                          </span>
                        </div>
                      )}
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
                    {draftState[turn.response.hitl_draft.plan_id] === "approved" ? (
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="w-4 h-4" />
                        Согласовано — счёт создан в ЮKassa и добавлен в «Счета и ссылки»
                      </div>
                    ) : draftState[turn.response.hitl_draft.plan_id] === "rejected" ? (
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                        <XCircle className="w-4 h-4 text-slate-400" />
                        Отклонено пользователем
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={busyAction || !turn.response.hitl_draft.policy_ok}
                          onClick={() =>
                            turn.response?.hitl_draft &&
                            void handleApprove(turn.response.hitl_draft)
                          }
                          className="flex-1 min-w-[180px] h-9 px-3 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Согласен — выставить счёт
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() =>
                            turn.response?.hitl_draft &&
                            void handleReject(turn.response.hitl_draft)
                          }
                          className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
                        >
                          <X className="w-3.5 h-3.5" />
                          Отклонить
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div ref={chatEndRef} />
        </div>

        {/* Compact Quick Chips */}
        {!hasUserMessages && flowStage === "idle" && (
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap gap-1.5">
            {quickChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={chip.action}
                className="px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200/80 text-[11px] font-medium text-slate-700 transition"
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        {/* Interactive Slash-Invoice Guided Panel (Step 2: Purpose from DAGGER / Step 3: Amount & Discount) */}
        {flowStage !== "idle" && selectedCp && (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/90 p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-slate-200 font-semibold text-slate-900">
                  <User className="w-3 h-3 text-slate-500" />
                  /{selectedCp.name}
                </span>
                {selectedPurpose && (
                  <button
                    type="button"
                    onClick={() => {
                      setFlowStage("purpose");
                      setInput(`Введите назначение платежа [${selectedPurpose}]`);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 hover:border-slate-300"
                    title="Нажмите, чтобы изменить назначение"
                  >
                    [{selectedPurpose}]
                  </button>
                )}
                {loadingAssist ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Опрос {memoryBackend.toUpperCase()}...
                  </span>
                ) : (
                  assist && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 font-mono text-[10px] font-semibold text-emerald-800">
                      {assist.memory_backend.toUpperCase()} · {assist.dagger_latency_ms} ms
                    </span>
                  )
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  resetInvoiceFlow();
                  setInput("");
                }}
                className="text-[11px] text-slate-500 hover:text-slate-800 inline-flex items-center gap-0.5"
              >
                <X className="w-3.5 h-3.5" />
                Отмена
              </button>
            </div>

            {/* Step 2: Purpose selection from DAGGER or New Purpose [] */}
            {flowStage === "purpose" && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-700">
                  Шаг 2 из 3 · Выберите назначение платежа из памяти {memoryBackend.toUpperCase()} или задайте новое:
                </div>
                {!loadingAssist && assist && assist.suggested_purposes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {assist.suggested_purposes.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => handlePickPurpose(p)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-50 text-[11px] font-medium text-emerald-950 inline-flex items-center gap-1.5 transition text-left"
                      >
                        <Sparkles className="w-3 h-3 text-emerald-600 shrink-0" />
                        <span>{p}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handleInsertNewPurposeTemplate}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-[11px] font-semibold text-slate-800 inline-flex items-center gap-1 transition"
                  >
                    <Plus className="w-3 h-3" />
                    Новое назначение: Введите назначение платежа []
                  </button>
                  {!loadingAssist && assist && assist.suggested_purposes.length === 0 && (
                    <span className="text-[11px] text-slate-500">
                      У этого клиента ещё нет прошлых назначений — нажмите кнопку выше и введите текст в скобках []
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Step 3: Amount + DAGGER Payment Discipline & Discount Recommendation */}
            {flowStage === "amount" && (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-slate-700">
                  Шаг 3 из 3 · Укажите сумму счёта — проверьте рекомендацию по скидке из {memoryBackend.toUpperCase()}:
                </div>
                {assist && (
                  <div
                    className={`rounded-lg px-3 py-2 text-[11px] border space-y-1.5 ${
                      assist.payment_discipline === "reliable"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                        : assist.payment_discipline === "late_or_risky"
                          ? "bg-amber-50 border-amber-200 text-amber-950"
                          : "bg-sky-50 border-sky-200 text-sky-950"
                    }`}
                  >
                    <div className="flex items-start gap-1.5">
                      <Percent className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span className="leading-snug">{assist.discount_rationale}</span>
                    </div>
                    {assist.payment_discipline !== "reliable" &&
                      Number(assist.max_rule_discount_pct) > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => setChosenDiscountPct(assist.max_rule_discount_pct)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition ${
                              chosenDiscountPct === assist.max_rule_discount_pct
                                ? "bg-amber-600 text-white border-amber-600"
                                : "bg-white text-amber-900 border-amber-300 hover:bg-amber-100"
                            }`}
                          >
                            Макс. скидка по {assist.memory_backend.toUpperCase()}:{" "}
                            {Number(assist.max_rule_discount_pct)}%
                          </button>
                          <button
                            type="button"
                            onClick={() => setChosenDiscountPct("0.00")}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition ${
                              chosenDiscountPct === "0.00"
                                ? "bg-slate-800 text-white border-slate-800"
                                : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                            }`}
                          >
                            Без скидки (0%)
                          </button>
                        </div>
                      )}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {assist?.last_amount && (
                      <button
                        type="button"
                        onClick={() => {
                          setInput(String(Math.round(Number(assist.last_amount))));
                          inputRef.current?.focus();
                        }}
                        className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:bg-slate-100 text-[11px] font-medium text-slate-700 tabular-nums"
                      >
                        Прошлая сумма: {formatRub(assist.last_amount)}
                      </button>
                    )}
                  </div>
                  {parsedAmountPreview !== null && finalAmountPreview !== null && (
                    <div className="text-[11px] font-semibold text-slate-800 tabular-nums inline-flex items-center gap-1">
                      <span>К оплате:</span>
                      {discountNum > 0 && (
                        <span className="text-slate-400 line-through">
                          {formatRub(parsedAmountPreview)}
                        </span>
                      )}
                      <span className="text-emerald-700 font-bold">
                        {formatRub(finalAmountPreview)}
                      </span>
                      {discountNum > 0 && (
                        <span className="text-amber-700">(−{discountNum}%)</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Input Row + Floating `/` Counterparty Autocomplete Dropdown */}
        <div className="relative mt-3 pt-3 border-t border-slate-100">
          {slashMatch && (
            <div className="absolute left-0 right-0 bottom-full mb-2 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden z-30">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-semibold text-slate-700">
                  {slashMatch.query.trim()
                    ? `Подбор контрагента по «${slashMatch.query.trim()}»`
                    : "3 последних сохранённых контрагента — введите буквы для поиска"}
                </span>
                <span className="font-mono text-[10px]">↑↓ Enter · Esc</span>
              </div>
              {matchedCounterparties.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-500">
                  Контрагент по «{slashMatch.query.trim()}» не найден — добавьте его в разделе «Контрагенты».
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {matchedCounterparties.map((cp, idx) => (
                    <button
                      key={cp.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        void handleSelectCounterparty(cp);
                      }}
                      className={`w-full px-3 py-2.5 text-left flex items-center justify-between gap-3 transition ${
                        idx === activeDropIdx ? "bg-sky-50" : "hover:bg-slate-50"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {cp.name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {cp.email || cp.phone || cp.inn || cp.slug}
                        </div>
                      </div>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium shrink-0">
                        Выбрать
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex gap-2"
          >
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={inputPlaceholder}
              className="flex-1 h-10 rounded-xl border border-slate-200 px-3.5 text-xs focus:outline-none focus:ring-2 focus:ring-sky-200"
            />
            <button
              type="submit"
              disabled={sending || (flowStage === "idle" && !input.trim()) || (flowStage === "amount" && parsedAmountPreview === null)}
              className="h-10 px-4 rounded-xl btn-accent text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              {flowStage === "purpose" ? (
                <>
                  <ArrowRight className="w-3.5 h-3.5" />
                  Далее
                </>
              ) : flowStage === "amount" ? (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  {sending ? "Создаю..." : "Сформировать счёт"}
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  {sending ? "Думаю..." : "Отправить"}
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
