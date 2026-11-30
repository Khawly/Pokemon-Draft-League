/*
 * Next.js configuration for the Pokemon Draft League.
 *
 * Security headers are applied to every route: no MIME sniffing, no framing,
 * a same-origin referrer, and the device permissions the app never uses are
 * denied outright.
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
    ];
  },
};

export default nextConfig;