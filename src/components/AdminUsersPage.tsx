"use client";

import { useTranslator } from "@/i18n/client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Ban,
  Check,
  ChevronLeft,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Ticket,
  UserCog,
  Users,
} from "lucide-react";

import Navbar from "@/components/Navbar";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ToastProvider";

type AdminRole = "super_admin" | "admin";

type AdminUser = {
  id: string;
  short_id: string;
  username: string;
  is_active: boolean;
  role: AdminRole;
};

type InviteCode = {
  id: string;
  code: string;
  role: AdminRole;
  is_active: boolean;
  created_at: string;
  used_by_admin_user_id: string | null;
  used_by_username: string | null;
  used_at: string | null;
  max_uses: number;
  use_count: number;
};

type AdminUsersResponse = {
  success?: boolean;
  data?: {
    users?: AdminUser[];
    inviteCodes?: InviteCode[];
  };
  error?: string;
  warning?: string | null;
};

type InviteStatusFilter = "all" | "open" | "disabled" | "used";
type UserFilter = "all" | "active" | "inactive" | "super_admin";

type PendingUserAction =
  | { kind: "deactivate"; user: AdminUser }
  | { kind: "role"; user: AdminUser; nextRole: AdminRole };

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(
    typeof document !== "undefined" ? document.documentElement.lang || undefined : undefined,
    {
      dateStyle: "medium",
      timeStyle: "short",
    },
  ).format(new Date(value));
}

