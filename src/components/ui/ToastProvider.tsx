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
      }, 140);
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
        className="pointer-events-none fixed inset-x-0 top-[max(1rem,env(safe-area-inset-top))] z-[1400] flex flex-col items-center gap-2 px-3 sm:px-5"
      >
        {items.map((item) => {
          const isError = item.variant === "error";
          const isSuccess = item.variant === "success";
          const isInfo = item.variant === "info";
          return (
            <div
              key={item.id}
              role={isError ? "alert" : "status"}
              className={`sf-toast pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm shadow-float ring-1 backdrop-blur-md ${
                item.closing ? "sf-toast-out" : "sf-toast-in"
              } ${
                isError
                  ? "bg-red-950/95 text-red-50 ring-red-400/25"
                  : "bg-neutral-900/95 text-white ring-white/15"
              }`}
            >
              {isSuccess ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-status-online" aria-hidden="true" />
              ) : isError ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              ) : isInfo ? (
                <Info className="h-4 w-4 shrink-0 text-tech-blue-glow" aria-hidden="true" />
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-snug">{item.title}</p>
                {item.description ? (
                  <p className="mt-0.5 text-xs leading-snug text-white/70">{item.description}</p>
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
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm bg-white/15 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-white/70 active:scale-[0.97]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  {item.action.label}
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => dismiss(item.id)}
                className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-white/55 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white/60"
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
