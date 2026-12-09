/*
 * Login and sign-up form for the Pokemon Draft League app.
 *
 * Provides email/password authentication via Supabase, with a controlled
 * login/signup mode and a password-reset flow. The landing page owns the mode so
 * its own "Sign in" and "Create account" calls to action can switch the form
 * without duplicating auth state.
 */
"use client";

import { FormEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { MAX_DISPLAY_NAME_LENGTH, resetPassword, signInWithEmail, signUpWithEmail } from "@/lib/supabase/auth";
import { MIN_PASSWORD_LENGTH } from "@/lib/password";
import { requireEmail, requireText } from "@/lib/validation";

/** The two authentication modes the form can show. */
export type AuthMode = "login" | "signup";

/** Props for {@link AuthForm}. */
export interface AuthFormProps {
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  /**
   * Where a successful sign-in navigates, as an internal path.
   *
   * Invite links pass their own page here so signing in mid-invite returns the
   * member to the league they were trying to join. Defaults to the dashboard.
   */
  redirectTo?: string | null;
}

/**
 * Resolves a caller-supplied destination to a safe internal path.
 *
 * @param value - The requested path, if any.
 * @returns The path when it is internal, otherwise null.
 */
function safeRedirect(value: string | null | undefined): string | null {
  return value && value.startsWith("/") && !value.startsWith("//")
    ? value
    : null;
}

/**
 * Combined login/signup/reset-password form.
 *
 * The caller controls the mode; the form keeps only the credential fields and
 * submission status. Login redirects to the dashboard, while signup shows the
 * email-verification message.
 *
 * @param props - {@link AuthFormProps}
 * @returns A dark authentication card matching the landing page.
 */
export function AuthForm({
  mode,
  onModeChange,
  redirectTo,
}: AuthFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const title = useMemo(
    () => (mode === "login" ? "Welcome Back" : "Create Your Account"),
    [mode],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSubmitting) {
      return;
    }

    setMessage(null);
    setError(null);
    setIsSubmitting(true);

    try {
      const validEmail = requireEmail(email);

      if (!password) {
        throw new Error("Password is required.");
      }

      if (mode === "signup" && password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(
          `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
        );
      }

      if (mode === "signup") {
        const validDisplayName = requireText(
          displayName,
          "Display name",
          MAX_DISPLAY_NAME_LENGTH,
        );

        await signUpWithEmail({
          email: validEmail,
          password,
          displayName: validDisplayName,
        });
        setMessage(
          "Account created. Check your inbox for the email verification link before continuing.",
        );
      } else {
        await signInWithEmail({ email: validEmail, password });
        setMessage("Signed in successfully. Redirecting...");
        router.replace(safeRedirect(redirectTo) ?? "/dashboard");
      }
    } catch (caughtError) {
      // Surface Supabase and validation error messages to the user.
      const resultMessage =
        caughtError instanceof Error
          ? caughtError.message
          : "Something went wrong.";
      setError(resultMessage);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleResetPassword() {
    setMessage(null);
    setError(null);

    try {
      await resetPassword(requireEmail(email));
      setMessage("Password reset email sent.");
    } catch (caughtError) {
      const resultMessage =
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to send reset email.";
      setError(resultMessage);
    }
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900/90 p-6 shadow-2xl shadow-slate-950/60 backdrop-blur-sm sm:p-8">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-400">
          Account Access
        </p>
        <h2 className="mt-3 text-2xl font-bold text-white sm:text-3xl">
          {title}
        </h2>
        <p className="mt-2 text-sm text-slate-400">
          {mode === "login"
            ? "Sign in to open your league dashboard."
            : "Create an account to start or join a league."}
        </p>
      </div>

      <div className="mb-6 grid grid-cols-2 rounded-xl bg-slate-950/70 p-1">
        <button
          type="button"
          className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
            mode === "login"
              ? "bg-slate-800 text-slate-100 shadow-sm"
              : "text-slate-400 hover:text-slate-200"
          }`}
          onClick={() => onModeChange("login")}
        >
          Log in
        </button>
        <button
          type="button"
          className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
            mode === "signup"
              ? "bg-slate-800 text-slate-100 shadow-sm"
              : "text-slate-400 hover:text-slate-200"
          }`}
          onClick={() => onModeChange("signup")}
        >
          Sign up
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {mode === "signup" && (
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-300">
              Display Name
            </span>
            <input
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              autoComplete="nickname"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-400"
              placeholder="Ash Ketchum"
              required
            />
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-300">
            Email
          </span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            maxLength={254}
            autoComplete="email"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-400"
            placeholder="trainer@example.com"
            required
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-300">
            Password
          </span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-400"
            placeholder="••••••••"
            minLength={mode === "signup" ? MIN_PASSWORD_LENGTH : undefined}
            maxLength={128}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            required
          />
        </label>

        {error && (
          <div className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200">
            {error}
          </div>
        )}

        {message && (
          <div className="rounded-lg border border-emerald-800 bg-emerald-950/50 px-3 py-2 text-sm text-emerald-200">
            {message}
          </div>
        )}

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting
            ? "Working..."
            : mode === "login"
              ? "Log in"
              : "Create account"}
        </button>

        {mode === "signup" && (
          <p className="text-center text-xs leading-relaxed text-slate-500">
            By creating an account, you agree to our{" "}
            <Link
              href="/privacy"
              className="font-medium text-amber-400 underline-offset-4 hover:text-amber-300 hover:underline"
            >
              Privacy Policy
            </Link>
            .
          </p>
        )}
      </form>

      {mode === "login" && (
        <button
          type="button"
          onClick={handleResetPassword}
          className="mt-4 text-sm font-medium text-amber-400 underline-offset-4 hover:text-amber-300 hover:underline"
        >
          Reset password
        </button>
      )}
    </div>
  );
}
