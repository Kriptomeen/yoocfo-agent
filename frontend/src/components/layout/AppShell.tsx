"use client";

import React, { useState } from "react";
import {
  Activity,
  Bot,
  CalendarDays,
  ChevronDown,
  CreditCard,
  Download,
  FileSpreadsheet,
  LayoutDashboard,
  Link2,
  Menu,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Terminal,
  Users,
  X,
} from "lucide-react";
import type { NavTab, TenantOut, ThemeKey } from "@/lib/types";

interface AppShellProps {
  tenants: TenantOut[];
  activeTenant: TenantOut | null;
  onSelectTenant: (id: string) => void;
  onOpenOnboarding: () => void;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  horizonDays: number;
  onChangeHorizon: (days: number) => void;
  theme: ThemeKey;
  onChangeTheme: (theme: ThemeKey) => void;
  onOpenInspector: () => void;
  onSync: () => void;
  syncing: boolean;
  onExportCsv: () => void;
  onRunCashGuard: () => void;
  runningGuard: boolean;
  counts: {
    transactions: number;
    obligations: number;
    invoices: number;
    invoicesArchived?: number;
    counterparties: number;
  };
  memoryBackend: string;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "overview",
    label: "Обзор кассы",
    subtitle: "Баланс, проактивный Cash-Guard и защита от разрывов",
    icon: LayoutDashboard,
  },
  {
    id: "forecast",
    label: "ДДС и прогноз",
    subtitle: "3 сценария остатка, структура ДДС и дожим GMV",
    icon: FileSpreadsheet,
  },
  {
    id: "operations",
    label: "Операции",
    subtitle: "Реестр платежей, разметка ДДС и возвраты 54-ФЗ",
    icon: CreditCard,
  },
  {
    id: "calendar",
    label: "Платёжный календарь",
    subtitle: "Сетка списаний на 14 дней и защита критичных выплат",
    icon: CalendarDays,
  },
  {
    id: "invoices",
    label: "Счета и ссылки",
    subtitle: "Платёжные ссылки ЮKassa, чеки 54-ФЗ и доставка",
    icon: Link2,
  },
  {
    id: "counterparties",
    label: "Контрагенты",
    subtitle: "Контакты клиентов для чеков 54-ФЗ и лимиты скидок",
    icon: Users,
  },
  {
    id: "chat",
    label: "AI-казначей",
    subtitle: "Диалоговый агент с Tool Trace и HITL-подтверждением",
    icon: Bot,
  },
  {
    id: "settings",
    label: "Настройки и API",
    subtitle: "Доступ к кассе, лимиты PolicyGuard и правила CFO",
    icon: Settings,
  },
];

const THEME_DOTS: Array<{ key: ThemeKey; color: string; title: string }> = [
  { key: "cobalt", color: "#2563EB", title: "Cobalt" },
  { key: "emerald", color: "#059669", title: "Emerald" },
  { key: "indigo", color: "#4F46E5", title: "Indigo" },
];

