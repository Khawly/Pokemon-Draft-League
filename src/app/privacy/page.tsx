/*
 * Public privacy policy for the Pokemon Draft League.
 *
 * A statically rendered page that signed-out visitors can read before creating
 * an account. The structure follows the policy at draftleague.net: a short
 * introduction, then plain-language sections for what is collected, who can see
 * it, which providers handle it, and what members can ask us to do.
 *
 * The page identifies the league only by name and support address. It never
 * names the operator or the operator's location.
 */

import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { PageShell } from "@/components/page-shell";

/** Static metadata for the policy route. */
export const metadata: Metadata = {
  title: "Privacy Policy | Pokémon Draft League",
  description:
    "What the Pokémon Draft League collects, why, who else handles it, and what you can ask us to do with it.",
};

/**
 * Address that receives privacy and data-deletion requests.
 *
 * This is the only contact the policy publishes, so it is the one value to
 * change if the league switches to a different mailbox.
 */
const PRIVACY_CONTACT_EMAIL = "pkdlsupport@gmail.com";

/** Date the policy last changed, shown at the top of the page. */
const LAST_UPDATED = "December 1, 2026";

/** A titled block nested under a policy section. */
interface PolicySubsection {
  /** Subheading. */
  title: string;
  /** Body paragraphs, rendered in order. */
  paragraphs?: string[];
  /** Bulleted points. */
  bullets?: string[];
  /** Paragraphs that read better after the bullets. */
  paragraphsAfter?: string[];
}

/** A top-level section of the policy. */
interface PolicySection {
  /** Anchor id used to link directly to the section. */
  id: string;
  /** Section heading. */
  heading: string;
  /** Body paragraphs, rendered before any subsections or bullets. */
  paragraphs?: string[];
  /** Nested blocks, each with its own subheading. */
  subsections?: PolicySubsection[];
  /** Bulleted points, rendered after the subsections. */
  bullets?: string[];
  /** Paragraphs that read better after the bullets. */
  paragraphsAfter?: string[];
}

