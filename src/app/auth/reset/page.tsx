/*
 * Password recovery screen for the Pokemon Draft League.
 *
 * Supabase sends the user here from a password reset email. The browser client
 * exchanges the recovery code in the URL for a session while the page loads, so
 * this screen waits for that session before offering the new-password form. If
 * the link is expired, already used, or was opened in a browser that did not
 * request it, the screen explains what to do instead of showing a form that
 * cannot succeed.
 */

"use client";

import { FormEvent, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { LoadingGif } from "@/components/loading-gif";
import { MIN_PASSWORD_LENGTH, PASSWORD_POLICY_HINT, passwordPolicyError } from "@/lib/password";
import { getSession, updatePassword } from "@/lib/supabase/auth";

/** The states the recovery card can show. */
type RecoveryState = "checking" | "ready" | "invalid" | "done";

/**
 * Renders the reset-password screen.
 *
 * @returns The recovery card, or a message when the link cannot be used.
 */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [state, setState] = useState<RecoveryState>("checking");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let isMounted = true;

    /*
     * `getSession` waits for the client's URL detection to finish, so by the
     * time it resolves the recovery code has either been exchanged or rejected.
     */
    getSession()
      .then((session) => {
        if (isMounted) {
          setState(session ? "ready" : "invalid");
        }
      })
      .catch(() => {
        if (isMounted) {
          setState("invalid");
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  /**
   * Validates the two fields and saves the new password.
   *
   * @param event - The form submission.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSaving) {
      return;
    }

    setError(null);

    const passwordError = passwordPolicyError(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }

    setIsSaving(true);

    try {
      await updatePassword(password);
      setState("done");
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unable to update the password.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[radial-gradient(circle_at_top,_rgba(245,158,11,0.18),_rgba(15,23,42,0.2)_30%,_#020817_100%)] px-4 py-10 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900/90 p-6 shadow-2xl shadow-slate-950/60 backdrop-blur-sm sm:p-8">
        <Link
          href="/"
          className="mb-6 flex items-center gap-3 rounded-xl transition hover:opacity-90"
        >
          <Image
            src="/images/pkdl-logo.svg"
            alt=""
            width={820}
            height={259}
            unoptimized
            className="h-8 w-auto"
          />
          <span className="text-sm font-semibold text-white">
            Pokémon Draft League
          </span>
        </Link>

        {state === "checking" && (
          <LoadingGif label="Checking your password reset link" />
        )}

        {state === "invalid" && (
          <div className="space-y-4">
            <h1 className="text-2xl font-bold text-white sm:text-3xl">
              Reset Link Expired
            </h1>
            <p className="text-sm leading-relaxed text-slate-400">
              This password reset link is invalid, has expired, or was opened in
              a different browser from the one that requested it. Request a new
              link from the sign-in page and open it in the same browser.
            </p>
            <Link
              href="/"
              className="inline-block rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
            >
              Back to sign in
            </Link>
          </div>
        )}

        {state === "done" && (
          <div className="space-y-4">
            <h1 className="text-2xl font-bold text-white sm:text-3xl">
              Password Updated
            </h1>
            <p className="text-sm leading-relaxed text-slate-400">
              Your new password is saved and you are signed in. Use it the next
              time you sign in.
            </p>
            <button
              type="button"
              onClick={() => router.replace("/dashboard")}
              className="rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
            >
              Go to dashboard
            </button>
          </div>
        )}

        {state === "ready" && (
          <>
            <div className="mb-6">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-400">
                Account Recovery
              </p>
              <h1 className="mt-3 text-2xl font-bold text-white sm:text-3xl">
                Set a New Password
              </h1>
              <p className="mt-2 text-sm text-slate-400">
                Choose a password for your account. The reset link has already
                signed you in.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-slate-300">
                  New Password
                </span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={128}
                  autoComplete="new-password"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-400"
                  required
                />
                <span className="mt-1 block text-xs leading-relaxed text-slate-500">
                  {PASSWORD_POLICY_HINT}
                </span>
              </label>

              <label className="block">
                <span className="mb-1 block text-sm font-medium text-slate-300">
                  Confirm New Password
                </span>
                <input
                  type="password"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={128}
                  autoComplete="new-password"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-amber-400"
                  required
                />
              </label>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-200"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={isSaving}
                className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSaving ? "Saving..." : "Update password"}
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