export function AppShell({
  tenants,
  activeTenant,
  onSelectTenant,
  onOpenOnboarding,
  activeTab,
  onSelectTab,
  horizonDays,
  onChangeHorizon,
  theme,
  onChangeTheme,
  onOpenInspector,
  onSync,
  syncing,
  onExportCsv,
  onRunCashGuard,
  runningGuard,
  counts,
  memoryBackend,
  children,
}: AppShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const currentMeta = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const badgeFor = (id: NavTab): { text: string; title?: string } | null => {
    if (id === "operations" && counts.transactions > 0) {
      return { text: String(counts.transactions), title: `Всего операций: ${counts.transactions}` };
    }
    if (id === "calendar" && counts.obligations > 0) {
      return {
        text: String(counts.obligations),
        title: `Активных неоплаченных обязательств: ${counts.obligations}`,
      };
    }
    if (id === "invoices" && counts.invoices > 0) {
      const arch = counts.invoicesArchived ?? 0;
      return {
        text: String(counts.invoices),
        title:
          arch > 0
            ? `Активных счетов: ${counts.invoices} · В архиве: ${arch}`
            : `Активных счетов к оплате: ${counts.invoices}`,
      };
    }
    if (id === "counterparties" && counts.counterparties > 0) {
      return {
        text: String(counts.counterparties),
        title: `Сохранено контрагентов: ${counts.counterparties}`,
      };
    }
    if (id === "chat") return { text: "AI", title: "AI-казначей" };
    return null;
  };

  return (
    <div className="min-h-screen flex bg-[#F3F6FB] text-slate-900">
      {/* Mobile Sidebar Backdrop (< lg) */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Executive Dark Sidebar — persistent on lg+, slide-over drawer on mobile/tablet */}
      <aside
        className={`w-[264px] shrink-0 h-screen flex flex-col bg-gradient-to-b from-[#0B1221] to-[#0F172A] text-slate-200 border-r border-white/10 transition-transform duration-200 z-50 fixed top-0 left-0 lg:sticky ${
          mobileNavOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        {/* Brand */}
        <div className="px-5 pt-5 pb-4 flex items-center justify-between gap-2 border-b border-white/10">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center text-white font-display font-bold text-sm shadow-md shrink-0"
              style={{ backgroundColor: "var(--accent)" }}
            >
              YC
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-[15px] tracking-tight text-white leading-tight">
                YooCFO Agent
              </div>
              <div className="text-[11px] text-slate-300">Казначейство бизнеса · MCP</div>
            </div>
          </div>
          <button
            type="button"
            aria-label="Закрыть меню"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden h-8 w-8 rounded-lg hover:bg-white/10 text-slate-300 inline-flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tenant Switcher */}
        <div className="px-4 py-3.5 border-b border-white/10 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-300 uppercase tracking-wider">
            <span>Магазин ЮKassa</span>
            <span className="inline-flex items-center gap-1.5 text-emerald-400 normal-case font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 pulse-live" />
              {activeTenant?.store_mode === "live_hackathon_full" ? "9/9 MCP" : "MCP"}
            </span>
          </div>
          <div className="relative">
            <select
              aria-label="Выбрать магазин ЮKassa"
              value={activeTenant?.id ?? ""}
              onChange={(e) => onSelectTenant(e.target.value)}
              className="w-full h-9 rounded-lg bg-slate-800/90 border border-white/15 pl-2.5 pr-9 text-xs text-white ui-select-dark focus:outline-none focus:ring-2 focus:ring-blue-500/60"
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id} className="bg-slate-900 text-white">
                  {t.name}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none w-3.5 h-3.5 text-slate-300 absolute right-2.5 top-1/2 -translate-y-1/2"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              onOpenOnboarding();
            }}
            className="w-full h-8 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 transition"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Подключить новую кассу
          </button>
        </div>

        {/* 8 Nav Tabs */}
        <nav aria-label="Основная навигация" className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.id === activeTab;
            const badge = badgeFor(item.id);
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  onSelectTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[13px] font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/90 ${
                  active
                    ? "bg-white/12 text-white shadow-sm"
                    : "text-slate-300 hover:bg-white/5 hover:text-white"
                }`}
                style={
                  active
                    ? {
                        background:
                          "linear-gradient(90deg, rgba(37,99,235,0.28) 0%, rgba(255,255,255,0.06) 100%)",
                        borderLeft: "3px solid var(--accent)",
                      }
                    : undefined
                }
              >
                <span className="flex items-center gap-2.5 min-w-0 truncate">
                  <Icon className="w-4 h-4 shrink-0 opacity-85" />
                  <span className="truncate">{item.label}</span>
                </span>
                {badge && (
                  <span
                    title={badge.title}
                    className={`ml-2 px-1.5 py-0.5 rounded-md text-[10px] tabular-nums inline-flex items-center gap-1 ${
                      item.id === "chat"
                        ? "bg-emerald-500/15 text-emerald-300 font-semibold"
                        : "bg-white/10 font-mono text-slate-200"
                    }`}
                  >
                    {item.id === "chat" && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    )}
                    {badge.text}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Integrations & Cash-Guard */}
        <div className="p-4 border-t border-white/10 bg-slate-950/40 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              ЮKassa · GigaChat · {memoryBackend.toUpperCase()}
            </span>
          </div>
          <button
            type="button"
            disabled={runningGuard || !activeTenant}
            onClick={onRunCashGuard}
            className="w-full h-9 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
          >
            <Activity
              className={`w-3.5 h-3.5 ${runningGuard ? "animate-spin" : ""}`}
              style={{ color: "var(--accent)" }}
            />
            {runningGuard ? "Проверка Cash-Guard..." : "Проверить риск автономно"}
          </button>
        </div>
      </aside>

      {/* Main Canvas */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Sticky Topbar */}
        <header className="sticky top-0 z-20 bg-[#F3F6FB]/92 backdrop-blur-md border-b border-slate-200/80 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              aria-label="Открыть навигацию"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden h-9 w-9 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="font-display font-bold text-lg text-slate-900 leading-snug truncate">
                {currentMeta.label}
                {activeTenant ? (
                  <span className="hidden 2xl:inline text-slate-500 font-normal">
                    {" "}
                    · {activeTenant.name}
                  </span>
                ) : null}
              </h1>
              <p className="text-xs text-slate-600 leading-snug truncate">{currentMeta.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(activeTab === "overview" || activeTab === "forecast") && (
              <div className="inline-flex rounded-lg bg-white border border-slate-200 p-0.5">
                {[7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => onChangeHorizon(d)}
                    className={`px-2 py-1 rounded-md text-xs font-medium transition ${
                      horizonDays === d
                        ? "text-white shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                    style={horizonDays === d ? { backgroundColor: "var(--accent)" } : undefined}
                  >
                    {d}д
                  </button>
                ))}
              </div>
            )}

            {/* 3 Color Themes */}
            <div
              role="group"
              aria-label="Цветовая тема интерфейса"
              className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1.5"
            >
              {THEME_DOTS.map((dot) => (
                <button
                  key={dot.key}
                  type="button"
                  aria-label={`Тема: ${dot.title}`}
                  aria-pressed={theme === dot.key}
                  title={`Тема: ${dot.title}`}
                  onClick={() => onChangeTheme(dot.key)}
                  className={`w-3.5 h-3.5 rounded-full transition ${
                    theme === dot.key ? "ring-2 ring-offset-1 ring-slate-500 scale-110" : "opacity-65 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: dot.color }}
                />
              ))}
            </div>

            <button
              type="button"
              onClick={onOpenInspector}
              className="h-9 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              MCP Inspector
            </button>

            <button
              type="button"
              disabled={syncing || !activeTenant}
              onClick={onSync}
              className="h-9 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              Обновить
            </button>

            <button
              type="button"
              onClick={onExportCsv}
              className="h-9 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        </header>

        <main className="p-6 max-w-[1440px] w-full mx-auto space-y-5">{children}</main>
      </div>
    </div>
  );
}
