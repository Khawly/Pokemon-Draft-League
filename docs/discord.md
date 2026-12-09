# Discord draft-turn DMs

Members can connect a Discord account in User Settings and get a direct message
when their draft pick clock starts. The site stores the link, queues one message
per turn, and a scheduled Supabase Edge Function delivers it through a Discord
bot.

This feature needs three pieces of Discord/Supabase setup before the Connect
button can complete. The application code is already in the repository.

## How it works

1. **Link** - the settings page starts Supabase's Discord identity link. The
   `/api/discord/connect` route reads the Discord id from the verified auth
   user (never from the request body), asks the bot to open a DM channel, and
   stores the id, username, and channel on the member's profile.
2. **Queue** - a trigger on `seasons.draft_pick_started_at` works out whose pick
   clock just started. If that member is a human with Discord linked and DMs
   enabled, it inserts one row into `discord_dm_outbox`. Test bots and paused
   drafts are skipped, and a pause/resume on the same pick does not duplicate
   the message.
3. **Send** - the `discord-dm` Edge Function runs every minute, claims a batch
   of pending rows (`claim_discord_dms`), and sends one DM per turn. A message
   whose draft has already moved on is discarded rather than sent late.

Delivery attempts are capped at three. A 403 from Discord is treated as
permanent because it means the bot and member do not share a server; the reason
is stored on the profile and shown in User Settings.

## 1. Create the Discord application

1. Open <https://discord.com/developers/applications> and create a new
   application. The name is what members see on the authorization screen.
2. On **OAuth2**, copy the **Client ID** and **Client Secret**.
3. Add this redirect URL exactly:
   `https://<project-ref>.supabase.co/auth/v1/callback`
   For this project that is
   `https://gxycierqhlhrlktovdsa.supabase.co/auth/v1/callback`.
   Supabase always handles the OAuth callback, even when you start the link from
   localhost, so this is the only URL Discord needs.
4. On **Bot**, add a bot and copy its token. No privileged intents or bot
   permissions are required.
5. Invite the bot to the league server with the `bot` scope and no permissions,
   using `https://discord.com/oauth2/authorize?client_id=<client-id>&scope=bot`.
   Members who are not in that server cannot be DM'd by the bot; this is a
   Discord restriction, not a site setting.

## 2. Enable Discord in Supabase

In the Supabase dashboard for the project:

1. **Authentication > Providers > Discord**: enable it and paste the Client ID
   and Client Secret.
2. **Authentication > Settings**: enable **Manual linking**. The link flow uses
   `linkIdentity`, which Supabase refuses while manual linking is off.
3. **Authentication > URL Configuration**: the site URL and redirect allow list
   must include the settings page. The current allow list covers
   `https://www.pokemondraftleague.org/**` and the apex domain. For local
   testing, add `http://localhost:3000/**`.

## 3. Deploy the sender

The function lives at `supabase/functions/discord-dm/index.ts`. It uses the
Supabase URL and service role injected by the Edge Function runtime, plus two
secrets:

| Secret | Purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Bot token from the Discord Developer Portal. |
| `APP_URL` | Public site origin used in the draft-board link, e.g. `https://www.pokemondraftleague.org`. |

Deploy and set the secrets:

```bash
npx supabase functions deploy discord-dm --no-verify-jwt --use-api
npx supabase secrets set DISCORD_BOT_TOKEN=<bot-token> APP_URL=https://www.pokemondraftleague.org --yes
```

`--no-verify-jwt` is used because the cron invocation does not carry a member
JWT. The function is still safe to expose: it only claims queued rows, marks
them before sending, and cannot be used to read or write league data.

The Next.js app also needs `DISCORD_BOT_TOKEN` in its environment (local
`.env.local` and Vercel project settings). It is used only by
`/api/discord/connect` to verify that the bot can DM the member at link time.

## 4. Schedule the sender

In the Supabase dashboard, open **Integrations > Cron** (older projects show it
under **Database > Cron**) and create a job:

- Name: `discord-dm-worker`
- Schedule: `* * * * *` (every minute)
- Action: invoke the `discord-dm` Edge Function

Alternatively, with `pg_cron` and `pg_net` enabled, schedule the same function
from SQL. Replace the project ref with your own:

```sql
select cron.schedule(
  'discord-dm-worker',
  '* * * * *',
  $$
    select net.http_post(
      url := 'https://gxycierqhlhrlktovdsa.supabase.co/functions/v1/discord-dm',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := '{}'::jsonb,
      timeout_milliseconds := 20000
    );
  $$
);
```

## Member experience

In **User Settings**, the **Discord Notifications** card shows one of:

- **Connect Discord** when no account is linked.
- **Connected as @name** with a **DM me when it is my turn to draft** toggle and
  a **Disconnect** button after linking.
- A warning with **Retry connection** when the bot cannot DM the member. The
  usual fix is to join the league Discord server, then press **Retry
  connection** (re-running the bot check without unlinking the account).

DMs are sent only to human members. Test bots and members without a linked
account are skipped. Pausing a draft stops new sends; resuming does not send a
second copy of a message already queued for the same pick.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Discord linking is not enabled on this site yet." | Turn on **Manual linking** in Supabase Auth settings. |
| "Discord sign-in is not enabled on this site yet." | Enable the Discord provider and save its client ID/secret. |
| Link completes, then "The league bot cannot DM you yet." | Invite the bot to the league server and make sure the member is in it. Press **Retry connection**. |
| DMs never arrive but the card says connected | Check the Cron job runs, the function's `DISCORD_BOT_TOKEN` secret is set, and the edge function logs show `sent`. |
| Localhost link returns to the wrong page | Add `http://localhost:3000/**` to the Supabase redirect allow list. |

## Privacy

Linking stores the Discord user id, username, and DM channel id on the member's
profile. Disconnecting clears them, account deletion clears them, and the
outbox is service-role only. The DM content includes the league name, round,
pick number, and a draft-board link; it never includes the member's email.
