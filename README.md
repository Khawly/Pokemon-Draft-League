This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The app deploys to Vercel as statically prerendered pages, with Supabase as the
backend. The build needs the public Supabase values at build time, so set the
environment before the first deploy.

### Supabase

1. Copy `.env.example` to `.env.local` and fill in the project values.
2. Apply the migrations in `supabase/migrations` to the hosted project:
   `npm run db:link`, then `npm run db:push`.
3. In Authentication > URL Configuration, set the Site URL to
   `https://www.pokemondraftleague.org` (Vercel redirects the apex to www) and
   add both `https://www.pokemondraftleague.org/**` and
   `https://pokemondraftleague.org/**` to the redirect allow list. Without
   this, confirmation and password-reset emails return to the wrong host.
4. Configure the custom SMTP settings below before inviting members.
5. Copy the project URL, publishable key, and secret key into Vercel.

#### Auth email with Resend

Supabase's built-in mailer only delivers to addresses on your organization's
team and is capped at 2 messages per hour, so real signups and password resets
fail until custom SMTP is configured.

1. In Resend, add `mail.pokemondraftleague.org` as a sending subdomain,
   choose the region closest to your players, and copy the DKIM and SPF records
   it generates into your DNS host. On Cloudflare, leave those records unproxied.
2. Once the domain verifies, add a DMARC record starting with
   `v=DMARC1; p=none;` and tighten the policy later.
3. In Supabase, open Authentication > Emails > SMTP Settings and enter:

   | Setting | Value |
   | --- | --- |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | your Resend API key (`re_...`) |
   | Sender email | `no-reply@mail.pokemondraftleague.org` |
   | Sender name | `Pokémon Draft League` |

4. Save, then raise Authentication > Rate Limits > emails sent above the
   30/hour default if a draft-night signup wave needs more.
5. Send a password reset from the live site to an address that is not on your
   Supabase team and confirm it arrives. Resend's Logs page shows delivery.

### Vercel

Set these environment variables for Production (and Preview if previews should
work):

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public publishable key |
| `SUPABASE_SECRET_KEY` | Server-only service role used by the heartbeat and account deletion |
| `HEARTBEAT_SECRET` | Random string the scheduler sends as a bearer token |

Keep the `DEV_*` values and `NEXT_PUBLIC_DEV_AUTO_LOGIN` out of production; the
dev-login route already refuses to run when `NODE_ENV` is `production`.
`NEXT_PUBLIC_*` values are embedded at build time, so changing projects requires
a redeploy.

### Heartbeat scheduler

Scheduled drafts, auto-picks, and weekly deadlines advance through
`/api/heartbeat`, so an external scheduler has to call it:

- `GET https://www.pokemondraftleague.org/api/heartbeat?task=all` every minute
- `GET https://www.pokemondraftleague.org/api/heartbeat?task=prune` once a day
- Header: `Authorization: Bearer <HEARTBEAT_SECRET>`

Vercel Hobby cron jobs run at most once a day, so use cron-job.org, Supabase
`pg_cron` + `pg_net`, or another scheduler that can send a custom header.

### Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and
`npm run check:static` mirror CI. Run them before deploying.
