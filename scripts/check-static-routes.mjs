/*
 * Fails when an app page stopped being statically prerendered.
 *
 * The app is deliberately hosted as static pages: live league data comes from
 * Supabase in the browser, and the only per-request server work is the proxy and
 * the API routes. A dynamic page route would add a Vercel function invocation to
 * every visit and break that hosting model, so this check makes the policy
 * enforceable instead of aspirational.
 *
 * The one allowed exception is the invite page: its token is only known at
 * request time, so the page shell cannot be prerendered. Everything else must
 * appear in the prerender manifest. Run after `next build`.
 */
import fs from "node:fs";

const manifestPath = ".next/prerender-manifest.json";
const appPathsPath = ".next/app-path-routes-manifest.json";
const allowedDynamicPages = new Set(["/invite/[token]"]);

for (const path of [manifestPath, appPathsPath]) {
  if (!fs.existsSync(path)) {
    console.error(`No ${path}; run "npm run build" first.`);
    process.exit(1);
  }
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const appPaths = JSON.parse(fs.readFileSync(appPathsPath, "utf8"));

const staticRoutes = new Set(Object.keys(manifest.routes ?? {}));
const dynamicRoutes = new Set(Object.keys(manifest.dynamicRoutes ?? {}));

const pageRoutes = Object.entries(appPaths)
  .filter(([key]) => key.endsWith("/page"))
  .map(([, route]) => route);

const unexpected = [
  ...pageRoutes.filter(
    (route) => !staticRoutes.has(route) && !allowedDynamicPages.has(route),
  ),
  ...[...dynamicRoutes].filter((route) => !allowedDynamicPages.has(route)),
];

if (unexpected.length > 0) {
  console.error("Dynamic page routes found; keep pages statically prerendered:");
  for (const route of unexpected) {
    console.error(`  - ${route}`);
  }
  process.exit(1);
}

console.log(
  `Static route check passed: ${staticRoutes.size} static pages, ${allowedDynamicPages.size} allowed dynamic page.`,
);
