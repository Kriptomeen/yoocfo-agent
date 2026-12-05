"use client";

import React, { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Terminal, X } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import type { McpAuditLogOut } from "@/lib/types";

interface McpInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  logs: McpAuditLogOut[];
}

function HighlightedJson({ value }: { value: unknown }) {
  const formatted = JSON.stringify(value, null, 2);
  const tokens = formatted.split(
    /("[^"]+"\s*:|"[^"]*"|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?)/g
  );
  return (
    <pre className="text-[11px] leading-relaxed bg-black/40 rounded-lg p-2.5 overflow-x-auto border border-white/5">
      {tokens.map((tok, i) => {
        if (!tok) return null;
        if (tok.startsWith('"') && tok.endsWith(":")) {
          return (
            <span key={i} className="text-sky-300">
              {tok}
            </span>
          );
        }
        if (tok.startsWith('"')) {
          return (
            <span key={i} className="text-emerald-300">
              {tok}
            </span>
          );
        }
        if (tok === "true" || tok === "false" || tok === "null") {
          return (
            <span key={i} className="text-purple-300">
              {tok}
            </span>
          );
        }
        if (/^-?\d/.test(tok)) {
          return (
            <span key={i} className="text-amber-300">
              {tok}
            </span>
          );
        }
        return (
          <span key={i} className="text-slate-400">
            {tok}
          </span>
        );
      })}
    </pre>
  );
}

export function McpInspectorDrawer({ open, onClose, logs }: McpInspectorDrawerProps) {
  const [targetFilter, setTargetFilter] = useState<string>("all");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});

  const targets = useMemo(() => {
    const uniq = Array.from(new Set(logs.map((l) => l.target)));
    return ["all", ...uniq];
  }, [logs]);

  const effectiveFilter = targets.includes(targetFilter) ? targetFilter : "all";

  const filtered = useMemo(
    () => (effectiveFilter === "all" ? logs : logs.filter((l) => l.target === effectiveFilter)),
    [logs, effectiveFilter]
  );

  if (!open) return null;

  const handleCopy = (entry: McpAuditLogOut) => {
    const payload = JSON.stringify(
      {
        target: entry.target,
        method: entry.method_name,
        duration_ms: entry.duration_ms,
        request: entry.request_sanitized_json,
        response: entry.response_summary_json,
      },
      null,
      2
    );
    void navigator.clipboard.writeText(payload);
    setCopiedId(entry.id);
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-[#0B1221] text-slate-100 h-full flex flex-col border-l border-white/10 shadow-2xl">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Terminal className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              <div className="font-display font-bold text-sm text-white">
                Live MCP & Memory Inspector
              </div>
              <div className="text-[11px] text-slate-400">
                Санитайзинг секретов включён · Authorization скрыт
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-white/10 inline-flex items-center justify-center text-slate-400 hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Source filter pills */}
        {targets.length > 2 && (
          <div className="px-4 py-2.5 border-b border-white/10 flex flex-wrap gap-1.5 bg-slate-950/40">
            {targets.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTargetFilter(t)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-mono transition ${
                  effectiveFilter === t
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "bg-white/5 text-slate-400 hover:text-white border border-transparent"
                }`}
              >
                {t === "all" ? `Все (${logs.length})` : t}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
          {filtered.length === 0 ? (
            <div className="text-slate-500 text-center py-12">
              Нажмите «Обновить» или «Проверить риск автономно», чтобы увидеть живые JSON-RPC
              вызовы.
            </div>
          ) : (
            filtered.map((entry) => {
              const isCollapsed = Boolean(collapsed[entry.id]);
              return (
                <div
                  key={entry.id}
                  className="rounded-xl bg-slate-900/90 border border-white/10 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsed((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                        }
                        className="text-slate-400 hover:text-white"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                          entry.is_error
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-emerald-500/20 text-emerald-300"
                        }`}
                      >
                        {entry.target}
                      </span>
                      <span className="font-semibold text-blue-300 truncate">
                        {entry.method_name}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {entry.duration_ms} ms · {formatDateTime(entry.created_at)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(entry)}
                        title="Копировать JSON"
                        className="w-6 h-6 rounded hover:bg-white/10 inline-flex items-center justify-center text-slate-400 hover:text-white"
                      >
                        {copiedId === entry.id ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>
                  {!isCollapsed && (
                    <HighlightedJson
                      value={{
                        request: entry.request_sanitized_json,
                        response: entry.response_summary_json,
                      }}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
