/*
 * Next.js configuration for the Pokemon Draft League.
 *
 * Security headers are applied to every route: no MIME sniffing, no framing,
 * a same-origin referrer, the device permissions the app never uses are denied
 * outright, HTTPS is pinned with HSTS, and a CSP limits scripts, styles, images,
 * and connections.
 *
 * The CSP uses `'unsafe-inline'` for scripts because the app is statically
 * prerendered: Next's bootstrap scripts would need a per-request nonce, and a
 * nonce requires dynamic rendering. The policy still blocks third-party scripts,
 * objects, framing, form posts, and connections outside the app, Supabase, and
 * the Turnstile challenge frame.
 *
 * Long-lived cache headers cover the hand-maintained assets in `public/`.
 * `/_next/static` is already immutable through its hashed filenames; the sprite
 * and badge files are stable generated assets, so they get a 30-day browser
 * cache with a day of stale-while-revalidate. The images folder can be replaced
 * in place, so it gets a shorter week.
 */
import type { NextConfig } from "next";

/*
 * Build the CSP from the configured Supabase project so Realtime, PostgREST,
 * and Storage stay reachable without opening the policy to every host. CI
 * builds without the env fall back to the Supabase wildcard.
 */
const configuredSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
let supabaseOrigin = "https://*.supabase.co";
let supabaseSocketOrigin = "wss://*.supabase.co";

try {
  const url = new URL(configuredSupabaseUrl);
  supabaseOrigin = url.origin;
  supabaseSocketOrigin = `wss://${url.host}`;
} catch {
  // Keep the wildcard fallbacks when the env is absent.
}

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "manifest-src 'self'",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Turnstile renders its challenge in a Cloudflare-hosted iframe.
  "frame-src https://challenges.cloudflare.com",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com${
    process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""
  }`,
  `img-src 'self' data: blob: ${supabaseOrigin}`,
  `connect-src 'self' ${supabaseOrigin} ${supabaseSocketOrigin} https://challenges.cloudflare.com`,
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactCompiler: true,
  /*
   * Every image in the app is a small static asset served from `public/` with a
   * long cache header, so Vercel's optimizer saves little while each width,
   * quality, and format variant counts against the Hobby transformation quota.
   * Serving originals project-wide means `/_next/image` is never called, even
   * if a future component forgets `unoptimized`.
   */
  images: { unoptimized: true },
  /*
   * Phones on the local network load the dev server from the PC's LAN address,
   * which Next treats as a different origin from localhost.
   */
  allowedDevOrigins: ["192.168.0.*", "192.168.1.*"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy,
          },
        ],
      },
      /*
       * The service worker must be revalidated so a new version is picked up
       * promptly; everything it caches is handled inside the worker.
       */
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
        ],
      },
      /*
       * The sprite, trainer, and badge filenames are stable, so a month of
       * freshness plus stale-while-revalidate removes almost all repeat requests
       * without pinning an updated image forever.
       */
      {
        source: "/sprites/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/trainers/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/badges/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      /*
       * Logos and concept art are occasionally replaced under the same name, so
       * they get a week rather than a month.
       */
      {
        source: "/images/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800, stale-while-revalidate=86400",
          },
        ],
      },
    ];
  },
};

export default nextConfig;