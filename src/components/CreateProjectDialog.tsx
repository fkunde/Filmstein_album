"use client";

import { useTranslator } from "@/i18n/client";
import { useState, useRef, useEffect } from "react";
import { X, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ToastProvider";

interface CreateProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export default function CreateProjectDialog({
  open,
  onClose,
  onSuccess,
}: CreateProjectDialogProps) {
  const tr = useTranslator();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [clientName, setClientName] = useState("");
  const [type, setType] = useState<"Wedding" | "Event" | "Campaign">("Campaign");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setClientName("");
      setType("Campaign");
      setError(null);
      setSubmitting(false);
      setTimeout(() => nameRef.current?.focus(), 50);
    }
  }, [open]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    if (open) document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, submitting, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          clientName: clientName.trim(),
          type,
        }),
      });
      const body = await res.json();

      if (!res.ok || body.success === false) {
        setError(body.error ?? `Request failed (${res.status})`);
        return;
      }

      toast({ variant: "success", title: tr("Project created") });
      onSuccess();
      onClose();
    } catch {
      setError(tr("Network error. Please try again."));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-gallery-night/45 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-project-title"
        className="sf-dialog-in w-full max-w-md rounded-lg border border-gallery-line bg-gallery-surface shadow-float"
      >
        <div className="flex items-start justify-between border-b border-gallery-line px-6 py-4">
          <div>
            <h2
              id="create-project-title"
              className="text-lg font-semibold tracking-[-0.02em] text-gallery-ink"
            >
              {tr("Create New Project")}
            </h2>
            <p className="mt-0.5 text-xs text-gallery-stone">
              {tr("Starts unpublished so you can upload and curate before sharing.")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label={tr("Close")}
            className="grid size-8 cursor-pointer place-items-center rounded-sm text-gallery-stone transition-colors hover:bg-gallery-paper-deep hover:text-gallery-ink disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          <div className="space-y-1.5">
            <label htmlFor="proj-name" className="text-sm font-medium text-gallery-ink">
              {tr("Project Name")}
            </label>
            <input
              ref={nameRef}
              id="proj-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("e.g. Summer Campaign 2026")}
              required
              disabled={submitting}
              className="studio-field"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="proj-type" className="text-sm font-medium text-gallery-ink">
              {tr("Type")}
            </label>
            <select
              id="proj-type"
              value={type}
              onChange={(e) => setType(e.target.value as "Wedding" | "Event" | "Campaign")}
              disabled={submitting}
              className="studio-field"
            >
              <option value="Campaign">{tr("Campaign")}</option>
              <option value="Wedding">{tr("Wedding")}</option>
              <option value="Event">{tr("Event")}</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="proj-client" className="flex items-center justify-between text-sm font-medium text-gallery-ink">
              <span>{tr("Client Name")}</span>
              <span className="text-xs font-normal text-gallery-stone">{tr("Optional")}</span>
            </label>
            <input
              id="proj-client"
              type="text"
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder={tr("e.g. Acme Co.")}
              disabled={submitting}
              className="studio-field"
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              {tr("Cancel")}
            </Button>
            <Button type="submit" disabled={submitting || !name.trim()}>
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {tr("Creating…")}
                </>
              ) : (
                tr("Create Project")
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
