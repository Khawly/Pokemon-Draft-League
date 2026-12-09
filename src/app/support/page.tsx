/*
 * Contact Support page.
 *
 * A public form that sends a message to the league support inbox. Signed-in
 * members get their name and email prefilled, but the page works without a
 * session. A direct mailto link is always available as a fallback.
 */
"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

import { Card } from "@/components/card";
import { PageShell } from "@/components/page-shell";
import { getSession } from "@/lib/supabase/auth";

/** The public support address, shown in the fallback link. */
const SUPPORT_EMAIL = "pkdlsupport@gmail.com";

/** Longest message the form accepts, matching the route. */
const MAX_MESSAGE_LENGTH = 5000;

/**
 * Renders the contact form and the direct-email fallback.
 *
 * @returns The Contact Support page.
 */
export default function SupportPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  /** Hidden honeypot; a real member leaves it empty. */
  const [company, setCompany] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    void (async () => {
      const session = await getSession();

      if (!active || !session?.user) {
        return;
      }

      setName(
        (session.user.user_metadata?.display_name as string | undefined) ?? "",
      );
      setEmail(session.user.email ?? "");
    })();

    return () => {
      active = false;
    };
  }, []);

  /**
   * Sends the form to the support route.
   *
   * @param event - The form submission.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSending) {
      return;
    }

    setIsSending(true);
    setError(null);
    setSuccess(null);

    try {
      const response = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, subject, message, company }),
      });

      const body = (await response.json().catch(() => null)) as {
        error?: unknown;
        ok?: unknown;
      } | null;

      if (!response.ok || body?.ok !== true) {
        throw new Error(
          typeof body?.error === "string"
            ? body.error
            : "Your message could not be sent. Please try again.",
        );
      }

      setSubject("");
      setMessage("");
      setSuccess(
        `Message sent. We'll reply to ${email.trim() || "your email address"}.`,
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Your message could not be sent. Please try again.",
      );
    } finally {
      setIsSending(false);
    }
  }

  return (
    <PageShell columnClassName="mx-auto max-w-2xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-white">Contact Support</h1>
          <p className="mt-2 text-sm text-slate-400">
            Send us a message and we&apos;ll reply to the email address you
            provide.
          </p>
        </div>
      </header>

      <Card className="p-4 shadow-lg sm:p-6 shadow-slate-950/30">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="support-name"
                className="mb-2 block text-sm font-medium text-slate-300"
              >
                Your Name
              </label>
              <input
                id="support-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                autoComplete="name"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
              />
            </div>

            <div>
              <label
                htmlFor="support-email"
                className="mb-2 block text-sm font-medium text-slate-300"
              >
                Your Email
              </label>
              <input
                id="support-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={254}
                autoComplete="email"
                required
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="support-subject"
              className="mb-2 block text-sm font-medium text-slate-300"
            >
              Subject
            </label>
            <input
              id="support-subject"
              type="text"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={120}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <label
                htmlFor="support-message"
                className="text-sm font-medium text-slate-300"
              >
                Message
              </label>
              <span className="text-xs text-slate-500">
                {message.length}/{MAX_MESSAGE_LENGTH}
              </span>
            </div>
            <textarea
              id="support-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              maxLength={MAX_MESSAGE_LENGTH}
              rows={8}
              required
              className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100 outline-none transition focus:border-amber-400"
            />
          </div>

          {/* Honeypot: visually hidden and left empty by real members. */}
          <div className="hidden" aria-hidden="true">
            <label htmlFor="support-company">Company</label>
            <input
              id="support-company"
              type="text"
              value={company}
              onChange={(event) => setCompany(event.target.value)}
              tabIndex={-1}
              autoComplete="off"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-800 bg-red-950/60 px-4 py-3 text-sm text-red-200"
            >
              {error}
            </div>
          )}

          {success && (
            <div
              role="status"
              className="rounded-xl border border-emerald-800 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200"
            >
              {success}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={isSending}
              className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSending ? "Sending..." : "Send Message"}
            </button>
          </div>

          <p className="text-xs leading-relaxed text-slate-500">
            Include the league name and any relevant details so we can help
            faster.
          </p>
        </form>
      </Card>
    </PageShell>
  );
}
