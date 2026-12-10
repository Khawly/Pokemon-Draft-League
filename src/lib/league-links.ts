/*
 * Public links to the league's donation page and Discord server.
 *
 * The desktop top navigation shows them as buttons; on phones they move into
 * the settings dropdown. Keeping the URLs here means both surfaces point at the
 * same hosted page and invite.
 */

/**
 * PayPal's hosted Donate page for the league's business account.
 *
 * The hosted-button id is public (it is printed in PayPal's own embed code), so
 * it is kept in source rather than behind an environment variable. Opening the
 * hosted page directly keeps the app free of a third-party script.
 */
export const PAYPAL_DONATE_URL =
  "https://www.paypal.com/ncp/payment/P6VVAFE8P5RWS";

/**
 * Permanent invite to the league's Discord server.
 *
 * Created from the server's general channel with no expiry and no use limit, so
 * either surface can use a plain link without a bot or a third-party script.
 */
export const DISCORD_INVITE_URL = "https://discord.gg/TX34JsNaNJ";
