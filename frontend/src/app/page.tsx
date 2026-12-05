"use client";

import React, { useCallback, useEffect, useState } from "react";
import { McpInspectorDrawer } from "@/components/inspector/McpInspectorDrawer";
import { AppShell } from "@/components/layout/AppShell";
import { OnboardingModal } from "@/components/modals/OnboardingModal";
import { CalendarScreen } from "@/components/screens/CalendarScreen";
import { ChatScreen } from "@/components/screens/ChatScreen";
import { CounterpartiesScreen } from "@/components/screens/CounterpartiesScreen";
import { ForecastScreen } from "@/components/screens/ForecastScreen";
import { InvoicesScreen } from "@/components/screens/InvoicesScreen";
import { OperationsScreen } from "@/components/screens/OperationsScreen";
import { OverviewScreen } from "@/components/screens/OverviewScreen";
import { SettingsScreen } from "@/components/screens/SettingsScreen";
import { ApiClientError, api } from "@/lib/api";
import { exportTransactionsCsv } from "@/lib/format";
import type {
  ActionPlanOut,
  AnalyticsSummary,
  CounterpartyOut,
  DdsCategoryOut,
  ForecastOut,
  InvoiceOut,
  McpAuditLogOut,
  MemoryRuleHit,
  NavTab,
  ObligationOut,
  TenantOut,
  ThemeKey,
  TransactionRow,
} from "@/lib/types";

