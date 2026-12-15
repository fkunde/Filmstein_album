"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import Navbar from "@/components/Navbar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Impact = {
  ownedProjects: number;
  assignedProjects: number;
  activeSuperAdmins: number;
  policy: { projectsRetained: boolean; photosRetained: boolean };
};

const CONFIRMATION_TEXT = "DELETE";

export default function AccountDeletePanel({
  username,
  role,
  shortId,
}: {
  username: string;
  role: "admin" | "super_admin";
  shortId: string;
}) {
  const router = useRouter();
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/account/deletion-impact");
        const body = (await res.json().catch(() => ({}))) as { success?: boolean; data?: Impact; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.success || !body.data) {
          setImpactError(body.error || "Unable to load account deletion details");
          return;
        }
        setImpact(body.data);
      } catch {
        if (!cancelled) setImpactError("Unable to load account deletion details");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const canSubmit = Boolean(password) && confirmText.trim() === CONFIRMATION_TEXT && !submitting;

  const handleDelete = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirm: confirmText.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        data?: { releasedProjects?: number; removedAssignments?: number };
      };
      if (!res.ok || !body.success) {
        setError(body.error || "Account deletion failed");
        setSubmitting(false);
        return;
      }
      setSuccess("Your account has been deleted. Redirecting to sign in…");
      setPassword("");
      setConfirmText("");
      window.setTimeout(() => {
        router.replace("/login");
        router.refresh();
      }, 900);
    } catch {
      setError("Account deletion failed");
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
            <CardTitle className="text-destructive">Delete account</CardTitle>
            <CardDescription>
              Permanently delete your Snapflare account and personal data. This action cannot be undone.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>What is removed: your login (username and password), your collaborator assignments and personal profile.</p>
              <p>
                What is kept: album and photo content is studio/team media and stays in Snapflare; albums you created are
                released from your ownership so other collaborators and the studio keep access.
              </p>
              {impact ? (
                <p>
                  Albums you own: <span className="font-medium text-foreground">{impact.ownedProjects}</span> · album
                  assignments: <span className="font-medium text-foreground">{impact.assignedProjects}</span>
                </p>
              ) : null}
              {impactError ? <p className="text-destructive">{impactError}</p> : null}
            </div>

            <div className="space-y-2">
              <label htmlFor="delete-password" className="text-sm font-medium text-foreground">
                Current password
              </label>
              <Input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={submitting}
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="delete-confirm" className="text-sm font-medium text-foreground">
                Type {CONFIRMATION_TEXT} to confirm
              </label>
              <Input
                id="delete-confirm"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder={CONFIRMATION_TEXT}
                disabled={submitting}
              />
            </div>

            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            {success ? <p className="text-sm text-foreground">{success}</p> : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="destructive" onClick={() => void handleDelete()} disabled={!canSubmit}>
                {submitting ? "Deleting…" : "Delete my account"}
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
