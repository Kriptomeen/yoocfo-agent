"use client";

import React, { useEffect, useState } from "react";
import { KeyRound, Plus, Save, ShieldCheck, Sparkles } from "lucide-react";
import type { MemoryRuleHit, TenantOut } from "@/lib/types";

interface SettingsScreenProps {
  tenant: TenantOut | null;
  rules: MemoryRuleHit[];
  onUpdatePolicy: (payload: Record<string, unknown>) => Promise<void>;
  onAddRule: (ruleText: string) => Promise<boolean>;
  onProbeGigaChat: () => Promise<{ ok: boolean; model: string; latency_ms: number; error?: string } | null>;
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
  const [openingBalance, setOpeningBalance] = useState(tenant?.opening_balance ?? "");
  const [safetyBuffer, setSafetyBuffer] = useState(tenant?.safety_buffer ?? "");
  const [monthlyTarget, setMonthlyTarget] = useState(tenant?.monthly_revenue_target ?? "");
  const [maxDiscount, setMaxDiscount] = useState(tenant?.max_discount_pct ?? "");
  const [maxAction, setMaxAction] = useState(tenant?.max_single_action_amount ?? "");
  const [taxSystem, setTaxSystem] = useState(tenant?.tax_system_code ?? 2);
  const [vatCode, setVatCode] = useState(tenant?.default_vat_code ?? 1);
  const [fallbackEmail, setFallbackEmail] = useState(tenant?.fallback_receipt_email ?? "");
  const [newRule, setNewRule] = useState("");
  const [gigaStatus, setGigaStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!tenant) return;
    setOpeningBalance(tenant.opening_balance);
    setSafetyBuffer(tenant.safety_buffer);
    setMonthlyTarget(tenant.monthly_revenue_target);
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
      monthly_revenue_target: monthlyTarget,
      max_discount_pct: maxDiscount,
      max_single_action_amount: maxAction,
      tax_system_code: taxSystem,
      default_vat_code: vatCode,
      fallback_receipt_email: fallbackEmail.trim() || null,
    });
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRule.trim()) return;
    const ok = await onAddRule(newRule.trim());
    if (ok) setNewRule("");
  };

  const handleTestGiga = async () => {
    setGigaStatus("Проверка...");
    const res = await onProbeGigaChat();
    if (res?.ok) {
      setGigaStatus(`Подключено: ${res.model} (${res.latency_ms} мс, TLS Минцифры)`);
    } else {
      setGigaStatus(
        res?.error
          ? `Ошибка подключения: ${res.error} (работает детерминированный режим)`
          : "Не подключён (работает детерминированный режим)"
      );
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
      {/* Grouped PolicyGuard & 54-FZ Settings */}
      <form onSubmit={(e) => void handleSave(e)} className="card-surface p-5 space-y-5">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
          <h3 className="font-display font-bold text-sm text-slate-900">
            Параметры кассы, лимиты и 54-ФЗ
          </h3>
        </div>

        {/* Group 1: MCP Access */}
        <div className="space-y-2.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Подключение к ЮKassa MCP
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">Сервер MCP</label>
            <input
              type="text"
              disabled
              value={tenant?.mcp_url ?? ""}
              className="w-full h-10 rounded-lg border border-slate-200 bg-slate-100 px-3 text-xs font-mono text-slate-600"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-600">
              Токен доступа (зашифрован Fernet)
            </label>
            <input
              type="text"
              disabled
              value={tenant?.masked_mcp_token || "••••••"}
              className="w-full h-10 rounded-lg border border-slate-200 bg-slate-100 px-3 text-xs font-mono text-slate-600"
            />
          </div>
        </div>

        {/* Group 2: Treasury & PolicyGuard */}
        <div className="border-t border-slate-100 pt-4 space-y-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Баланс и защитные лимиты PolicyGuard
          </div>
          <div className="grid grid-cols-2 gap-3">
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
              <label className="text-xs font-medium text-slate-700">Неснижаемый резерв (₽)</label>
              <input
                type="text"
                value={safetyBuffer}
                onChange={(e) => setSafetyBuffer(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-700">
              План чистой выручки за месяц (₽)
            </label>
            <input
              type="text"
              value={monthlyTarget}
              onChange={(e) => setMonthlyTarget(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Максимальная скидка (%)</label>
              <input
                type="text"
                value={maxDiscount}
                onChange={(e) => setMaxDiscount(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Лимит 1 операции (₽)</label>
              <input
                type="text"
                value={maxAction}
                onChange={(e) => setMaxAction(e.target.value)}
                className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
              />
            </div>
          </div>
        </div>

        {/* Group 3: 54-FZ Fiscalization */}
        <div className="border-t border-slate-100 pt-4 space-y-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Фискализация чеков (54-ФЗ)
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Система налогообложения</label>
              <select
                value={taxSystem}
                onChange={(e) => setTaxSystem(Number(e.target.value))}
                className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
              >
                <option value={1}>ОСН</option>
                <option value={2}>УСН (доходы)</option>
                <option value={3}>УСН (доходы − расходы)</option>
                <option value={6}>Патент</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Ставка НДС</label>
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
              Резервный email для чеков (если у клиента не указан)
            </label>
            <input
              type="email"
              value={fallbackEmail}
              onChange={(e) => setFallbackEmail(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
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

      {/* GigaChat & CFO Rules */}
      <div className="space-y-5">
        <div className="card-surface p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
              <div className="min-w-0">
                <h3 className="font-display font-bold text-sm text-slate-900">
                  GigaChat API (152-ФЗ маскирование ПДн)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Email, телефоны, карты и ИНН маскируются до отправки в LLM
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleTestGiga()}
              className="h-9 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0"
            >
              Проверить GigaChat
            </button>
          </div>
          {gigaStatus && (
            <div className="text-xs px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-800">
              {gigaStatus}
            </div>
          )}
        </div>

        <form onSubmit={(e) => void handleAddRule(e)} className="card-surface p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">
                Правила финансового директора
              </h3>
              <p className="text-[11px] text-slate-500">
                Учитываются агентом Cash-Guard и AI-казначеем при каждом плане
              </p>
            </div>
          </div>
          <div className="space-y-2">
            {rules.map((r, i) => (
              <div
                key={r.node_id ?? String(i)}
                className="text-xs p-3 rounded-xl bg-emerald-50/80 border border-emerald-100 text-emerald-950 leading-relaxed"
              >
                {r.text}
              </div>
            ))}
          </div>
          <div className="flex gap-2 pt-1">
            <input
              type="text"
              value={newRule}
              onChange={(e) => setNewRule(e.target.value)}
              placeholder="Напр. VIP-клиентам сначала напоминание без скидки"
              className="flex-1 h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
            />
            <button
              type="submit"
              disabled={busyAction || !newRule.trim()}
              className="h-10 px-3.5 rounded-lg btn-accent text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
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