/** The full policy, in reading order. */
const POLICY_SECTIONS: PolicySection[] = [
  {
    id: "collect",
    heading: "What We Collect And Why",
    subsections: [
      {
        title: "Your Account",
        paragraphs: [
          "When you sign up we ask for a display name, email address and password. Your password is stored only as a one-way hash. We use your email to sign you in and to send verification and password reset emails. We don't send marketing email.",
          "You can also add your Pokémon Showdown username, a name color and a profile image. Your Showdown username lets us match the replays you submit to your team.",
          "Connecting Discord is optional. We store your Discord user id, username and a direct-message channel so the league bot can tell you when your draft pick clock starts. You can turn those messages off or disconnect Discord at any time in User Settings.",
        ],
      },
      {
        title: "Your Leagues And Games",
        paragraphs: [
          "We store what you and your leagues do on Pokémon Draft League: leagues, teams, drafts and pick queues, rosters, trades, free-agent pickups, salary transactions, schedules, availability and time zones, agreed match times, predictions, results, standings, playoffs, honors and badges, and league rules.",
          "When you submit a Pokémon Showdown replay, our server reads the public replay to work out the winner. The replay is already public on Pokémon Showdown, and we keep only the link you gave us, not a private copy of the battle.",
        ],
      },
      {
        title: "Donations",
        paragraphs: [
          "Donations are optional and don't unlock features or change anything in a league. The Donate button goes to PayPal. Your card details go straight to PayPal and never reach our servers. PayPal sends us your name, email address, amount and date so we can thank you and keep basic records.",
        ],
      },
      {
        title: "Your Browser",
        paragraphs: [
          "We keep your sign-in token and a few preferences, like your selected league and season and your time zone, in your browser's local storage and a session cookie. Pokémon Draft League doesn't set cookies for analytics, ads or tracking.",
        ],
      },
      {
        title: "Logs And Email",
        paragraphs: [
          "Like most websites, our servers and hosting providers log requests, including IP address, browser type, the page requested and the time. We use these logs to keep the site secure and to fix problems. If you email us, we keep the conversation so we have it if you write again.",
        ],
      },
    ],
  },
  {
    id: "who-can-see",
    heading: "Who Can See Your Information",
    bullets: [
      "Players in your leagues see your display name, profile image, team, roster, trades, results, schedule availability and Showdown username. They don't see your email address.",
      "League owners and admins can also see the league's settings and member list, and can remove members or edit league data.",
      "Anyone with a league's public image link can see that image. League images are public.",
      "Anyone holding an invite link can see the league it points to and join it.",
      "We don't publish a member directory or public stats pages. League pages are visible only to signed-in members of that league.",
    ],
  },
  {
    id: "providers",
    heading: "Service Providers",
    paragraphs: [
      "These companies help us run Pokémon Draft League. Each handles your information under its own privacy policy.",
    ],
    bullets: [
      "Supabase: authentication, database, file storage and realtime updates (supabase.com/privacy).",
      "Vercel: hosting and request logs (vercel.com/legal/privacy-policy).",
      "PayPal: donations (paypal.com/us/legalhub/privacy-full).",
      "Discord: delivering the optional draft-turn direct messages you ask for (discord.com/privacy).",
      "Pokémon Showdown: reading the public replays you submit (pokemonshowdown.com/privacy).",
    ],
    paragraphsAfter: [
      "Pokémon sprites are bundled with the app, so pages don't contact another site to load them.",
    ],
  },
  {
    id: "sharing",
    heading: "When We Share Information",
    bullets: [
      "With the service providers above, to run the site.",
      "With your leagues, as described above.",
      "When the law requires it, like a valid subpoena or court order. Unless the law stops us, we'll tell you first.",
      "To investigate abuse or to protect the safety of our users or the site.",
      "If Pokémon Draft League changes hands, we'll tell you before your information moves to a new owner or a different privacy policy.",
    ],
  },
  {
    id: "legal-bases",
    heading: "Legal Bases (EU And UK)",
    paragraphs: ["If you're in the EU or the UK, we rely on:"],
    bullets: [
      "Contract: to run your account and your leagues.",
      "Legitimate interests: to keep the site secure, fix problems and improve it.",
      "Consent: for optional profile details you choose to add.",
      "Legal obligation: to keep donation records and answer lawful requests.",
    ],
  },
  {
    id: "rights",
    heading: "Your Rights",
    paragraphs: ["Wherever you live, you can ask us to:"],
    bullets: [
      "Show you the personal information we have about you, and give you a copy.",
      "Correct it.",
      "Delete it.",
      "Stop or limit a use of it, or object to one.",
    ],
    paragraphsAfter: [
      "You can change your display name, profile image, name color, Showdown username, time zone, availability and Discord connection yourself in User Settings. For anything else, including deleting your account, email us from the address on your account. We may need to confirm it's you, and we'll answer within 30 days. You can also complain to your local data protection authority.",
    ],
  },
  {
    id: "retention",
    heading: "How Long We Keep It",
    bullets: [
      "Account and league information: while your account is open.",
      "After you close your account: we remove your display name, avatar, Showdown username, time zone, Discord link and sign-in details from our live systems within 30 days, and our backups roll over on a regular schedule. League records other players rely on, like past results, standings and trades, stay under the team names used at the time; your personal profile details are anonymized.",
      "Logs: only as long as we need them for security and fixing problems.",
      "Donation records: as long as tax and accounting rules require. PayPal keeps its own records under its privacy policy.",
    ],
  },
  {
    id: "security",
    heading: "Security",
    paragraphs: [
      "Pokémon Draft League is served over HTTPS, passwords are stored as one-way hashes, database access is restricted by row-level security, and our database and file storage are encrypted at rest. No system is perfectly secure. If a breach affects your information, we'll tell you as the law requires.",
    ],
  },
  {
    id: "storage",
    heading: "Where Your Information Is Stored",
    paragraphs: [
      "Our hosting and database providers process information in the United States and other countries where they operate. If you use the site from somewhere else, your information is transferred to those locations so we can provide the service you asked for.",
    ],
  },
  {
    id: "children",
    heading: "Children",
    paragraphs: [
      "Pokémon Draft League isn't meant for children under 13, and we don't knowingly collect their information. If you think a child under 13 has an account, email us and we'll delete it.",
    ],
  },
  {
    id: "changes",
    heading: "Changes",
    paragraphs: [
      "We may update this policy. When we make a significant change, we'll update the date at the top and tell account holders on the site or by email.",
    ],
  },
];

