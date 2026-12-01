/*
 * Next.js configuration for the Pokemon Draft League.
 *
 * Security headers are applied to every route: no MIME sniffing, no framing,
 * a same-origin referrer, and the device permissions the app never uses are
 * denied outright.
 *
 * Long-lived cache headers cover the hand-maintained assets in `public/`.
 * `/_next/static` is already immutable through its hashed filenames; the sprite
 * and badge files are stable generated assets, so they get a 30-day browser
 * cache with a day of stale-while-revalidate. The images folder can be replaced
 * in place, so it gets a shorter week.
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactCompiler: true,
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