"use client";

import React, { useMemo, useState } from "react";
import { Plus, Users } from "lucide-react";
import { formatCounterpartyRole, formatPct, formatRub, toNumber } from "@/lib/format";
import type { CounterpartyOut, InvoiceOut, TransactionRow } from "@/lib/types";

interface CounterpartiesScreenProps {
  counterparties: CounterpartyOut[];
  transactions: TransactionRow[];
  invoices: InvoiceOut[];
  onCreateCounterparty: (payload: Record<string, unknown>) => Promise<boolean>;
  busyAction: boolean;
}

export function CounterpartiesScreen({
  counterparties,
  transactions,
  invoices,
  onCreateCounterparty,
  busyAction,
}: CounterpartiesScreenProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<"buyer" | "supplier" | "both">("buyer");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [inn, setInn] = useState("");

  const statsBySlug = useMemo(() => {
    const map = new Map<string, { count: number; total: number; paidTotal: number }>();
    const touch = (slug: string | null | undefined, amt: number, isPaid: boolean) => {
      if (!slug) return;
      const prev = map.get(slug) ?? { count: 0, total: 0, paidTotal: 0 };
      prev.count += 1;
      prev.total += amt;
      if (isPaid) prev.paidTotal += amt;
      map.set(slug, prev);
    };
    for (const tx of transactions) {
      touch(tx.counterparty_slug, toNumber(tx.amount_value), tx.status === "succeeded");
    }
    const txIds = new Set(transactions.map((t) => t.id));
    for (const inv of invoices) {
      if (inv.linked_payment_id && txIds.has(inv.linked_payment_id)) continue;
      touch(inv.counterparty_slug, toNumber(inv.amount_value), inv.status === "succeeded");
    }
    return map;
  }, [transactions, invoices]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await onCreateCounterparty({
      name: name.trim(),
      role,
      email: email.trim() || null,
      phone: phone.trim() || null,
      inn: inn.trim() || null,
    });
    if (ok) {
      setName("");
      setEmail("");
      setPhone("");
      setInn("");
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_352px] gap-5 items-stretch">
      <div className="card-surface p-5 min-w-0">
        <div className="flex items-center gap-2 mb-4">
          <Users className="w-4 h-4" style={{ color: "var(--accent)" }} />
          <h3 className="font-display font-bold text-sm text-slate-900">
            Список контрагентов ({counterparties.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pr-3">Контрагент</th>
                <th className="py-2.5 px-3">Роль</th>
                <th className="py-2.5 px-3">Контакт для чека 54-ФЗ</th>
                <th className="py-2.5 px-3">Операции и оборот</th>
                <th className="py-2.5 pl-3 text-right">Баз. скидка</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {counterparties.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400">
                    Добавьте клиента справа, чтобы чеки 54-ФЗ уходили на его персональный email или
                    телефон.
                  </td>
                </tr>
              ) : (
                counterparties.map((cp) => {
                  const st = statsBySlug.get(cp.slug);
                  return (
                    <tr key={cp.id} className="hover:bg-slate-50/70">
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-slate-900">{cp.name}</div>
                        <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                          <span className="font-mono text-[10px] text-slate-400">{cp.slug}</span>
                          {cp.inn ? ` · ИНН ${cp.inn}` : ""}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-medium whitespace-nowrap">
                          {formatCounterpartyRole(cp.role)}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-slate-700 tabular-nums">
                        {cp.email || cp.phone || (
                          <span className="text-slate-400">Резервный email кассы</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap tabular-nums">
                        {st && st.count > 0 ? (
                          <div>
                            <div className="font-semibold text-slate-900">
                              {formatRub(st.paidTotal > 0 ? st.paidTotal : st.total)}
                            </div>
                            <div className="text-[11px] text-emerald-700">
                              Привязано операций: {st.count}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Привяжите в «Операциях»
                          </span>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatPct(cp.default_discount_pct)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="card-surface p-5 flex flex-col gap-3">
        <h3 className="font-display font-bold text-sm text-slate-900">Добавить контрагента</h3>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Имя / Компания</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Напр. Анна Соколова (VIP)"
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
            required
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Роль</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as "buyer" | "supplier" | "both")}
            className="w-full h-10 rounded-lg border border-slate-300 pl-3 text-xs ui-select"
          >
            <option value="buyer">Покупатель</option>
            <option value="supplier">Поставщик</option>
            <option value="both">Клиент / Поставщик</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Email для чека 54-ФЗ</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="client@example.com"
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs ui-input"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Телефон</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+7 900 123-45-67"
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">ИНН (опционально)</label>
          <input
            type="text"
            value={inn}
            onChange={(e) => setInn(e.target.value)}
            placeholder="7701234567"
            className="w-full h-10 rounded-lg border border-slate-300 px-3 text-xs tabular-nums ui-input"
          />
        </div>
        <button
          type="submit"
          disabled={busyAction}
          className="mt-auto w-full h-10 rounded-lg btn-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          Сохранить контрагента
        </button>
      </form>
    </div>
  );
}
