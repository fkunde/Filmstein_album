"use client";

import { useTranslator, LanguagePicker } from "@/i18n/client";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Eye, EyeOff, Loader2, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import SnapflareLogo from "@/components/SnapflareLogo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  isValidRegistrationEmail,
  normalizeRegistrationEmail,
} from "@/lib/auth/registrationEmail";

type AuthMode = "login" | "register";

type ConsentPolicy = {
  termsVersion: string | null;
  privacyVersion: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  published: boolean;
  legacyRegistrationAllowed: boolean;
};

export default function LoginForm({ initialMode = "login", nextPath }: { initialMode?: AuthMode; nextPath: string }) {
  const tr = useTranslator();
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [consentPolicy, setConsentPolicy] = useState<ConsentPolicy | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedPrivacy, setAcceptedPrivacy] = useState(false);
  const [consentReload, setConsentReload] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "register") return;
    let cancelled = false;
    setConsentPolicy(null);
    fetch("/api/auth/register", { cache: "no-store" })
      .then((res) => res.json())
      .then((body: { success?: boolean; data?: ConsentPolicy }) => {
        if (!cancelled && body.success === true && body.data) {
          setConsentPolicy(body.data);
        }
      })
      .catch(() => {
        // Leave the policy unavailable; registration stays disabled.
      });
    return () => {
      cancelled = true;
    };
  }, [mode, consentReload]);

  const consentReady = Boolean(
    consentPolicy?.published && consentPolicy.termsVersion && consentPolicy.privacyVersion,
  );
  const normalizedEmail = normalizeRegistrationEmail(email);
  const emailValid = isValidRegistrationEmail(normalizedEmail);
  const showEmailError = mode === "register" && email.trim().length > 0 && !emailValid;

  const isDisabled = useMemo(
    () =>
      submitting ||
      username.trim().length === 0 ||
      password.length === 0 ||
      (mode === "register" &&
        (inviteCode.trim().length === 0 ||
          !normalizedEmail ||
          !emailValid ||
          !consentReady ||
          !acceptedTerms ||
          !acceptedPrivacy)),
    [
      acceptedPrivacy,
      acceptedTerms,
      consentReady,
      emailValid,
      inviteCode,
      mode,
      normalizedEmail,
      password.length,
      submitting,
      username,
    ],
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isDisabled) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      const payload: Record<string, unknown> = { username, password, inviteCode, next: nextPath };
      if (mode === "register" && consentPolicy?.published && consentPolicy.termsVersion && consentPolicy.privacyVersion) {
        payload.email = normalizedEmail;
        payload.consent = {
          termsVersion: consentPolicy.termsVersion,
          privacyVersion: consentPolicy.privacyVersion,
          acceptedTerms,
          acceptedPrivacy,
        };
      }
      const res = await fetch(mode === "login" ? "/api/auth/login" : "/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        code?: string;
        next?: string;
      };
      if (!res.ok || body.success !== true) {
        const consentError =
          body.code === "EMAIL_REQUIRED"
            ? "Email is required."
            : body.code === "EMAIL_INVALID"
              ? "Enter a valid email address."
              :
          body.code === "CONSENT_VERSION_EXPIRED"
            ? "Terms or privacy policy changed. Please review and accept again."
            : body.code === "CONSENT_NOT_ACCEPTED"
              ? "Please accept the Terms of Service and confirm you have read the Privacy Policy."
              : body.code === "CONSENT_POLICY_UNAVAILABLE" || body.code === "CONSENT_MIGRATION_REQUIRED"
                ? "Registration consent policy is not configured. Registration is temporarily unavailable."
                : null;
        if (body.code === "CONSENT_VERSION_EXPIRED") {
          setAcceptedTerms(false);
          setAcceptedPrivacy(false);
          setConsentReload((value) => value + 1);
        }
        setError(consentError ?? body.error ?? (mode === "login" ? "Login failed" : "Registration failed"));
        return;
      }

      if (mode === "register") {
        setNotice(tr("Registration successful"));
      }
      router.replace(body.next || nextPath || "/");
      router.refresh();
    } catch {
      setError(mode === "login" ? "Login failed" : "Registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setEmail("");
    setAcceptedTerms(false);
    setAcceptedPrivacy(false);
    setError(null);
    setNotice(null);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface px-4 py-10">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-4">
          <div className="flex justify-end"><LanguagePicker /></div>
          <div className="flex justify-center">
            <SnapflareLogo markClassName="!h-32 !w-auto sm:!h-36" />
          </div>
          <div className="text-center">
            <CardDescription>{mode === "login" ? tr("Log in to access the dashboard.") : tr("Create an account with your invite code.")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={handleSubmit}>
            <div className="space-y-2">
              <label htmlFor="username" className="text-sm font-medium text-foreground">{tr("Username")}</label>
              <Input
                id="username"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder={tr("Enter your username")}
              />
            </div>
            {mode === "register" ? (
              <div className="space-y-2">
                <label htmlFor="email" className="text-sm font-medium text-foreground">{tr("Email")}</label>
                <Input
                  id="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder={tr("name@example.com")}
                  aria-invalid={showEmailError}
                  data-testid="register-email"
                />
                {showEmailError ? (
                  <p className="text-xs text-destructive" role="alert">
                    {tr("Enter a valid email address.")}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-2">
              <label htmlFor="password" className="text-sm font-medium text-foreground">{tr("Password")}</label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={tr("Enter your password")}
                  className="pr-11"
                />
                <button
                  type="button"
                  aria-label={showPassword ? tr("Hide password") : tr("Show password")}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((value) => !value)}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground transition hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            {mode === "register" ? (
              <div className="space-y-2">
                <label htmlFor="inviteCode" className="text-sm font-medium text-foreground">{tr("Invite Code")}</label>
                <Input
                  id="inviteCode"
                  autoComplete="off"
                  value={inviteCode}
                  onChange={(event) => setInviteCode(event.target.value)}
                  placeholder={tr("Enter your invite code")}
                />
                <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                  <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{tr("Need an invite code? Email")}{" "}
                    <a href="mailto:info@filmstein.com" className="font-medium text-foreground hover:text-primary hover:underline">{tr("info@filmstein.com")}</a>
                    .
                  </span>
                </p>
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs leading-5">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={acceptedPrivacy}
                      onChange={(event) => setAcceptedPrivacy(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0"
                      data-testid="register-consent-privacy"
                    />
                    <span>
                      {tr("I have read the")}{" "}
                      {consentPolicy?.privacyUrl ? (
                        <a
                          href={consentPolicy.privacyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-foreground underline"
                        >
                          {tr("Privacy Policy")}
                        </a>
                      ) : (
                        <span className="font-medium text-foreground">{tr("Privacy Policy")}</span>
                      )}
                    </span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(event) => setAcceptedTerms(event.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0"
                      data-testid="register-consent-terms"
                    />
                    <span>
                      {tr("I agree to the")}{" "}
                      {consentPolicy?.termsUrl ? (
                        <a
                          href={consentPolicy.termsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-foreground underline"
                        >
                          {tr("Terms of Service")}
                        </a>
                      ) : (
                        <span className="font-medium text-foreground">{tr("Terms of Service")}</span>
                      )}
                    </span>
                  </label>
                  {consentPolicy?.published ? (
                    <p className="text-muted-foreground">
                      {tr("Terms version")}: {consentPolicy.termsVersion} · {tr("Privacy version")}: {consentPolicy.privacyVersion}
                    </p>
                  ) : (
                    <p className="text-destructive" role="alert">
                      {tr("Registration consent policy is not configured. Registration is temporarily unavailable.")}
                    </p>
                  )}
                </div>
              </div>
            ) : null}
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {tr(error)}
              </p>
            ) : null}
            {notice ? (
              <p className="text-sm text-foreground" role="status">
                {notice}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={isDisabled}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {submitting ? (mode === "login" ? tr("Signing in…") : tr("Registering…")) : mode === "login" ? tr("Sign in") : tr("Register")}
            </Button>
          </form>

          <div className="mt-4 flex items-center justify-center">
            {mode === "login" ? (
              <button
                type="button"
                onClick={() => switchMode("register")}
                className="text-sm text-muted-foreground transition hover:text-foreground"
              >{tr("Register")}</button>
            ) : (
              <button
                type="button"
                onClick={() => switchMode("login")}
                className="text-sm text-muted-foreground transition hover:text-foreground"
              >{tr("Back to Sign in")}</button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
