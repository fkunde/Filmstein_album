"use client";

import { useTranslator, LanguagePicker } from "@/i18n/client";
import Link from "next/link";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { ArrowRight, Eye, EyeOff, Loader2, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import SnapflareLogo from "@/components/SnapflareLogo";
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

export default function LoginForm({
  initialMode = "login",
  nextPath,
}: {
  initialMode?: AuthMode;
  nextPath: string;
}) {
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
      if (
        mode === "register" &&
        consentPolicy?.published &&
        consentPolicy.termsVersion &&
        consentPolicy.privacyVersion
      ) {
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
              : body.code === "CONSENT_VERSION_EXPIRED"
                ? "Terms or privacy policy changed. Please review and accept again."
                : body.code === "CONSENT_NOT_ACCEPTED"
                  ? "Please accept the Terms of Service and confirm you have read the Privacy Policy."
                  : body.code === "CONSENT_POLICY_UNAVAILABLE" ||
                      body.code === "CONSENT_MIGRATION_REQUIRED"
                    ? "Registration consent policy is not configured. Registration is temporarily unavailable."
                    : null;
        if (body.code === "CONSENT_VERSION_EXPIRED") {
          setAcceptedTerms(false);
          setAcceptedPrivacy(false);
          setConsentReload((value) => value + 1);
        }
        setError(
          consentError ?? body.error ?? (mode === "login" ? "Login failed" : "Registration failed"),
        );
        return;
      }

      if (mode === "register") {
        setNotice(tr("Registration successful"));
      }
      router.replace(body.next || nextPath || "/dashboard");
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
    <div className="flex min-h-dvh flex-col bg-gallery-paper text-gallery-ink">
      <div className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
        <div className="flex flex-col px-6 py-6 sm:px-10">
          <div className="flex items-center justify-between gap-4">
            <Link
              href="/"
              aria-label={tr("Snapflare home")}
              className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
            >
              <SnapflareLogo compact markClassName="w-32" />
            </Link>
            <LanguagePicker />
          </div>

          <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
            <h1 className="text-[clamp(1.875rem,4.5vw,2.625rem)] font-semibold leading-[1.06] tracking-[-0.04em] text-balance text-gallery-ink">
              {mode === "register" ? tr("Create your studio.") : tr("Welcome back.")}
            </h1>
            <p className="mt-2.5 text-[15px] leading-6 text-gallery-stone text-pretty">
              {mode === "register"
                ? tr("Create an account with your invite code.")
                : tr("Log in to access the dashboard.")}
            </p>

            <div
              className="mt-7 flex gap-1 rounded-md bg-gallery-paper-deep p-1 ring-1 ring-gallery-line/80"
              role="tablist"
              aria-label={tr("Account")}
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                onClick={() => switchMode("login")}
                className={`flex-1 cursor-pointer rounded-sm px-2.5 py-2 text-center text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue ${
                  mode === "login"
                    ? "bg-gallery-surface text-tech-blue shadow-xs"
                    : "text-gallery-stone hover:text-gallery-ink"
                }`}
              >
                {tr("Sign in")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                onClick={() => switchMode("register")}
                className={`flex-1 cursor-pointer rounded-sm px-2.5 py-2 text-center text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue ${
                  mode === "register"
                    ? "bg-gallery-surface text-tech-blue shadow-xs"
                    : "text-gallery-stone hover:text-gallery-ink"
                }`}
              >
                {tr("Register with invite")}
              </button>
            </div>

            <form className="mt-6 grid gap-4" onSubmit={handleSubmit}>
              {mode === "register" ? (
                <div className="grid gap-1.5">
                  <label htmlFor="inviteCode" className="text-sm font-medium text-gallery-ink">
                    {tr("Invite Code")}
                  </label>
                  <input
                    id="inviteCode"
                    autoComplete="off"
                    value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)}
                    placeholder={tr("Enter your invite code")}
                    className="studio-field tracking-[0.06em]"
                  />
                </div>
              ) : null}

              <div className="grid gap-1.5">
                <label htmlFor="username" className="text-sm font-medium text-gallery-ink">
                  {tr("Username")}
                </label>
                <input
                  id="username"
                  autoComplete="username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder={tr("Enter your username")}
                  className="studio-field"
                />
              </div>

              {mode === "register" ? (
                <div className="grid gap-1.5">
                  <label htmlFor="email" className="text-sm font-medium text-gallery-ink">
                    {tr("Email")}
                  </label>
                  <input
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
                    className="studio-field"
                  />
                  {showEmailError ? (
                    <p className="text-xs text-destructive" role="alert">
                      {tr("Enter a valid email address.")}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid gap-1.5">
                <label htmlFor="password" className="text-sm font-medium text-gallery-ink">
                  {tr("Password")}
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={tr("Enter your password")}
                    className="studio-field !pr-11"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? tr("Hide password") : tr("Show password")}
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-sm text-gallery-stone transition-colors hover:text-gallery-ink focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {mode === "register" ? (
                <div className="space-y-3">
                  <p className="flex items-start gap-2 text-xs leading-5 text-gallery-stone">
                    <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {tr("Need an invite code? Email")}{" "}
                      <a
                        href="mailto:info@filmstein.com"
                        className="font-medium text-tech-blue underline-offset-4 hover:underline"
                      >
                        {tr("info@filmstein.com")}
                      </a>
                      .
                    </span>
                  </p>
                  <div className="space-y-2 rounded-md border border-gallery-line bg-gallery-paper-deep/70 p-3 text-xs leading-5">
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={acceptedPrivacy}
                        onChange={(event) => setAcceptedPrivacy(event.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-tech-blue"
                        data-testid="register-consent-privacy"
                      />
                      <span>
                        {tr("I have read the")}{" "}
                        {consentPolicy?.privacyUrl ? (
                          <a
                            href={consentPolicy.privacyUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-gallery-ink underline underline-offset-2"
                          >
                            {tr("Privacy Policy")}
                          </a>
                        ) : (
                          <span className="font-medium text-gallery-ink">{tr("Privacy Policy")}</span>
                        )}
                      </span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={acceptedTerms}
                        onChange={(event) => setAcceptedTerms(event.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-tech-blue"
                        data-testid="register-consent-terms"
                      />
                      <span>
                        {tr("I agree to the")}{" "}
                        {consentPolicy?.termsUrl ? (
                          <a
                            href={consentPolicy.termsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-gallery-ink underline underline-offset-2"
                          >
                            {tr("Terms of Service")}
                          </a>
                        ) : (
                          <span className="font-medium text-gallery-ink">{tr("Terms of Service")}</span>
                        )}
                      </span>
                    </label>
                    {consentPolicy?.published ? (
                      <p className="text-gallery-stone tabular-nums">
                        {tr("Terms version")}: {consentPolicy.termsVersion} · {tr("Privacy version")}:{" "}
                        {consentPolicy.privacyVersion}
                      </p>
                    ) : (
                      <p className="text-destructive" role="alert">
                        {tr(
                          "Registration consent policy is not configured. Registration is temporarily unavailable.",
                        )}
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {error ? (
                <p
                  className="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive"
                  role="alert"
                >
                  {tr(error)}
                </p>
              ) : null}

              {notice ? (
                <p
                  className="rounded-md border border-tech-blue/25 bg-tech-blue-soft px-3 py-2 text-sm text-tech-blue"
                  role="status"
                >
                  {notice}
                </p>
              ) : null}

              <button type="submit" disabled={isDisabled} className="landing-button mt-1 w-full">
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                <span>
                  {submitting
                    ? mode === "login"
                      ? tr("Signing in…")
                      : tr("Registering…")
                    : mode === "login"
                      ? tr("Sign in")
                      : tr("Register")}
                </span>
                {!submitting ? <ArrowRight size={16} aria-hidden="true" /> : null}
              </button>
            </form>

            {mode === "login" ? (
              <p className="mt-6 border-t border-gallery-line pt-5 text-sm text-gallery-stone">
                {tr("No account yet?")}{" "}
                <a
                  className="font-medium text-tech-blue underline-offset-4 hover:underline"
                  href="mailto:info@filmstein.com?subject=Snapflare%20invite"
                >
                  {tr("Request an invite")}
                </a>
              </p>
            ) : null}
          </main>
        </div>

        <figure className="relative m-0 hidden overflow-hidden bg-gallery-night lg:block">
          <img
            src="/landing/gallery/hero.webp"
            alt={tr("An event photographer and a guest looking at photos together on her phone")}
            className="absolute inset-0 h-full w-full object-cover object-[62%_center]"
            fetchPriority="high"
          />
          <div className="solution-shade absolute inset-0" aria-hidden="true" />
          <figcaption className="absolute inset-x-0 bottom-0 p-10 text-gallery-surface xl:p-14">
            <p className="max-w-lg text-[clamp(1.75rem,3vw,2.6rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance">
              {tr("Deliver photos before guests head home.")}
            </p>
            <p className="mt-3 max-w-md text-[15px] leading-6 text-white/75 text-pretty">
              {tr(
                "Publish a gallery, share it by QR code and print on site while the event is still in full swing.",
              )}
            </p>
          </figcaption>
        </figure>
      </div>
    </div>
  );
}