export default function AdminUsersPage() {
  const tr = useTranslator();
  const { toast } = useToast();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [inviteCodes, setInviteCodes] = useState<InviteCode[]>([]);
  const [inviteRole, setInviteRole] = useState<AdminRole>("admin");
  const [inviteMaxUses, setInviteMaxUses] = useState("1");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [updatingInviteId, setUpdatingInviteId] = useState<string | null>(null);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [newestInviteCode, setNewestInviteCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters for scalable studio administration
  const [inviteFilter, setInviteFilter] = useState<InviteStatusFilter>("all");
  const [userSearch, setUserSearch] = useState("");
  const [userFilter, setUserFilter] = useState<UserFilter>("all");
  const [pendingAction, setPendingAction] = useState<PendingUserAction | null>(null);

  const stats = useMemo(() => {
    const activeUsers = users.filter((user) => user.is_active).length;
    const superAdmins = users.filter((user) => user.role === "super_admin").length;
    const openInvites = inviteCodes.filter(
      (invite) => invite.is_active && invite.use_count < invite.max_uses,
    ).length;
    const usedInvites = inviteCodes.filter((invite) => invite.use_count >= invite.max_uses).length;
    return { activeUsers, superAdmins, openInvites, usedInvites };
  }, [inviteCodes, users]);

  const filteredInvites = useMemo(() => {
    return inviteCodes.filter((invite) => {
      const usedUp = invite.use_count >= invite.max_uses;
      if (inviteFilter === "open") return invite.is_active && !usedUp;
      if (inviteFilter === "disabled") return !invite.is_active && !usedUp;
      if (inviteFilter === "used") return usedUp;
      return true;
    });
  }, [inviteCodes, inviteFilter]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((user) => {
      if (userFilter === "active" && !user.is_active) return false;
      if (userFilter === "inactive" && user.is_active) return false;
      if (userFilter === "super_admin" && user.role !== "super_admin") return false;
      if (!q) return true;
      return (
        user.username.toLowerCase().includes(q) ||
        user.short_id.toLowerCase().includes(q)
      );
    });
  }, [users, userFilter, userSearch]);

  const loadData = useCallback(async () => {
    setError(null);
    const res = await fetch("/api/admin/users", { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as AdminUsersResponse;
    if (!res.ok || body.success !== true) {
      setError(body.error ?? "Failed to load user management data");
      return;
    }
    setUsers(body.data?.users ?? []);
    setInviteCodes(body.data?.inviteCodes ?? []);
    setError(body.warning ?? null);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setLoading(true);
      await loadData();
      if (!cancelled) setLoading(false);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [loadData]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      setRefreshing(false);
    }
  };

  const copyValue = async (key: string, value: string, successLabel: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast({ variant: "success", title: successLabel });
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1800);
    } catch {
      toast({ variant: "error", title: tr("Could not copy to clipboard") });
    }
  };

  const createInvite = async () => {
    setCreatingInvite(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: inviteRole, maxUses: Number(inviteMaxUses) || 1 }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        data?: InviteCode;
        error?: string;
      };
      if (!res.ok || body.success !== true || !body.data) {
        const message = body.error ?? tr("Failed to create invite code");
        setError(message);
        toast({ variant: "error", title: message });
        return;
      }
      setInviteCodes((current) => [body.data!, ...current]);
      setNewestInviteCode(body.data.code);
      setInviteFilter("all");
      toast({
        variant: "success",
        title: tr("Invite code generated"),
        description: body.data.code,
      });
    } finally {
      setCreatingInvite(false);
    }
  };

  const toggleInvite = async (invite: InviteCode, isActive: boolean) => {
    setUpdatingInviteId(invite.id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/invite-codes/${invite.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        data?: InviteCode;
        error?: string;
      };
      if (!res.ok || body.success !== true || !body.data) {
        const message = body.error ?? tr("Failed to update invite code");
        setError(message);
        toast({ variant: "error", title: message });
        return;
      }
      const updated = body.data;
      setInviteCodes((current) =>
        current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
      );
      toast({
        variant: "success",
        title: isActive ? tr("Invite code enabled") : tr("Invite code disabled"),
      });
    } finally {
      setUpdatingInviteId(null);
    }
  };

  const updateUser = async (userId: string, payload: { role?: AdminRole; isActive?: boolean }) => {
    setUpdatingUserId(userId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        data?: AdminUser;
        error?: string;
      };
      if (!res.ok || body.success !== true || !body.data) {
        const message = body.error ?? tr("Failed to update user");
        setError(message);
        toast({ variant: "error", title: message });
        return;
      }
      setUsers((current) => current.map((user) => (user.id === userId ? body.data! : user)));
      toast({
        variant: "success",
        title:
          payload.role !== undefined
            ? tr("User role updated")
            : payload.isActive
              ? tr("User activated")
              : tr("User deactivated"),
      });
    } finally {
      setUpdatingUserId(null);
      setPendingAction(null);
    }
  };

  const registerOrigin =
    typeof window !== "undefined" ? `${window.location.origin}/login?mode=register` : "/login?mode=register";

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
              {tr("User management")}
            </h1>
            <span className="hidden shrink-0 rounded-sm bg-tech-blue-soft px-2 py-0.5 text-xs font-medium text-tech-blue md:inline-flex">
              {tr("Super admin")}
            </span>
          </nav>
        }
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleRefresh()}
            disabled={loading || refreshing}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            <span className="hidden sm:inline">{tr("Refresh")}</span>
          </Button>
        }
      />

      <main className="studio-container flex-1 space-y-6 py-7 pb-16 sm:py-9">
        {/* Page Heading */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-[-0.03em] text-gallery-ink sm:text-[1.875rem]">
              {tr("User management")}
            </h2>
            <p className="mt-1 text-sm text-gallery-stone">
              {tr("Manage studio accounts, roles, and registration invite codes.")}
            </p>
          </div>
        </div>

        {/* KPI Overview Strip */}
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-md border border-gallery-line bg-gallery-surface p-4 sm:p-5">
            <dt className="flex items-center justify-between text-xs font-medium text-gallery-stone">
              <span>{tr("Users")}</span>
              <Users className="h-4 w-4 text-gallery-stone/70" aria-hidden="true" />
            </dt>
            <dd className="mt-2.5 text-2xl font-semibold tracking-[-0.02em] text-gallery-ink tabular-nums">
              {loading ? "—" : users.length}
            </dd>
            <p className="mt-1 text-xs text-gallery-stone tabular-nums">
              {stats.activeUsers} {tr("active users")}
            </p>
          </div>

          <div className="rounded-md border border-gallery-line bg-gallery-surface p-4 sm:p-5">
            <dt className="flex items-center justify-between text-xs font-medium text-gallery-stone">
              <span>{tr("Super admin")}</span>
              <ShieldCheck className="h-4 w-4 text-tech-blue" aria-hidden="true" />
            </dt>
            <dd className="mt-2.5 text-2xl font-semibold tracking-[-0.02em] text-gallery-ink tabular-nums">
              {loading ? "—" : stats.superAdmins}
            </dd>
            <p className="mt-1 text-xs text-gallery-stone">{tr("Full workspace control")}</p>
          </div>

          <div className="rounded-md border border-gallery-line bg-gallery-surface p-4 sm:p-5">
            <dt className="flex items-center justify-between text-xs font-medium text-gallery-stone">
              <span>{tr("Open")}</span>
              <Ticket className="h-4 w-4 text-tech-blue" aria-hidden="true" />
            </dt>
            <dd className="mt-2.5 text-2xl font-semibold tracking-[-0.02em] text-gallery-ink tabular-nums">
              {loading ? "—" : stats.openInvites}
            </dd>
            <p className="mt-1 text-xs text-gallery-stone">{tr("open invite codes")}</p>
          </div>

          <div className="rounded-md border border-gallery-line bg-gallery-surface p-4 sm:p-5">
            <dt className="flex items-center justify-between text-xs font-medium text-gallery-stone">
              <span>{tr("Used up")}</span>
              <Check className="h-4 w-4 text-status-online" aria-hidden="true" />
            </dt>
            <dd className="mt-2.5 text-2xl font-semibold tracking-[-0.02em] text-gallery-ink tabular-nums">
              {loading ? "—" : stats.usedInvites}
            </dd>
            <p className="mt-1 text-xs text-gallery-stone">{tr("used-up invite codes")}</p>
          </div>
        </dl>

        {error ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
            role="alert"
          >
            <span>{error}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void handleRefresh()}>
              {tr("Retry")}
            </Button>
          </div>
        ) : null}

        {/* Invite Codes Section */}
        <section className="overflow-hidden rounded-md border border-gallery-line bg-gallery-surface">
          <div className="flex flex-col gap-4 border-b border-gallery-line p-5 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h3 className="text-base font-semibold tracking-[-0.015em] text-gallery-ink">
                {tr("Invite codes")}
              </h3>
              <p className="mt-1 text-sm text-gallery-stone">
                {tr(
                  "Generate admin registration codes. Uses = how many accounts one code can create.",
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={inviteRole}
                onChange={(event) =>
                  setInviteRole(event.target.value === "super_admin" ? "super_admin" : "admin")
                }
                className="studio-field !min-h-10 !w-auto"
                aria-label={tr("Invite role")}
              >
                <option value="admin">{tr("Admin")}</option>
                <option value="super_admin">{tr("Super admin")}</option>
              </select>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-gallery-stone">
                <span>{tr("Uses")}</span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={inviteMaxUses}
                  onChange={(event) => setInviteMaxUses(event.target.value)}
                  className="studio-field !min-h-10 !w-20 tabular-nums"
                  aria-label={tr("Invite max uses")}
                />
              </label>

              <button
                type="button"
                onClick={() => void createInvite()}
                disabled={creatingInvite}
                className="landing-button landing-button-sm"
              >
                {creatingInvite ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Ticket className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{tr("Generate invite")}</span>
              </button>
            </div>
          </div>

          {/* Highlight freshly generated invite for zero-friction handoff */}
          {newestInviteCode ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-tech-blue/20 bg-tech-blue-soft/65 px-5 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-sm bg-tech-blue px-2 py-0.5 text-xs font-medium text-white">
                  {tr("New")}
                </span>
                <code className="font-mono text-sm font-semibold tracking-wider text-gallery-ink">
                  {newestInviteCode}
                </code>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void copyValue(
                      `fresh-${newestInviteCode}`,
                      newestInviteCode,
                      tr("Invite code copied"),
                    )
                  }
                >
                  {copiedKey === `fresh-${newestInviteCode}` ? (
                    <Check className="h-3.5 w-3.5 text-status-online" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {copiedKey === `fresh-${newestInviteCode}` ? tr("Copied") : tr("Copy")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void copyValue(
                      `link-${newestInviteCode}`,
                      `${registerOrigin} (${tr("Invite Code")}: ${newestInviteCode})`,
                      tr("Registration details copied"),
                    )
                  }
                >
                  <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {tr("Copy invite link")}
                </Button>
              </div>
            </div>
          ) : null}

          {/* Invite filter bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gallery-line bg-gallery-paper/60 px-5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr("Status")}>
              {(
                [
                  ["all", "All", inviteCodes.length],
                  ["open", "Open", stats.openInvites],
                  [
                    "disabled",
                    "Disabled",
                    inviteCodes.filter((i) => !i.is_active && i.use_count < i.max_uses).length,
                  ],
                  ["used", "Used up", stats.usedInvites],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={inviteFilter === key}
                  onClick={() => setInviteFilter(key)}
                  className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-sm border px-2.5 text-xs font-medium transition-colors ${
                    inviteFilter === key
                      ? "border-tech-blue bg-tech-blue-soft text-tech-blue"
                      : "border-gallery-line bg-gallery-surface text-gallery-stone hover:text-gallery-ink"
                  }`}
                >
                  <span>{tr(label)}</span>
                  <span className="tabular-nums opacity-75">{count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-gallery-line bg-gallery-paper-deep/60 text-xs font-medium text-gallery-stone">
                <tr>
                  <th className="px-5 py-3 font-medium">{tr("Code")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Role")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Uses")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Status")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Last used by")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Created")}</th>
                  <th className="px-5 py-3 text-right font-medium">{tr("Action")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gallery-line">
                {loading ? (
                  Array.from({ length: 3 }).map((_, idx) => (
                    <tr key={idx}>
                      <td className="px-5 py-4" colSpan={7}>
                        <div className="sf-skeleton h-5 w-full rounded-sm" />
                      </td>
                    </tr>
                  ))
                ) : filteredInvites.length === 0 ? (
                  <tr>
                    <td className="px-5 py-10 text-center text-sm text-gallery-stone" colSpan={7}>
                      {inviteCodes.length === 0
                        ? tr("No invite codes yet.")
                        : tr("No matching invite codes.")}
                    </td>
                  </tr>
                ) : (
                  filteredInvites.map((invite) => {
                    const usedUp = invite.use_count >= invite.max_uses;
                    const statusBadge = usedUp
                      ? "bg-gallery-paper-deep text-gallery-stone"
                      : invite.is_active
                        ? "bg-tech-blue-soft text-tech-blue"
                        : "bg-amber-50 text-amber-800";
                    return (
                      <tr
                        key={invite.id}
                        className={`transition-colors hover:bg-gallery-paper-deep/45 ${
                          newestInviteCode === invite.code ? "bg-tech-blue-soft/25" : ""
                        }`}
                      >
                        <td className="px-5 py-3.5 font-mono text-[13px] font-medium text-gallery-ink">
                          {invite.code}
                        </td>
                        <td className="px-5 py-3.5 text-gallery-stone">
                          {invite.role === "super_admin" ? tr("Super admin") : tr("Admin")}
                        </td>
                        <td className="px-5 py-3.5 text-gallery-stone tabular-nums">
                          {invite.use_count} / {invite.max_uses}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium ${statusBadge}`}
                          >
                            {!usedUp && invite.is_active ? (
                              <span
                                className="size-1.5 rounded-full bg-tech-blue"
                                aria-hidden="true"
                              />
                            ) : null}
                            {usedUp
                              ? tr("Used up")
                              : invite.is_active
                                ? tr("Open")
                                : tr("Disabled")}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-gallery-stone tabular-nums">
                          {invite.used_by_username ?? (invite.used_at ? formatDate(invite.used_at) : tr("Unused"))}
                        </td>
                        <td className="px-5 py-3.5 text-gallery-stone tabular-nums">
                          {formatDate(invite.created_at)}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void copyValue(
                                  `code-${invite.id}`,
                                  invite.code,
                                  tr("Invite code copied"),
                                )
                              }
                            >
                              {copiedKey === `code-${invite.id}` ? (
                                <Check className="h-3.5 w-3.5 text-status-online" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {copiedKey === `code-${invite.id}` ? tr("Copied") : tr("Copy")}
                            </Button>
                            {!usedUp ? (
                              <Button
                                type="button"
                                variant={invite.is_active ? "ghost" : "secondary"}
                                size="sm"
                                disabled={updatingInviteId === invite.id}
                                onClick={() => void toggleInvite(invite, !invite.is_active)}
                              >
                                {updatingInviteId === invite.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : invite.is_active ? (
                                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                {invite.is_active ? tr("Disable") : tr("Enable")}
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Users Management Section */}
        <section className="overflow-hidden rounded-md border border-gallery-line bg-gallery-surface">
          <div className="flex flex-col gap-4 border-b border-gallery-line p-5 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h3 className="text-base font-semibold tracking-[-0.015em] text-gallery-ink">
                {tr("Users")}
              </h3>
              <p className="mt-1 text-sm text-gallery-stone">
                {tr("Manage account access and roles.")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-52 flex-1 sm:flex-initial">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gallery-stone"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder={tr("Search users or short ID…")}
                  aria-label={tr("Search users or short ID…")}
                  className="studio-field !min-h-9 !pl-9 text-base sm:text-[13px]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={tr("Filters")}>
                {(
                  [
                    ["all", "All"],
                    ["active", "Active"],
                    ["inactive", "Inactive"],
                    ["super_admin", "Super admin"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={userFilter === key}
                    onClick={() => setUserFilter(key)}
                    className={`inline-flex min-h-8 cursor-pointer items-center rounded-sm border px-2.5 text-xs font-medium transition-colors ${
                      userFilter === key
                        ? "border-tech-blue bg-tech-blue-soft text-tech-blue"
                        : "border-gallery-line bg-gallery-surface text-gallery-stone hover:text-gallery-ink"
                    }`}
                  >
                    {tr(label)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-gallery-line bg-gallery-paper-deep/60 text-xs font-medium text-gallery-stone">
                <tr>
                  <th className="px-5 py-3 font-medium">{tr("User")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Short ID")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Role")}</th>
                  <th className="px-5 py-3 font-medium">{tr("Status")}</th>
                  <th className="px-5 py-3 text-right font-medium">{tr("Actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gallery-line">
                {loading ? (
                  Array.from({ length: 4 }).map((_, idx) => (
                    <tr key={idx}>
                      <td className="px-5 py-4" colSpan={5}>
                        <div className="sf-skeleton h-5 w-full rounded-sm" />
                      </td>
                    </tr>
                  ))
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td className="px-5 py-10 text-center text-sm text-gallery-stone" colSpan={5}>
                      {tr("No matching users.")}
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((user) => (
                    <tr key={user.id} className="transition-colors hover:bg-gallery-paper-deep/45">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-gallery-night text-xs font-semibold text-gallery-surface">
                            {user.username.slice(0, 2).toUpperCase()}
                          </span>
                          <span className="font-medium text-gallery-ink">{user.username}</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <button
                          type="button"
                          onClick={() =>
                            void copyValue(
                              `uid-${user.id}`,
                              user.short_id,
                              tr("Copied to clipboard"),
                            )
                          }
                          title={tr("Copy")}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-xs text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink tabular-nums"
                        >
                          <span>{user.short_id}</span>
                          {copiedKey === `uid-${user.id}` ? (
                            <Check className="h-3 w-3 text-status-online" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3 opacity-60" aria-hidden="true" />
                          )}
                        </button>
                      </td>
                      <td className="px-5 py-3.5">
                        <select
                          value={user.role}
                          disabled={updatingUserId === user.id}
                          onChange={(event) => {
                            const nextRole =
                              event.target.value === "super_admin" ? "super_admin" : "admin";
                            if (nextRole !== user.role) {
                              setPendingAction({ kind: "role", user, nextRole });
                            }
                          }}
                          className="studio-field !min-h-9 !w-auto text-[13px]"
                          aria-label={`Role for ${user.username}`}
                        >
                          <option value="admin">{tr("Admin")}</option>
                          <option value="super_admin">{tr("Super admin")}</option>
                        </select>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium ${
                            user.is_active
                              ? "bg-status-online/15 text-emerald-900"
                              : "bg-gallery-paper-deep text-gallery-stone"
                          }`}
                        >
                          <span
                            className={`size-1.5 rounded-full ${
                              user.is_active ? "bg-status-online" : "bg-gallery-stone/40"
                            }`}
                            aria-hidden="true"
                          />
                          {user.is_active ? tr("Active") : tr("Inactive")}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <Button
                          type="button"
                          variant={user.is_active ? "outline" : "default"}
                          size="sm"
                          disabled={updatingUserId === user.id}
                          onClick={() => {
                            if (user.is_active) {
                              setPendingAction({ kind: "deactivate", user });
                            } else {
                              void updateUser(user.id, { isActive: true });
                            }
                          }}
                        >
                          {updatingUserId === user.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <UserCog className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {user.is_active ? tr("Deactivate") : tr("Activate")}
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <ConfirmDialog
        open={Boolean(pendingAction)}
        destructive={pendingAction?.kind === "deactivate"}
        busy={Boolean(updatingUserId)}
        title={
          pendingAction?.kind === "deactivate"
            ? `${tr("Deactivate")} ${pendingAction.user.username}?`
            : pendingAction?.kind === "role"
              ? `${tr("Change role for")} ${pendingAction.user.username}?`
              : ""
        }
        description={
          pendingAction?.kind === "deactivate"
            ? tr(
                "This user will be signed out and unable to access studio projects until reactivated.",
              )
            : pendingAction?.kind === "role"
              ? pendingAction.nextRole === "super_admin"
                ? tr(
                    "Super admins can manage users, invite codes, Mac Worker keys, and storage migrations.",
                  )
                : tr("Standard admins can manage assigned projects but not studio users or keys.")
              : undefined
        }
        confirmLabel={
          pendingAction?.kind === "deactivate"
            ? tr("Deactivate")
            : tr("Update role")
        }
        cancelLabel={tr("Cancel")}
        onConfirm={() => {
          if (!pendingAction) return;
          if (pendingAction.kind === "deactivate") {
            void updateUser(pendingAction.user.id, { isActive: false });
          } else {
            void updateUser(pendingAction.user.id, { role: pendingAction.nextRole });
          }
        }}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}
