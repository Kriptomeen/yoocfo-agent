"use client";

import React, { useEffect, useState } from "react";
import { KeyRound, Plus, Save, ShieldCheck, Sparkles } from "lucide-react";
import type { MemoryRuleHit, TenantOut } from "@/lib/types";

interface SettingsScreenProps {
  tenant: TenantOut | null;
  rules: MemoryRuleHit[];
  onUpdatePolicy: (payload: Record<string, unknown>) => Promise<void>;
  onAddRule: (ruleText: string) => Promise<void>;
  onProbeGigaChat: () => Promise<{ ok: boolean; model: string; latency_ms: number } | null>;
  busyAction: boolean;
}

export function SettingsScreen({
  tenant,
  rules,
  onUpdatePolicy,
  onAddRule,
  onProbeGigaChat,
  busyAction,
}: SettingsScreenProps) {
  const [openingBalance, setOpeningBalance] = useState("265000.00");
  const [safetyBuffer, setSafetyBuffer] = useState("50000.00");
  const [maxDiscount, setMaxDiscount] = useState("5.00");
  const [maxAction, setMaxAction] = useState("500000.00");
  const [taxSystem, setTaxSystem] = useState(2);
  const [vatCode, setVatCode] = useState(1);
  const [fallbackEmail, setFallbackEmail] = useState("");
  const [newRule, setNewRule] = useState("");
  const [gigaStatus, setGigaStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!tenant) return;
    setOpeningBalance(tenant.opening_balance);
    setSafetyBuffer(tenant.safety_buffer);
    setMaxDiscount(tenant.max_discount_pct);
    setMaxAction(tenant.max_single_action_amount);
    setTaxSystem(tenant.tax_system_code);
    setVatCode(tenant.default_vat_code);
    setFallbackEmail(tenant.fallback_receipt_email ?? "");
  }, [tenant]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await onUpdatePolicy({
      opening_balance: openingBalance,
      safety_buffer: safetyBuffer,
      max_discount_pct: maxDiscount,
      max_single_action_amount: maxAction,
      tax_system_code: taxSystem,
      default_vat_code: vatCode,
      fallback_receipt_email: fallbackEmail || null,
    });
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRule.trim()) return;
    await onAddRule(newRule.trim());
    setNewRule("");
  };

  const handleTestGiga = async () => {
    setGigaStatus("Проверка...");
    const res = await onProbeGigaChat();
    if (res?.ok) {
      setGigaStatus(`OK: ${res.model} (${res.latency_ms} ms)`);
    } else {
      setGigaStatus("Не подключён (работает детерминированный fallback)");
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
      {/* PolicyGuard & 54-FZ Settings */}
      <form onSubmit={(e) => void handleSave(e)} className="card-surface p-5 space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-blue-600" />
          <h3 className="font-display font-bold text-sm text-slate-900">
            Подключение ЮKassa MCP, 54-ФЗ и лимиты PolicyGuard
          </h3>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">MCP URL</label>
            <input
              type="text"
              disabled
              value={tenant?.mcp_url ?? ""}
              className="w-full h-[38px] rounded-lg border border-slate-200 bg-[#F1F5F9] px-3 text-xs font-mono text-slate-600"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">MCP-токен (Fernet)</label>
            <input
              type="text"
              disabled
              value={tenant?.masked_mcp_token || "••••••"}
              className="w-full h-[38px] rounded-lg border border-slate-200 bg-[#F1F5F9] px-3 text-xs font-mono text-slate-600"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Стартовый остаток (₽)</label>
            <input
              type="text"
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Неснижаемый резерв (₽)</label>
            <input
              type="text"
              value={safetyBuffer}
              onChange={(e) => setSafetyBuffer(e.target.value)}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Макс. скидка PolicyGuard (%)</label>
            <input
              type="text"
              value={maxDiscount}
              onChange={(e) => setMaxDiscount(e.target.value)}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Лимит 1 операции (₽)</label>
            <input
              type="text"
              value={maxAction}
              onChange={(e) => setMaxAction(e.target.value)}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">СНО (54-ФЗ)</label>
            <select
              value={taxSystem}
              onChange={(e) => setTaxSystem(Number(e.target.value))}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
            >
              <option value={1}>1 — ОСН</option>
              <option value={2}>2 — УСН доход</option>
              <option value={3}>3 — УСН д-р</option>
              <option value={6}>6 — Патент</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">НДС (54-ФЗ)</label>
            <select
              value={vatCode}
              onChange={(e) => setVatCode(Number(e.target.value))}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
            >
              <option value={1}>1 — Без НДС</option>
              <option value={2}>2 — 0%</option>
              <option value={3}>3 — 10%</option>
              <option value={4}>4 — 20%</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">Fallback email чека</label>
            <input
              type="email"
              value={fallbackEmail}
              onChange={(e) => setFallbackEmail(e.target.value)}
              className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={busyAction}
          className="h-10 px-4 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Save className="w-3.5 h-3.5" />
          Сохранить политику и 54-ФЗ
        </button>
      </form>

      {/* GigaChat & CFO_Constitution Rules */}
      <div className="space-y-5">
        <div className="card-surface p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <h3 className="font-display font-bold text-sm text-slate-900">
                GigaChat API (LLM-оркестратор · 152-ФЗ PII Masking)
              </h3>
            </div>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleTestGiga()}
              className="h-8 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              Проверить GigaChat
            </button>
          </div>
          {gigaStatus && (
            <div className="text-xs font-mono px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-800">
              {gigaStatus}
            </div>
          )}
        </div>

        <form onSubmit={(e) => void handleAddRule(e)} className="card-surface p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <h3 className="font-display font-bold text-sm text-slate-900">
              Правила памяти (CFO_Constitution · DAGGER / SQLite)
            </h3>
          </div>
          <div className="space-y-2">
            {rules.map((r, i) => (
              <div
                key={r.node_id ?? String(i)}
                className="text-xs p-2.5 rounded-lg bg-emerald-50 border border-emerald-100 text-emerald-950"
              >
                {r.text}
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newRule}
              onChange={(e) => setNewRule(e.target.value)}
              placeholder="Напр. Корпоративным клиентам скидка 0% — сначала мягкое напоминание"
              className="flex-1 h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
            />
            <button
              type="submit"
              disabled={busyAction || !newRule.trim()}
              className="h-[38px] px-3.5 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Добавить
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
