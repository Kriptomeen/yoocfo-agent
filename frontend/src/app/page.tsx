"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { exportTransactionsCsv, isInvoiceArchived } from "@/lib/format";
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
  const [transactionsTotal, setTransactionsTotal] = useState<number>(0);
  const [categories, setCategories] = useState<DdsCategoryOut[]>([]);
  const [plans, setPlans] = useState<ActionPlanOut[]>([]);
  const [invoices, setInvoices] = useState<InvoiceOut[]>([]);
  const [clockMs, setClockMs] = useState<number>(() => Date.now());
  const [counterparties, setCounterparties] = useState<CounterpartyOut[]>([]);
  const [rules, setRules] = useState<MemoryRuleHit[]>([]);
  const [mcpLogs, setMcpLogs] = useState<McpAuditLogOut[]>([]);

  const [syncing, setSyncing] = useState(false);
  const [runningGuard, setRunningGuard] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const bootedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeInvoicesCount = invoices.filter((i) => !isInvoiceArchived(i, clockMs)).length;
  const archivedInvoicesCount = invoices.length - activeInvoicesCount;

  return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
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
      const seq = ++loadSeqRef.current;
      try {
        const [sess, an, obs, txs, cats, pls, invs, cps, rls, logs] = await Promise.all([
          api.createSession("Финдиректор (CFO)", tid),
          api.getAnalyticsSummary(tid),
          api.listObligations(tid),
          api.listTransactions(tid),
          api.listCategories(tid),
          api.listActionPlans(tid),
          api.listInvoices(tid),
          api.listCounterparties(tid),
          api.listRules(tid),
          api.listMcpLogs(tid),
        ]);
        const activePlanForForecast = pls.items.find((p) =>
          p.items.some((it) => it.selected && (it.execution_status === "queued" || it.execution_status === "created"))
        );
        const fc = await api.getForecast(tid, horizon, activePlanForForecast?.id ?? null);
        if (seq !== loadSeqRef.current) return;
        setSessionToken(sess.session_token);
        setAnalytics(an);
        setForecast(fc);
        setObligations(obs.items);
        setTransactions(txs.items);
        setTransactionsTotal(typeof txs.total === "number" ? txs.total : txs.items.length);
        setCategories(cats.items);
        setPlans(pls.items);
        setInvoices(invs.items);
        setClockMs(Date.now());
        setCounterparties(cps.items);
        setRules(rls.items);
        setMemoryBackend(rls.memory_backend);
        setMcpLogs(logs.items);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        handleError(err);
      }
    },
    [handleError]
  );

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void (async () => {
      try {
        const [h, tList] = await Promise.all([api.health(), api.listTenants()]);
        setMemoryBackend(h.memory_backend);
        setTenants(tList.items);
        if (tList.items.length > 0) {
          const firstId = tList.items[0].id;
          setActiveTenantId(firstId);
          await loadTenantData(firstId, 14);
        }
      } catch (err) {
        handleError(err);
      }
    })();
  }, [handleError, loadTenantData]);

  const activeTenant = tenants.find((t) => t.id === activeTenantId) ?? null;
  const activePlan = plans[0] ?? null;

  const handleSelectTenant = async (tid: string) => {
    setActiveTenantId(tid);
    await loadTenantData(tid, horizonDays);
  };

  const handleChangeHorizon = async (days: number) => {
    setHorizonDays(days);
    if (activeTenantId) {
      const seq = ++loadSeqRef.current;
      try {
        const planForFc = plans.find((p) =>
          p.items.some((it) => it.selected && (it.execution_status === "queued" || it.execution_status === "created"))
        );
        const fc = await api.getForecast(activeTenantId, days, planForFc?.id ?? null);
        if (seq !== loadSeqRef.current) return;
        setForecast(fc);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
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

  const handleEditActionItem = async (
    planId: string,
    itemId: number,
    payload: { selected?: boolean; discount_pct?: number; expires_hours?: number }
  ): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      await api.editActionItem(activeTenantId, planId, itemId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Параметры действия обновлены и проверены PolicyGuard");
      return true;
    } catch (err) {
      handleError(err);
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const handleApprovePlan = async (planId: string): Promise<boolean> => {
    if (!activeTenantId || !sessionToken) return false;
    setBusyAction(true);
    try {
      const res = await api.approveAndExecutePlan(activeTenantId, planId, sessionToken);
      await loadTenantData(activeTenantId, horizonDays);
      if (res.executed_count === 0 && res.failed_count > 0) {
        const firstErr = res.items.find((i) => i.error_message)?.error_message;
        showToast(
          "err",
          `Не удалось выставить ссылки (${res.failed_count} ошибок)${firstErr ? `: ${firstErr}` : ""}`
        );
        return false;
      }
      if (res.failed_count > 0) {
        showToast(
          "err",
          `Частично исполнено: ${res.executed_count} создано, ${res.failed_count} с ошибкой`
        );
        return true;
      }
      showToast(
        "ok",
        `Исполнено через MCP ЮKassa: ${res.executed_count} (подтвердил: ${res.approved_by})`
      );
      return true;
    } catch (err) {
      handleError(err);
      return false;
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

  const handleVerifyAllPendingPlans = async () => {
    if (!activeTenantId) return;
    const targetPlans = plans.filter((p) =>
      p.items.some((i) => i.execution_status === "created")
    );
    const ids = targetPlans.length > 0 ? targetPlans.map((p) => p.id) : activePlan ? [activePlan.id] : [];
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      let totalPaid = 0;
      let totalRecovered = 0;
      for (const pid of ids) {
        const res = await api.verifyPlanPayments(activeTenantId, pid);
        totalPaid += res.newly_paid_count;
        totalRecovered += Number(res.recovered_amount || 0);
      }
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Проверено планов (${ids.length}): оплачено ${totalPaid} на сумму ${totalRecovered.toFixed(2)} ₽`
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
      if (res.execution_status !== "created") {
        showToast(
          "err",
          `Не удалось создать ссылку СБП (${res.execution_status})${res.error_message ? `: ${res.error_message}` : ""}`
        );
        return;
      }
      showToast(
        "ok",
        `Ссылка СБП создана — спасение ${res.rescued_gmv_target_rub} ₽`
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
      const res = await api.retagPayment(activeTenantId, paymentId, { ddsCategoryId });
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        `Статья ДДС сохранена в ${res.memory_backend.toUpperCase()} (переразмечено похожих: ${res.retagged_similar_count})`
      );
    } catch (err) {
      handleError(err);
    }
  };

  const handleAssignCounterparty = async (paymentId: string, counterpartySlug: string) => {
    if (!activeTenantId) return;
    try {
      const res = await api.retagPayment(activeTenantId, paymentId, {
        counterpartySlug,
      });
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        counterpartySlug
          ? `Контрагент привязан к операции и сохранён в ${res.memory_backend.toUpperCase()}`
          : "Привязка контрагента снята"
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

  const handleCreateObligation = async (payload: Record<string, unknown>): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      await api.createObligation(activeTenantId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Обязательство добавлено в календарь");
      return true;
    } catch (err) {
      handleError(err);
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const handleShiftObligation = async (ob: ObligationOut, days: number) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      const [y, m, d] = ob.due_date.split("-").map(Number);
      const next = new Date(Date.UTC(y, m - 1, d + days));
      await api.updateObligation(activeTenantId, ob.id, {
        due_date: next.toISOString().slice(0, 10),
      });
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", `Дата сдвинута на ${days > 0 ? `+${days}` : days} дн.`);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyAction(false);
    }
  };

  const handleTogglePaid = async (ob: ObligationOut, isPaid: boolean) => {
    if (!activeTenantId) return;
    setBusyAction(true);
    try {
      await api.updateObligation(activeTenantId, ob.id, { is_paid: isPaid });
      await loadTenantData(activeTenantId, horizonDays);
      showToast(
        "ok",
        isPaid
          ? `Обязательство «${ob.title}» отмечено оплаченным`
          : `Обязательство «${ob.title}» возвращено в план`
      );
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
  ): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      const res = await api.deliverInvoice(activeTenantId, invoiceId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      const suffix =
        res.delivery_mode === "telegram_bot_api" ? "Telegram Bot API" : "журнал доставки (демо)";
      showToast("ok", `Ссылка отправлена (${payload.channel} · ${suffix})`);
      return true;
    } catch (err) {
      handleError(err);
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateCounterparty = async (payload: Record<string, unknown>): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      await api.createCounterparty(activeTenantId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Контрагент сохранён");
      return true;
    } catch (err) {
      handleError(err);
      return false;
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

  const handleGetChatInvoiceAssist = async (counterpartySlug: string) => {
    if (!activeTenantId) return null;
    try {
      return await api.getChatInvoiceAssist(activeTenantId, counterpartySlug);
    } catch (err) {
      handleError(err);
      return null;
    }
  };

  const handleCreateChatInvoiceDraft = async (payload: {
    counterparty_slug: string;
    description: string;
    amount: string;
    discount_pct?: string | null;
  }) => {
    if (!activeTenantId) return null;
    try {
      const resp = await api.createChatInvoiceDraft(activeTenantId, payload);
      await loadTenantData(activeTenantId, horizonDays);
      return resp;
    } catch (err) {
      handleError(err);
      return null;
    }
  };

  const handleApproveChatDraft = async (planId: string) => {
    if (!activeTenantId || !sessionToken) return null;
    setBusyAction(true);
    try {
      const res = await api.approveAndExecutePlan(activeTenantId, planId, sessionToken);
      await loadTenantData(activeTenantId, horizonDays);
      if (res.executed_count === 0 && res.failed_count > 0) {
        const firstErr = res.items.find((i) => i.error_message)?.error_message;
        showToast(
          "err",
          `Не удалось выставить счёт${firstErr ? `: ${firstErr}` : ""}`
        );
        return res;
      }
      showToast(
        "ok",
        `Счёт создан через MCP ЮKassa и добавлен в «Счета и ссылки»`
      );
      return res;
    } catch (err) {
      handleError(err);
      return null;
    } finally {
      setBusyAction(false);
    }
  };

  const handleRejectPlan = async (planId: string): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      await api.rejectActionPlan(activeTenantId, planId);
      await loadTenantData(activeTenantId, horizonDays);
      showToast("ok", "Черновик счёта отклонён");
      return true;
    } catch (err) {
      handleError(err);
      return false;
    } finally {
      setBusyAction(false);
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

  const handleAddRule = async (ruleText: string): Promise<boolean> => {
    if (!activeTenantId) return false;
    setBusyAction(true);
    try {
      const res = await api.addRule(activeTenantId, ruleText);
      setRules(res.items);
      showToast("ok", `Правило CFO сохранено в ${res.memory_backend.toUpperCase()}`);
      return true;
    } catch (err) {
      handleError(err);
      return false;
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

  const handleCreateTenant = async (payload: Record<string, unknown>): Promise<boolean> => {
    setBusyAction(true);
    try {
      const res = await api.createTenant(payload);
      setTenants((prev) => [...prev, res.tenant]);
      setActiveTenantId(res.tenant.id);
      await loadTenantData(res.tenant.id, horizonDays);
      showToast("ok", `Касса «${res.tenant.name}» подключена за 60 сек без кода!`);
      return true;
    } catch (err) {
      handleError(err);
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  useEffect(() => {
    const timer = window.setInterval(() => setClockMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeInvoicesCount = invoices.filter((i) => !isInvoiceArchived(i, clockMs)).length;
  const archivedInvoicesCount = invoices.length - activeInvoicesCount;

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
        transactions: transactionsTotal || transactions.length,
        obligations: obligations.filter((o) => !o.is_paid).length,
        invoices: activeInvoicesCount,
        invoicesArchived: archivedInvoicesCount,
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
          key={activeTenantId}
          analytics={analytics}
          forecast={forecast}
          obligations={obligations}
          transactions={transactions}
          counterparties={counterparties}
          activePlan={activePlan}
          maxDiscountPct={Number(activeTenant?.max_discount_pct ?? 5)}
          onEditActionItem={(planId, itemId, payload) =>
            void handleEditActionItem(planId, itemId, payload)
          }
          onApprovePlan={(id) => void handleApprovePlan(id)}
          onVerifyPlan={(id) => void handleVerifyPlan(id)}
          onGeneratePlan={() => void handleRunCashGuard()}
          busyAction={busyAction || runningGuard}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === "forecast" && (
        <ForecastScreen
          key={activeTenantId}
          analytics={analytics}
          forecast={forecast}
          rules={rules}
          onRecoverSbp={(pid) => void handleRecoverSbp(pid)}
          busyAction={busyAction}
        />
      )}

      {activeTab === "operations" && (
        <OperationsScreen
          key={activeTenantId}
          transactions={transactions}
          categories={categories}
          counterparties={counterparties}
          onRetagPayment={handleRetagPayment}
          onAssignCounterparty={handleAssignCounterparty}
          onPreviewRefund={handlePreviewRefund}
          onExecuteRefund={handleExecuteRefund}
          busyAction={busyAction}
        />
      )}

      {activeTab === "calendar" && (
        <CalendarScreen
          key={activeTenantId}
          analytics={analytics}
          forecast={forecast}
          obligations={obligations}
          onCreateObligation={handleCreateObligation}
          onShiftObligation={handleShiftObligation}
          onTogglePaid={handleTogglePaid}
          onDeleteObligation={handleDeleteObligation}
          busyAction={busyAction}
        />
      )}

      {activeTab === "invoices" && (
        <InvoicesScreen
          key={activeTenantId}
          invoices={invoices}
          counterparties={counterparties}
          activePlan={activePlan}
          sendReceipts={activeTenant?.send_receipts ?? true}
          nowMs={clockMs}
          onVerifyPayments={handleVerifyAllPendingPlans}
          onDeliver={handleDeliverInvoice}
          onNavigate={setActiveTab}
          busyAction={busyAction}
        />
      )}

      {activeTab === "counterparties" && (
        <CounterpartiesScreen
          key={activeTenantId}
          counterparties={counterparties}
          transactions={transactions}
          invoices={invoices}
          onCreateCounterparty={handleCreateCounterparty}
          busyAction={busyAction}
        />
      )}

      {activeTab === "chat" && (
        <ChatScreen
          key={activeTenantId}
          tenant={activeTenant}
          forecast={forecast}
          rules={rules}
          counterparties={counterparties}
          memoryBackend={memoryBackend}
          onSendChat={handleSendChat}
          onGetInvoiceAssist={handleGetChatInvoiceAssist}
          onCreateInvoiceDraft={handleCreateChatInvoiceDraft}
          onApproveDraft={handleApproveChatDraft}
          onRejectDraft={handleRejectPlan}
          onOpenInvoices={() => setActiveTab("invoices")}
          busyAction={busyAction}
        />
      )}

      {activeTab === "settings" && (
        <SettingsScreen
          key={activeTenantId}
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
