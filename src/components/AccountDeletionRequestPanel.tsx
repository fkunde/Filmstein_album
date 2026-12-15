"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import Navbar from "@/components/Navbar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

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
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DeletionRequestResult | null>(null);

  const canSubmit = Boolean(password) && confirmText.trim() === CONFIRMATION_TEXT && !submitting;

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
        setError(body.error || "Account deletion request failed");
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
      setError("Account deletion request failed");
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Navbar breadcrumb={<span className="text-sm font-medium">Account settings</span>} />
      <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
        <Card>
          <CardHeader>
            <CardTitle>Account</CardTitle>
            <CardDescription>Signed in as {username}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm text-muted-foreground">
            <p>Role: {role === "super_admin" ? "Super admin" : "Admin"}</p>
            <p>Collaborator ID: {shortId}</p>
          </CardContent>
        </Card>

        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="text-destructive">Request account deletion</CardTitle>
            <CardDescription>
              This cannot be undone. Submitting immediately deactivates your account and signs you out on all
              sessions. Your account personal data will be deleted within 14 days by a studio administrator.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>
                Only your own account can be requested from this page. You will need to confirm with your current
                password.
              </p>
              <p>
                Albums, photos, folders, collaborator assignments and stored media (R2) are studio/team records and are
                not deleted automatically. Shared albums stay accessible to their collaborators.
              </p>
            </div>

            <div className="space-y-2">
              <label htmlFor="deletion-password" className="text-sm font-medium text-foreground">
                Current password
              </label>
              <Input
                id="deletion-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={submitting || Boolean(result)}
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="deletion-confirm" className="text-sm font-medium text-foreground">
                Type {CONFIRMATION_TEXT} to confirm
              </label>
              <Input
                id="deletion-confirm"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder={CONFIRMATION_TEXT}
                disabled={submitting || Boolean(result)}
              />
            </div>

            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {result ? (
              <div className="space-y-1 text-sm text-foreground">
                <p>Your account has been deactivated and your deletion request has been recorded.</p>
                <p>
                  Deletion due date:{" "}
                  <span className="font-medium">
                    {result.deletionDueAt ? new Date(result.deletionDueAt).toLocaleString() : "—"}
                  </span>
                </p>
                <p>Your account personal data will be deleted within 14 days. This request is recorded, not yet completed.</p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleRequest()}
                disabled={!canSubmit || Boolean(result)}
              >
                {submitting ? "Submitting…" : "Request account deletion"}
              </Button>
              <Button asChild type="button" variant="ghost">
                <Link href="/dashboard">Cancel</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