/**
 * Renders the privacy policy.
 *
 * @returns The public policy page, readable without an account.
 */
export default function PrivacyPage() {
  return (
    <PageShell columnClassName="mx-auto max-w-3xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="flex items-center gap-3 rounded-xl transition hover:opacity-90"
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

        <Link
          href="/"
          className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800"
        >
          Back to home
        </Link>
      </header>

      <article className="space-y-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl shadow-slate-950/40 sm:p-8">
        <header className="space-y-2 border-b border-slate-800 pb-6">
          <h1 className="text-3xl font-bold text-white sm:text-4xl">
            Privacy Policy
          </h1>
          <p className="text-sm text-slate-400">Last updated: {LAST_UPDATED}</p>
        </header>

        <div className="space-y-3 text-sm leading-relaxed text-slate-300">
          <p>
            This policy explains what information Pokémon Draft League
            (&quot;we&quot;, &quot;us&quot;) collects, why, who else handles it,
            and what you can ask us to do with it. It covers this website only.
            Questions go to{" "}
            <a
              href={`mailto:${PRIVACY_CONTACT_EMAIL}`}
              className="font-medium text-amber-400 underline-offset-4 hover:text-amber-300 hover:underline"
            >
              {PRIVACY_CONTACT_EMAIL}
            </a>
            .
          </p>
          <p>
            We don&apos;t sell your personal information or share it with
            advertisers.
          </p>
        </div>

        {POLICY_SECTIONS.map((section) => (
          <section
            key={section.id}
            aria-labelledby={`${section.id}-heading`}
            className="space-y-3"
          >
            <h2
              id={`${section.id}-heading`}
              className="text-lg font-semibold text-white"
            >
              {section.heading}
            </h2>

            {section.paragraphs?.map((paragraph) => (
              <p
                key={paragraph}
                className="text-sm leading-relaxed text-slate-300"
              >
                {paragraph}
              </p>
            ))}

            {section.subsections?.map((subsection) => (
              <div key={subsection.title} className="space-y-2 pt-1">
                <h3 className="text-sm font-semibold text-slate-100">
                  {subsection.title}
                </h3>

                {subsection.paragraphs?.map((paragraph) => (
                  <p
                    key={paragraph}
                    className="text-sm leading-relaxed text-slate-300"
                  >
                    {paragraph}
                  </p>
                ))}

                {subsection.bullets && (
                  <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-300">
                    {subsection.bullets.map((bullet) => (
                      <li key={bullet}>{bullet}</li>
                    ))}
                  </ul>
                )}

                {subsection.paragraphsAfter?.map((paragraph) => (
                  <p
                    key={paragraph}
                    className="text-sm leading-relaxed text-slate-300"
                  >
                    {paragraph}
                  </p>
                ))}
              </div>
            ))}

            {section.bullets && (
              <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-slate-300">
                {section.bullets.map((bullet) => (
                  <li key={bullet}>{bullet}</li>
                ))}
              </ul>
            )}

            {section.paragraphsAfter?.map((paragraph) => (
              <p
                key={paragraph}
                className="text-sm leading-relaxed text-slate-300"
              >
                {paragraph}
              </p>
            ))}
          </section>
        ))}

        <section aria-labelledby="questions-heading" className="space-y-3">
          <h2
            id="questions-heading"
            className="text-lg font-semibold text-white"
          >
            Questions
          </h2>
          <p className="text-sm leading-relaxed text-slate-300">
            Email{" "}
            <a
              href={`mailto:${PRIVACY_CONTACT_EMAIL}`}
              className="font-medium text-amber-400 underline-offset-4 hover:text-amber-300 hover:underline"
            >
              {PRIVACY_CONTACT_EMAIL}
            </a>
            .
          </p>
        </section>

        <footer className="border-t border-slate-800 pt-4 text-xs text-slate-500">
          Adapted from the{" "}
          <a
            href="https://github.com/basecamp/policies"
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 hover:text-slate-300 hover:underline"
          >
            Basecamp open-source policies
          </a>{" "}
          (
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 hover:text-slate-300 hover:underline"
          >
            CC BY 4.0
          </a>
          ).
        </footer>
      </article>
    </PageShell>
  );
}
