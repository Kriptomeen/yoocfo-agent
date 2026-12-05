"use client";

import React from "react";
import { Terminal, X } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import type { McpAuditLogOut } from "@/lib/types";

interface McpInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  logs: McpAuditLogOut[];
}

export function McpInspectorDrawer({ open, onClose, logs }: McpInspectorDrawerProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
      <div className="w-full max-w-xl bg-[#0B1221] text-slate-100 h-full flex flex-col border-l border-white/10 shadow-2xl">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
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
            className="w-8 h-8 rounded-lg hover:bg-white/10 inline-flex items-center justify-center text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
          {logs.length === 0 ? (
            <div className="text-slate-500 text-center py-12">
              Нажмите «Обновить» или «Проверить риск автономно», чтобы увидеть живые JSON-RPC вызовы.
            </div>
          ) : (
            logs.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl bg-slate-900/90 border border-white/10 p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        entry.is_error
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-emerald-500/20 text-emerald-300"
                      }`}
                    >
                      {entry.target}
                    </span>
                    <span className="font-semibold text-blue-300 truncate">{entry.method_name}</span>
                  </div>
                  <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                    {entry.duration_ms} ms · {formatDateTime(entry.created_at)}
                  </span>
                </div>
                <pre className="text-[11px] text-slate-300 bg-black/30 rounded-lg p-2 overflow-x-auto">
                  {JSON.stringify(
                    {
                      request: entry.request_sanitized_json,
                      response: entry.response_summary_json,
                    },
                    null,
                    2
                  )}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
