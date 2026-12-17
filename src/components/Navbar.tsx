"use client";

import { useTranslator, LanguagePicker } from "@/i18n/client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, FolderKanban, LogOut, Settings, Users } from "lucide-react";
import type { ReactNode } from "react";

import SnapflareLogo from "@/components/SnapflareLogo";
import { useToast } from "@/components/ui/ToastProvider";

type CurrentAdminUser = {
  id: string;
  shortId: string;
  username: string;
  role: "super_admin" | "admin";
};

const Navbar = ({
  breadcrumb,
  center,
  actions,
  compactHeight = false,
}: {
  breadcrumb?: ReactNode;
  center?: ReactNode;
  actions?: ReactNode;
  compactHeight?: boolean;
}) => {
  const tr = useTranslator();
  const { toast } = useToast();
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<CurrentAdminUser | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    let cancelled = false;

    const loadCurrentUser = async () => {
      try {
        const res = await fetch("/api/admin/me");
        const body = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          data?: CurrentAdminUser;
        };
        if (!cancelled && res.ok && body.success && body.data) {
          setCurrentUser(body.data);
        }
      } catch {
        // ignore
      }
    };

    void loadCurrentUser();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const initials = useMemo(() => {
    const source = currentUser?.username?.trim() || "AD";
    return source.slice(0, 2).toUpperCase();
  }, [currentUser?.username]);

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  };

  const handleCopyUuid = async () => {
    if (!currentUser?.shortId) return;

    try {
      await navigator.clipboard.writeText(currentUser.shortId);
      setCopyState("copied");
      toast({ variant: "success", title: tr("Copied to clipboard") });
      window.setTimeout(() => setCopyState("idle"), 1600);
    } catch {
      setCopyState("failed");
      toast({ variant: "error", title: tr("Could not copy to clipboard") });
      window.setTimeout(() => setCopyState("idle"), 1600);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-gallery-line bg-gallery-paper/90 backdrop-blur-xl">
      <div
        className={`studio-container flex flex-wrap items-center gap-x-3 gap-y-2 py-2 md:flex-nowrap md:py-0 ${
          compactHeight ? "md:h-14" : "md:h-16"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
          <Link
            href={breadcrumb ? "/dashboard" : "/"}
            aria-label={tr("Snapflare home")}
            className={`shrink-0 items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue ${
              breadcrumb ? "hidden md:flex" : "flex"
            }`}
          >
            <SnapflareLogo compact markClassName="w-[8rem]" />
          </Link>
          {breadcrumb ? <div className="min-w-0 flex-1">{breadcrumb}</div> : null}
          {center ? (
            <div className="hidden min-w-0 flex-1 sm:block sm:max-w-sm lg:ml-2">{center}</div>
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}

          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label={tr("Open account menu")}
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-gallery-night text-[12px] font-semibold tracking-wide text-gallery-surface ring-2 ring-gallery-surface transition-[box-shadow,transform] duration-150 ease-studio-out hover:shadow-float active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tech-blue"
            >
              {initials}
            </button>

            {menuOpen ? (
              <div
                role="menu"
                className="sf-dialog-in absolute right-0 top-full z-50 mt-2 w-[min(17.5rem,calc(100vw-1.5rem))] origin-top-right rounded-md border border-gallery-line bg-gallery-surface p-1.5 text-gallery-ink shadow-float"
              >
                <div className="flex items-center justify-between gap-2 border-b border-gallery-line px-2.5 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-gallery-ink">
                      {currentUser?.username || tr("Admin")}
                    </p>
                    <p className="text-xs text-gallery-stone">
                      {currentUser?.role === "super_admin" ? tr("Super admin") : tr("Admin")}
                    </p>
                  </div>
                  {currentUser?.role === "super_admin" ? (
                    <span className="shrink-0 rounded-sm bg-tech-blue-soft px-2 py-0.5 text-[11px] font-medium text-tech-blue">
                      {tr("Super admin")}
                    </span>
                  ) : null}
                </div>

                <div className="border-b border-gallery-line px-2 py-2">
                  <LanguagePicker />
                </div>

                <div className="py-1">
                  <Link
                    href="/dashboard"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    <FolderKanban className="h-4 w-4 shrink-0 text-gallery-stone" aria-hidden="true" />
                    <span>{tr("Projects")}</span>
                  </Link>

                  {currentUser?.role === "super_admin" ? (
                    <Link
                      href="/admin/users"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                    >
                      <Users className="h-4 w-4 shrink-0 text-gallery-stone" aria-hidden="true" />
                      <span>{tr("User management")}</span>
                    </Link>
                  ) : null}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleCopyUuid()}
                    disabled={!currentUser?.shortId}
                    className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue disabled:opacity-50"
                  >
                    {copyState === "copied" ? (
                      <Check className="h-4 w-4 shrink-0 text-status-online" aria-hidden="true" />
                    ) : (
                      <Copy className="h-4 w-4 shrink-0 text-gallery-stone" aria-hidden="true" />
                    )}
                    <span className="flex-1 truncate">{tr("Your short ID")}</span>
                    <span className="font-mono text-xs text-gallery-stone tabular-nums">
                      {currentUser?.shortId || "…"}
                    </span>
                  </button>

                  <Link
                    href="/account"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="flex min-h-9 w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    <Settings className="h-4 w-4 shrink-0 text-gallery-stone" aria-hidden="true" />
                    <span>{tr("Account settings")}</span>
                  </Link>
                </div>

                <div className="border-t border-gallery-line pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm text-gallery-ink transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    <LogOut className="h-4 w-4 shrink-0 text-gallery-stone" aria-hidden="true" />
                    <span>{tr("Logout")}</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </header>
  );
};

export default Navbar;
