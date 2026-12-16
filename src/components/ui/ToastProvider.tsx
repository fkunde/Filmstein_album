"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { CheckCircle2, AlertCircle, Info, X, RotateCcw } from "lucide-react";

export type ToastVariant = "default" | "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastInput {
  id?: string;
  title: string;
  description?: string;
  variant?: ToastVariant;
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastItem extends Required<Pick<ToastInput, "id" | "title" | "variant" | "durationMs">> {
  description?: string;
  action?: ToastAction;
  closing?: boolean;
}

interface ToastContextValue {
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  dismissAll: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const MAX_VISIBLE_TOASTS = 3;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const counter = useRef(0);

  const clearTimer = useCallback((id: string) => {
    const existing = timers.current.get(id);
    if (existing) {
      clearTimeout(existing);
      timers.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      setItems((prev) => prev.map((t) => (t.id === id ? { ...t, closing: true } : t)));
      setTimeout(() => {
        setItems((prev) => prev.filter((t) => t.id !== id));
      }, 150);
    },
    [clearTimer]
  );

  const dismissAll = useCallback(() => {
    timers.current.forEach((timer) => clearTimeout(timer));
    timers.current.clear();
    setItems([]);
  }, []);

  const toast = useCallback(
    (input: ToastInput) => {
      const id = input.id || `sf-toast-${Date.now()}-${++counter.current}`;
      const durationMs =
        input.durationMs ?? (input.action ? 6000 : input.variant === "error" ? 5500 : 3400);
      const next: ToastItem = {
        id,
        title: input.title,
        description: input.description,
        variant: input.variant ?? "default",
        durationMs,
        action: input.action,
        closing: false,
      };

      clearTimer(id);
      setItems((prev) => {
        const filtered = prev.filter((t) => t.id !== id);
        return [...filtered.slice(-(MAX_VISIBLE_TOASTS - 1)), next];
      });

      if (durationMs > 0) {
        const timer = setTimeout(() => dismiss(id), durationMs);
        timers.current.set(id, timer);
      }
      return id;
    },
    [clearTimer, dismiss]
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((t) => clearTimeout(t));
      map.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ toast, dismiss, dismissAll }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[1400] flex flex-col items-center gap-2 px-3 sm:items-end sm:px-5"
      >
        {items.map((item) => {
          const isError = item.variant === "error";
          const isSuccess = item.variant === "success";
          const isInfo = item.variant === "info";
          return (
            <div
              key={item.id}
              role={isError ? "alert" : "status"}
              className={`sf-toast pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm shadow-lg backdrop-blur-md ${
                item.closing ? "sf-toast-out" : "sf-toast-in"
              } ${
                isError
                  ? "border-red-500/30 bg-red-950/95 text-red-50"
                  : isSuccess
                  ? "border-emerald-500/25 bg-zinc-900/95 text-zinc-50"
                  : "border-white/10 bg-zinc-900/92 text-zinc-50"
              }`}
            >
              {isSuccess ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              ) : isError ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              ) : isInfo ? (
                <Info className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-snug">{item.title}</p>
                {item.description ? (
                  <p className="mt-0.5 text-xs text-zinc-300 leading-snug">{item.description}</p>
                ) : null}
              </div>
              {item.action ? (
                <button
                  type="button"
                  onClick={() => {
                    const fn = item.action?.onClick;
                    dismiss(item.id);
                    if (fn) void fn();
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  {item.action.label}
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => dismiss(item.id)}
                className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

const NOOP_TOAST: ToastContextValue = {
  toast: () => "",
  dismiss: () => undefined,
  dismissAll: () => undefined,
};

export function useToast(): ToastContextValue {
  return useContext(ToastContext) ?? NOOP_TOAST;
}
