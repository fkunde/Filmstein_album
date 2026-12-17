"use client";

import { useTranslator } from "@/i18n/client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, Check, ChevronLeft, Copy, Eye, EyeOff, Loader2 } from "lucide-react";

import Navbar from "@/components/Navbar";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ToastProvider";

const CONFIRMATION_TEXT = "DELETE";

type DeletionRequestResult = {
  requestId: string;
  status: string;
  requestedAt: string;
  deletionDueAt: string;
  alreadyRequested: boolean;
  accountDeactivated: boolean;
  sessionsInvalidated: boolean;
  personalDataDeleted: boolean;
};

export default function AccountDeletionRequestPanel({
  username,
  role,
  shortId,
}: {
  username: string;
  role: "admin" | "super_admin";
  shortId: string;
}) {
  const tr = useTranslator();
  const { toast } = useToast();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [copiedId, setCopiedId] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DeletionRequestResult | null>(null);

  const canSubmit = Boolean(password) && confirmText.trim() === CONFIRMATION_TEXT && !submitting;

  const copyShortId = async () => {
    try {
      await navigator.clipboard.writeText(shortId);
      setCopiedId(true);
      toast({ variant: "success", title: tr("Copied to clipboard") });
      window.setTimeout(() => setCopiedId(false), 1600);
    } catch {
      toast({ variant: "error", title: tr("Could not copy to clipboard") });
    }
  };

  const handleRequest = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/account/deletion-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirm: confirmText.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        data?: DeletionRequestResult;
      };
      if (!res.ok || !body.success || !body.data) {
        setError(body.error || tr("Account deletion request failed"));
        setSubmitting(false);
        return;
      }
      setResult(body.data);
      setPassword("");
      setConfirmText("");
      window.setTimeout(() => {
        router.replace("/login");
        router.refresh();
      }, 1500);
    } catch {
      setError(tr("Account deletion request failed"));
      setSubmitting(false);
    }
  };

  return (
    <div className="sf-work flex min-h-dvh flex-col bg-gallery-paper text-gallery-ink">
      <Navbar
        compactHeight
        breadcrumb={
          <nav className="flex min-w-0 items-center gap-1.5 text-sm" aria-label="Breadcrumb">
            <Link
              href="/dashboard"
              className="inline-flex shrink-0 items-center gap-1 rounded-sm py-1 pr-1 text-gallery-stone transition-colors hover:text-gallery-ink"
            >
              <ChevronLeft size={16} aria-hidden="true" />
              <span className="hidden sm:inline">{tr("Projects")}</span>
            </Link>
            <span className="text-gallery-line" aria-hidden="true">/</span>
            <h1 className="truncate font-semibold tracking-[-0.015em] text-gallery-ink">
              {tr("Account settings")}
            </h1>
          </nav>
        }
      />

      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-8 pb-16 sm:px-6">
        <div>
          <h2 className="text-2xl font-semibold tracking-[-0.03em] text-gallery-ink">
            {tr("Account settings")}
          </h2>
          <p className="mt-1 text-sm text-gallery-stone">
            {tr("Review your studio identity, collaborator ID, and account controls.")}
          </p>
        </div>

        {/* Account Profile Card */}
        <section className="rounded-md border border-gallery-line bg-gallery-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-gallery-night text-sm font-semibold text-gallery-surface">
                {username.slice(0, 2).toUpperCase()}
              </span>
              <div>
                <h3 className="text-base font-semibold text-gallery-ink">{username}</h3>
                <p className="text-xs text-gallery-stone">
                  {role === "super_admin" ? tr("Super admin") : tr("Admin")}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-sm border border-gallery-line bg-gallery-paper px-3 py-2">
              <div className="text-xs">
                <span className="block text-gallery-stone">{tr("Your short ID")}</span>
                <span className="font-mono font-medium text-gallery-ink tabular-nums">
                  {shortId}
                </span>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => void copyShortId()}>
                {copiedId ? (
                  <Check className="h-3.5 w-3.5 text-status-online" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copiedId ? tr("Copied") : tr("Copy")}
              </Button>
            </div>
          </div>
        </section>

        {/* Danger Zone */}
        <section className="rounded-md border border-destructive/30 bg-gallery-surface p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-destructive/10 text-destructive">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-destructive">
                {tr("Request account deletion")}
              </h3>
              <p className="mt-1 text-sm leading-6 text-gallery-stone text-pretty">
                {tr(
                  "This cannot be undone. Submitting immediately deactivates your account and signs you out on all sessions. Your account personal data will be deleted within 14 days by a studio administrator.",
                )}
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4 border-t border-gallery-line pt-5">
            <div className="space-y-1.5 text-sm leading-6 text-gallery-stone">
              <p>
                {tr(
                  "Only your own account can be requested from this page. You will need to confirm with your current password.",
                )}
              </p>
              <p>
                {tr(
                  "Albums, photos, folders, collaborator assignments and stored media (R2) are studio/team records and are not deleted automatically. Shared albums stay accessible to their collaborators.",
                )}
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="deletion-password" className="text-sm font-medium text-gallery-ink">
                  {tr("Current password")}
                </label>
                <div className="relative">
                  <input
                    id="deletion-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={submitting || Boolean(result)}
                    className="studio-field !pr-10"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? tr("Hide password") : tr("Show password")}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-sm text-gallery-stone hover:text-gallery-ink"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="deletion-confirm" className="text-sm font-medium text-gallery-ink">
                  {tr("Type DELETE to confirm")}
                </label>
                <input
                  id="deletion-confirm"
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                  placeholder={CONFIRMATION_TEXT}
                  disabled={submitting || Boolean(result)}
                  className="studio-field font-mono tracking-wider"
                />
              </div>
            </div>

            {error ? (
              <p
                role="alert"
                className="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            ) : null}

            {result ? (
              <div
                role="status"
                className="space-y-1 rounded-md border border-gallery-line bg-gallery-paper-deep px-4 py-3 text-sm text-gallery-ink"
              >
                <p className="font-medium">
                  {tr("Your account has been deactivated and your deletion request has been recorded.")}
                </p>
                <p className="text-gallery-stone tabular-nums">
                  {tr("Deletion due date")}:{" "}
                  <span className="font-medium text-gallery-ink">
                    {result.deletionDueAt ? new Date(result.deletionDueAt).toLocaleString() : "—"}
                  </span>
                </p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleRequest()}
                disabled={!canSubmit || Boolean(result)}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                {submitting ? tr("Submitting…") : tr("Request account deletion")}
              </Button>
              <Button asChild type="button" variant="ghost">
                <Link href="/dashboard">{tr("Cancel")}</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