export default function YooCfoWorkspacePage() {
  const [tenants, setTenants] = useState<TenantOut[]>([]);
  const [activeTenantId, setActiveTenantId] = useState<string>("");
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>("overview");
  const [horizonDays, setHorizonDays] = useState<number>(14);
  const [theme, setTheme] = useState<ThemeKey>("cobalt");
  const [memoryBackend, setMemoryBackend] = useState<string>("sqlite");

  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [forecast, setForecast] = useState<ForecastOut | null>(null);
  const [obligations, setObligations] = useState<ObligationOut[]>([]);
  const [transactions, setTransactions] = useState<TransactionRow[]>([]);
  const [categories, setCategories] = useState<DdsCategoryOut[]>([]);
  const [plans, setPlans] = useState<ActionPlanOut[]>([]);
  const [invoices, setInvoices] = useState<InvoiceOut[]>([]);
  const [counterparties, setCounterparties] = useState<CounterpartyOut[]>([]);
  const [rules, setRules] = useState<MemoryRuleHit[]>([]);
  const [mcpLogs, setMcpLogs] = useState<McpAuditLogOut[]>([]);

  const [syncing, setSyncing] = useState(false);
  const [runningGuard, setRunningGuard] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const showToast = useCallback((kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 4500);
  }, []);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiClientError) {
        showToast("err", `[${err.code}] ${err.message}`);
      } else if (err instanceof Error) {
        showToast("err", err.message);
      } else {
        showToast("err", "Неизвестная ошибка запроса");
      }
    },
    [showToast]
  );

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [activeTab]);

  const loadTenantData = useCallback(
    async (tid: string, horizon: number) => {
      if (!tid) return;
      try {
        const [
          sess,
          an,
          fc,
          obs,
          txs,
          cats,
          pls,
          invs,
          cps,
          rls,
          logs,
        ] = await Promise.all([
          api.createSession("Финдиректор (CFO)", tid),
          api.getAnalyticsSummary(tid),
          api.getForecast(tid, horizon),
          api.listObligations(tid),
          api.listTransactions(tid),
          api.listCategories(tid),
          api.listActionPlans(tid),
          api.listInvoices(tid),
          api.listCounterparties(tid),
          api.listRules(tid),
          api.listMcpLogs(tid),
        ]);
        setSessionToken(sess.session_token);
        setAnalytics(an);
        setForecast(fc);
        setObligations(obs.items);
        setTransactions(txs.items);
        setCategories(cats.items);
        setPlans(pls.items);
        setInvoices(invs.items);
        setCounterparties(cps.items);
        setRules(rls.items);
        setMemoryBackend(rls.memory_backend);
        setMcpLogs(logs.items);
      } catch (err) {
        handleError(err);
      }
    },
    [handleError]
  );

  const bootstrap = useCallback(async () => {
    try {
      const [h, tList] = await Promise.all([api.health(), api.listTenants()]);
      setMemoryBackend(h.memory_backend);
      setTenants(tList.items);
      if (tList.items.length > 0) {
        const firstId = tList.items[0].id;
        setActiveTenantId(firstId);
        await loadTenantData(firstId, horizonDays);
      }
    } catch (err) {
      handleError(err);
    }
  }, [handleError, horizonDays, loadTenantData]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const activeTenant = tenants.find((t) => t.id === activeTenantId) ?? null;
  const activePlan = plans[0] ?? null;

  const handleSelectTenant = async (tid: string) => {
    setActiveTenantId(tid);
    await loadTenantData(tid, horizonDays);
  };

  const handleChangeHorizon = async (days: number) => {
    setHorizonDays(days);
    if (activeTenantId) {
      try {
        const fc = await api.getForecast(activeTenantId, days, activePlan?.id);
        setForecast(fc);
      } catch (err) {
        handleError(err);
      }
    }
  };

  const handleSync = async () => {
    if (!activeTenantId) return;
    setSyncing(true);
    try {
      const res = await api.syncTenant(activeTenantId, 30, true);
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Синхронизировано: ${res.payments_fetched} плат., ${res.refunds_fetched} возвр. (${res.duration_ms} мс)`
      );
    } catch (err) {
      handleError(err);
    } finally {
      setSyncing(false);
    }
  };

  const handleRunCashGuard = async () => {
    if (!activeTenantId) return;
    setRunningGuard(true);
    try {
      const res = await api.triggerCashGuard(activeTenantId, horizonDays);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Cash-Guard обновил план: ${res.items_count} действий готовы к HITL`);
    } catch (err) {
      handleError(err);
    } finally {
      setRunningGuard(false);
    }
  };

  const handleApprovePlan = async (planId: string) => {
    if (!activeTenantId || !sessionToken) return;
    setBusyAction(true);
    try {
      const res = await api.approveAndExecutePlan(activeTenantId, planId, sessionToken);
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Исполнено через MCP ЮKassa: ${res.executed_count} (подтвердил: ${res.approved_by})`
      );
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleVerifyPlan = async (planId: string) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      const res = await api.verifyPlanPayments(activeTenantId, planId);
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Проверено: оплачено ${res.newly_paid_count} на сумму ${res.recovered_amount} ₽`
      );
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleRecoverSbp = async (paymentId: string) => {
    if (!activeTenantId || !sessionToken) return;
    setBusyAction(true);
    try {
      const res = await api.recoverSbp(activeTenantId, paymentId, sessionToken);
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Ссылка СБП создана (${res.execution_status}) — спасение ${res.rescued_gmv_target_rub} ₽`
      );
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleRetagPayment = async (paymentId: string, ddsCategoryId: number) => {
    if (!activeTenantId) return;
    try {
      const res = await api.retagPayment(activeTenantId, paymentId, ddsCategoryId);
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Правило сохранено в ${res.memory_backend.toUpperCase()} (переразмечено похожих: ${res.retagged_similar_count})`
      );
    } catch (err) {
      handleError(err);
    }
  };

  const handlePreviewRefund = async (paymentId: string, amount: string, reason: string) => {
    if (!activeTenantId) return null;
    setBusyAction(true);
    try {
      return await api.refundRequest(activeTenantId, {
        payment_id: paymentId,
        amount_value: amount,
        reason,
        execute_now: false,
        confirm: false,
      });
    } catch (err) {
      handleError(err);
      return null;
    } finally {
      setBusyAction(false);
    }
  };

  const handleExecuteRefund = async (paymentId: string, amount: string, reason: string) => {
    if (!activeTenantId || !sessionToken) return null;
    setBusyAction(true);
    try {
      const res = await api.refundRequest(
        activeTenantId,
        {
          payment_id: paymentId,
          amount_value: amount,
          reason,
          execute_now: true,
          confirm: true,
        },
        sessionToken
      );
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Возврат выполнен через ${String(res.channel ?? "MCP")}`);
      return res;
    } catch (err) {
      handleError(err);
      return null;
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateObligation = async (payload: Record<string, unknown>) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.createObligation(activeTenantId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Обязательство добавлено в календарь");
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleShiftObligation = async (ob: ObligationOut, days: number) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      const next = new Date(ob.due_date);
      next.setDate(next.getDate() + days);
      await api.updateObligation(activeTenantId, ob.id, {
        due_date: next.toISOString().slice(0, 10),
      });
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Дата сдвинута на +${days} дн.`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleMarkPaid = async (ob: ObligationOut) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.updateObligation(activeTenantId, ob.id, { is_paid: true });
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Обязательство «${ob.title}» отмечено оплаченным`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteObligation = async (obId: number) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.deleteObligation(activeTenantId, obId);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Обязательство удалено");
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeliverInvoice = async (
    invoiceId: string,
    payload: { channel: "telegram" | "email"; target: string; message_text: string }
  ) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.deliverInvoice(activeTenantId, invoiceId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Ссылка отправлена (${payload.channel})`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateCounterparty = async (payload: Record<string, unknown>) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.createCounterparty(activeTenantId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Контрагент сохранён");
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSendChat = async (message: string) => {
    if (!activeTenantId) return null;
    try {
      const resp = await api.sendChat(activeTenantId, message);
      await loadTenantData(activeTenantId, horizonDays);
      return resp;
    } catch (err) {
      handleError(err);
      return null;
    }
  };

  const handleUpdatePolicy = async (payload: Record<string, unknown>) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      const updated = await api.updatePolicy(activeTenantId, payload);
      setTenants((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Настройки политики и 54-ФЗ сохранены");
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleAddRule = async (ruleText: string) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      const res = await api.addRule(activeTenantId, ruleText);
      setRules(res.items);
      showToast("ok", `Правило CFO сохранено в ${res.memory_backend.toUpperCase()}`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleProbeGigaChat = async () => {
    if (!activeTenantId) return null;
    setBusyAction(true);
    try {
      return await api.probeGigaChat(activeTenantId, {});
    } catch (err) {
      handleError(err);
      return null;
    } finally {
      setBusyAction(false);
    }
  };

  const handleProbeMcp = async (payload: { mcp_url: string; mcp_token: string }) => {
    try {
      return await api.probeMcp(payload);
    } catch (err) {
      handleError(err);
      return null;
    }
  };

  const handleCreateTenant = async (payload: Record<string, unknown>) => {
    setBusyAction(true);
    try {
      const res = await api.createTenant(payload);
      setTenants((prev) => [...prev, res.tenant]);
      setActiveTenantId(res.tenant.id);
      await loadTenantData(res.tenant.id, horizonDays);
      showToast("ok", `Касса «${res.tenant.name}» подключена за 60 сек без кода!`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <AppShell
      tenants={tenants}
      activeTenant={activeTenant}
      onSelectTenant={(id) => void handleSelectTenant(id)}
      onOpenOnboarding={() => setOnboardingOpen(true)}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      horizonDays={horizonDays}
      onChangeHorizon={(d) => void handleChangeHorizon(d)}
      theme={theme}
      onChangeTheme={setTheme}
      onOpenInspector={() => setInspectorOpen(true)}
      onSync={() => void handleSync()}
      syncing={syncing}
      onExportCsv={() => exportTransactionsCsv(transactions, "yoocfo_transactions.csv")}
      onRunCashGuard={() => void handleRunCashGuard()}
      runningGuard={runningGuard}
      counts={{
        transactions: transactions.length,
        obligations: obligations.filter((o) => !o.is_paid).length,
        invoices: invoices.filter((i) => i.status === "pending").length,
        counterparties: counterparties.length,
      }}
      memoryBackend={memoryBackend}
    >
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-lg text-xs font-semibold border ${
            toast.kind === "ok"
              ? "bg-emerald-950 text-emerald-100 border-emerald-700"
              : "bg-red-950 text-red-100 border-red-700"
          }`}
        >
          {toast.text}
        </div>
      )}

      {activeTab === "overview" && (
        <OverviewScreen
          analytics={analytics}
          forecast={forecast}
          obligations={obligations}
          transactions={transactions}
          activePlan={activePlan}
          onApprovePlan={(id) => void handleApprovePlan(id)}
          onVerifyPlan={(id) => void handleVerifyPlan(id)}
          onGeneratePlan={() => void handleRunCashGuard()}
          busyAction={busyAction}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === "forecast" && (
        <ForecastScreen
          analytics={analytics}
          forecast={forecast}
          rules={rules}
          onRecoverSbp={(pid) => void handleRecoverSbp(pid)}
          busyAction={busyAction}
        />
      )}

      {activeTab === "operations" && (
        <OperationsScreen
          transactions={transactions}
          categories={categories}
          onRetagPayment={handleRetagPayment}
          onPreviewRefund={handlePreviewRefund}
          onExecuteRefund={handleExecuteRefund}
          busyAction={busyAction}
        />
      )}

      {activeTab === "calendar" && (
        <CalendarScreen
          forecast={forecast}
          obligations={obligations}
          onCreateObligation={handleCreateObligation}
          onShiftObligation={handleShiftObligation}
          onMarkPaid={handleMarkPaid}
          onDeleteObligation={handleDeleteObligation}
          busyAction={busyAction}
        />
      )}

      {activeTab === "invoices" && (
        <InvoicesScreen
          invoices={invoices}
          activePlan={activePlan}
          onVerifyPayments={handleVerifyPlan}
          onDeliver={handleDeliverInvoice}
          onNavigate={setActiveTab}
          busyAction={busyAction}
        />
      )}

      {activeTab === "counterparties" && (
        <CounterpartiesScreen
          counterparties={counterparties}
          onCreateCounterparty={handleCreateCounterparty}
          busyAction={busyAction}
        />
      )}

      {activeTab === "chat" && (
        <ChatScreen
          tenant={activeTenant}
          forecast={forecast}
          rules={rules}
          memoryBackend={memoryBackend}
          onSendChat={handleSendChat}
          onApproveDraft={handleApprovePlan}
          busyAction={busyAction}
        />
      )}

      {activeTab === "settings" && (
        <SettingsScreen
          tenant={activeTenant}
          rules={rules}
          onUpdatePolicy={handleUpdatePolicy}
          onAddRule={handleAddRule}
          onProbeGigaChat={handleProbeGigaChat}
          busyAction={busyAction}
        />
      )}

      <McpInspectorDrawer
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        logs={mcpLogs}
      />

      <OnboardingModal
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        onProbeMcp={handleProbeMcp}
        onCreateTenant={handleCreateTenant}
        busyAction={busyAction}
      />
    </AppShell>
  );
}
