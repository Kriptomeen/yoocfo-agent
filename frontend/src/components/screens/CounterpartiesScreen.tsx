"use client";

import React, { useState } from "react";
import { Plus, Users } from "lucide-react";
import type { CounterpartyOut } from "@/lib/types";

interface CounterpartiesScreenProps {
  counterparties: CounterpartyOut[];
  onCreateCounterparty: (payload: Record<string, unknown>) => Promise<void>;
  busyAction: boolean;
}

export function CounterpartiesScreen({
  counterparties,
  onCreateCounterparty,
  busyAction,
}: CounterpartiesScreenProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<"buyer" | "supplier" | "both">("buyer");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [inn, setInn] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await onCreateCounterparty({
      name: name.trim(),
      role,
      email: email.trim() || null,
      phone: phone.trim() || null,
      inn: inn.trim() || null,
    });
    setName("");
    setEmail("");
    setPhone("");
    setInn("");
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_368px] gap-5 items-stretch">
      <div className="card-surface p-5 min-w-0">
        <div className="flex items-center gap-2 mb-4">
          <Users className="w-4 h-4 text-blue-600" />
          <h3 className="font-display font-bold text-sm text-slate-900">
            Справочник клиентов и контактов для чеков 54-ФЗ
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 font-medium">
                <th className="py-2.5 pr-3">Контрагент</th>
                <th className="py-2.5 px-3">Роль</th>
                <th className="py-2.5 px-3">Контакт 54-ФЗ</th>
                <th className="py-2.5 pl-3 text-right">Баз. скидка</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {counterparties.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-slate-400">
                    Добавьте клиента справа, чтобы чеки 54-ФЗ уходили на его персональный email/телефон.
                  </td>
                </tr>
              ) : (
                counterparties.map((cp) => (
                  <tr key={cp.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-slate-900">{cp.name}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        slug: {cp.slug} {cp.inn ? `· ИНН ${cp.inn}` : ""}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-medium">
                        {cp.role}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      {cp.email || cp.phone || "fallback кассы"}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono font-semibold text-slate-900">
                      {cp.default_discount_pct}%
                    </td>
                  </tr>
                ))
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
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
            required
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Роль</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as "buyer" | "supplier" | "both")}
            className="w-full h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
          >
            <option value="buyer">Клиент (покупатель)</option>
            <option value="supplier">Поставщик</option>
            <option value="both">Оба</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Email для чека 54-ФЗ</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="client@example.com"
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">Телефон (E.164)</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="79001234567"
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-700">ИНН (опционально)</label>
          <input
            type="text"
            value={inn}
            onChange={(e) => setInn(e.target.value)}
            placeholder="7701234567"
            className="w-full h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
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
