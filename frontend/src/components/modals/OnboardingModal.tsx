"use client";

import React, { useState } from "react";
import { AlertCircle, CheckCircle2, PlugZap, X } from "lucide-react";

interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  onProbeMcp: (payload: { mcp_url: string; mcp_token: string }) => Promise<{
    ok: boolean;
    store_mode: string;
    available_tools: string[];
    latency_ms: number;
  } | null>;
  onCreateTenant: (payload: Record<string, unknown>) => Promise<boolean>;
  busyAction: boolean;
}

export function OnboardingModal({
  open,
  onClose,
  onProbeMcp,
  onCreateTenant,
  busyAction,
}: OnboardingModalProps) {
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("edtech");
  const [mcpUrl, setMcpUrl] = useState("https://mcp.yookassa.ru/hackathon");
  const [mcpToken, setMcpToken] = useState("");
  const [taxSystem, setTaxSystem] = useState(2);
  const [vatCode, setVatCode] = useState(1);
  const [fallbackEmail, setFallbackEmail] = useState("receipts@example.com");
  const [openingBalance, setOpeningBalance] = useState("150000");
  const [safetyBuffer, setSafetyBuffer] = useState("40000");
  const [maxDiscount, setMaxDiscount] = useState("5");
  const [rule, setRule] = useState(
    "VIP-клиентам не предлагать скидку — сначала мягкое напоминание с 0%."
  );
  const [probeState, setProbeState] = useState<{
    kind: "loading" | "ok" | "err";
    text: string;
  } | null>(null);

  if (!open) return null;

  const handleProbe = async () => {
    if (!mcpToken.trim()) return;
    setProbeState({ kind: "loading", text: "Проверяем подключение..." });
    const res = await onProbeMcp({ mcp_url: mcpUrl, mcp_token: mcpToken.trim() });
    if (res?.ok) {
      setProbeState({
        kind: "ok",
        text: `Подключено! Доступно ${res.available_tools.length} инструментов (${res.latency_ms} мс)`,
      });
    } else {
      setProbeState({ kind: "err", text: "Не удалось проверить токен" });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !mcpToken.trim()) return;
    const ok = await onCreateTenant({
      name: name.trim(),
      industry_preset: industry,
      timezone: "Europe/Moscow",
      mcp_url: mcpUrl,
      mcp_token: mcpToken.trim(),
      send_receipts: true,
      tax_system_code: taxSystem,
      default_vat_code: vatCode,
      fallback_receipt_email: fallbackEmail.trim() || null,
      opening_balance: openingBalance,
      safety_buffer: safetyBuffer,
      max_discount_pct: maxDiscount,
      constitution_rules: rule.trim() ? [rule.trim()] : [],
    });
    if (ok) {
      setName("");
      setMcpToken("");
      setProbeState(null);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="card-surface w-full max-w-xl p-6 space-y-4 max-h-[92vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display font-bold text-base text-slate-900">
              Подключить новую кассу ЮKassa за 60 секунд
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Токен шифруется Fernet, автоматически создаётся справочник ДДС и изолированная память
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-100 inline-flex items-center justify-center text-slate-500 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Название компании</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Напр. Онлайн-школа Альфа"
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
              required
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Отраслевой пресет ДДС</label>
            <select
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
            >
              <option value="edtech">Онлайн-школа (EdTech)</option>
              <option value="saas">SaaS / Подписки</option>
              <option value="agency">Агентство / Студия</option>
              <option value="b2b_wholesale">B2B / Опт</option>
              <option value="custom">Базовый</option>
            </select>
          </div>
        </div>

        <div className="space-y-2.5 rounded-xl bg-slate-50 border border-slate-200 p-3.5">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Сервер MCP ЮKassa</label>
            <input
              type="text"
              value={mcpUrl}
              onChange={(e) => setMcpUrl(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-mono ui-input"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Токен доступа MCP</label>
            <input
              type="password"
              value={mcpToken}
              onChange={(e) => setMcpToken(e.target.value)}
              placeholder="Вставьте секретный токен магазина"
              className="w-full h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-mono ui-input"
              required
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void handleProbe()}
              className="h-8 px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
            >
              <PlugZap className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              Проверить подключение
            </button>
            {probeState && (
              <span
                className={`text-[11px] font-medium inline-flex items-center gap-1 ${
                  probeState.kind === "ok"
                    ? "text-emerald-700"
                    : probeState.kind === "err"
                      ? "text-rose-700"
                      : "text-slate-600"
                }`}
              >
                {probeState.kind === "ok" && <CheckCircle2 className="w-3.5 h-3.5" />}
                {probeState.kind === "err" && <AlertCircle className="w-3.5 h-3.5" />}
                {probeState.text}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">СНО (54-ФЗ)</label>
            <select
              value={taxSystem}
              onChange={(e) => setTaxSystem(Number(e.target.value))}
              className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
            >
              <option value={2}>УСН (доходы)</option>
              <option value={1}>ОСН</option>
              <option value={3}>УСН (доходы − расходы)</option>
              <option value={6}>Патент</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">НДС (54-ФЗ)</label>
            <select
              value={vatCode}
              onChange={(e) => setVatCode(Number(e.target.value))}
              className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
            >
              <option value={1}>Без НДС</option>
              <option value={2}>0%</option>
              <option value={3}>10%</option>
              <option value={4}>20%</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">
            Резервный email для фискальных чеков
          </label>
          <input
            type="email"
            value={fallbackEmail}
            onChange={(e) => setFallbackEmail(e.target.value)}
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
          />
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Стартовый остаток (₽)</label>
            <input
              type="text"
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Резерв (₽)</label>
            <input
              type="text"
              value={safetyBuffer}
              onChange={(e) => setSafetyBuffer(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Макс. скидка (%)</label>
            <input
              type="text"
              value={maxDiscount}
              onChange={(e) => setMaxDiscount(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Стартовое правило CFO</label>
          <input
            type="text"
            value={rule}
            onChange={(e) => setRule(e.target.value)}
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-600"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={busyAction}
            className="h-9 px-5 rounded-lg btn-accent text-xs font-semibold"
          >
            Подключить и синхронизировать
          </button>
        </div>
      </form>
    </div>
  );
}
