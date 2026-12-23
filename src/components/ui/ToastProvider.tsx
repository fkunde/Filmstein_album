"use client";

import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

/** Dialogs live in the browser top layer; ordinary body z-index cannot
 * cross their backdrop. Prefer the actual focused dialog (also handles nested
 * modals), then the last modal. */
function activeDialog(): HTMLDialogElement | null {
  if(typeof document === "undefined") return null;
  try {
    const focused = document.activeElement?.closest<HTMLDialogElement>("dialog:modal");
    if(focused) return focused;
    const last = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog:modal")).at(-1);
    if(last) return last;
  } catch { /* Older DOM implementations do not support :modal. */ }
  return document.activeElement?.closest<HTMLDialogElement>("dialog[open]") ??
    Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1) ?? null;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [dialogTarget,setDialogTarget] = useState<HTMLDialogElement|null>(null);
  const stackRef=useRef<HTMLDivElement>(null);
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
      setDialogTarget(activeDialog());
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

  // Observe only while visible, so closing a modal restores an active toast
  // to the page and a newly opened nested modal gets priority. The stack is
  // portaled into the modal to avoid inert content/its backdrop.
  useEffect(()=>{
    if(!items.length) return;
    const reconcile=()=>setDialogTarget(activeDialog());
    const observer=new MutationObserver(reconcile);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["open"]});
    document.addEventListener("focusin",reconcile);
    return ()=>{observer.disconnect();document.removeEventListener("focusin",reconcile)};
  },[items.length>0]);
  useLayoutEffect(()=>{
    const stack=stackRef.current;
    if(!dialogTarget || !items.length || !stack) return;
    // Manual popover is in the same modal's top layer and above its scrolling
    // contents. Fallback remains a portal inside the dialog.
    if(typeof stack.showPopover === "function") {
      try { if(!stack.matches(":popover-open"))stack.showPopover(); }
      catch { stack.removeAttribute("popover"); }
    } else stack.removeAttribute("popover");
    return ()=>{try { if(stack.matches(":popover-open")) stack.hidePopover(); } catch {}};
  },[dialogTarget,items.length>0]);
  const stack=(
      <div
        ref={stackRef}
        popover={dialogTarget && items.length ? "manual" : undefined}
        aria-live="polite"
        aria-atomic="false"
        className="sf-toast-stack pointer-events-none fixed inset-x-0 top-[max(1rem,env(safe-area-inset-top))] z-[1400] flex flex-col items-center gap-2 px-3 sm:px-5"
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
  );
  return (
    <ToastContext.Provider value={{ toast, dismiss, dismissAll }}>
      {children}
      {dialogTarget?.isConnected && items.length ? createPortal(stack,dialogTarget) : stack}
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
