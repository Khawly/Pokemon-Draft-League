/*
 * Auth smoke test for the Pokemon Draft League.
 *
 * Starts the production server and checks the parts of the auth boundary that
 * can be verified without a database: the security headers, the anonymous
 * rejection on the replay route, the dev-login route staying off in a
 * production build, and the proxy leaving normal pages and 404s alone.
 *
 * Run `npm run build` first, then `npm run smoke:auth`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT ?? 3311);
const BASE = `http://127.0.0.1:${PORT}`;
const NEXT_BIN = path.join(
  process.cwd(),
  "node_modules",
  "next",
  "dist",
  "bin",
  "next",
);
const REQUEST_TIMEOUT_MS = 10_000;

const failures = [];
let server = null;

/** Records a check result. */
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }

  failures.push(name);
  const message = `${name}${detail ? ` (${detail})` : ""}`;
  console.log(`  FAIL  ${message}`);
  // Surface the specific check in the Actions run, not just the exit code.
  console.log(`::error title=Auth smoke test::${message}`);
}

/** Waits for the server to answer, or throws when it exits first. */
async function waitForServer(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (server.exitCode != null) {
      throw new Error(`the server exited with code ${server.exitCode}`);
    }

    try {
      const response = await fetch(`${BASE}/`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 200) {
        return;
      }
    } catch {
      // Not listening yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`the server did not answer on ${BASE}`);
}

/** Stops the server and any render workers it started. */
function stopServer() {
  if (!server || server.exitCode != null) {
    return;
  }

  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    server.kill("SIGTERM");
  }
}

if (!existsSync(NEXT_BIN)) {
  console.error("Next.js is not installed. Run npm install first.");
  process.exit(1);
}

if (!existsSync(path.join(process.cwd(), ".next", "BUILD_ID"))) {
  console.error("No production build found. Run npm run build first.");
  process.exit(1);
}

console.log(`Auth smoke test on ${BASE}`);

server = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(PORT)], {
  env: { ...process.env, NODE_ENV: "production" },
  stdio: ["ignore", "pipe", "pipe"],
});

let serverOutput = "";
server.stdout.on("data", (chunk) => {
  serverOutput += chunk;
});
server.stderr.on("data", (chunk) => {
  serverOutput += chunk;
});

try {
  await waitForServer();

  const home = await fetch(`${BASE}/`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check("home page renders", home.status === 200, `status ${home.status}`);

  const headers = [
    ["x-content-type-options", "nosniff"],
    ["x-frame-options", "SAMEORIGIN"],
    ["referrer-policy", "strict-origin-when-cross-origin"],
  ];
  for (const [name, expected] of headers) {
    check(
      `${name} header`,
      home.headers.get(name) === expected,
      home.headers.get(name) ?? "missing",
    );
  }
  check(
    "permissions policy",
    (home.headers.get("permissions-policy") ?? "").includes("camera=()"),
    home.headers.get("permissions-policy") ?? "missing",
  );
  check(
    "framework header hidden",
    !home.headers.has("x-powered-by"),
    home.headers.get("x-powered-by") ?? "",
  );
  check(
    "anonymous requests gain no session cookie",
    (home.headers.getSetCookie?.() ?? []).length === 0,
    (home.headers.getSetCookie?.() ?? []).join(", "),
  );

  // A malformed session cookie must pass through the proxy rather than fail it.
  const malformedCookie = await fetch(`${BASE}/`, {
    headers: { cookie: "sb-localhost-auth-token=garbage" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check(
    "a malformed session cookie does not break pages",
    malformedCookie.status === 200,
    `status ${malformedCookie.status}`,
  );

  // A client-rendered page must still be served rather than redirected by the
  // proxy; sign-in handling stays in the app shell.
  const dashboard = await fetch(`${BASE}/dashboard`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check(
    "pages still render for the shell",
    dashboard.status === 200,
    `status ${dashboard.status}`,
  );

  const replayPost = (body, headers) =>
    fetch(`${BASE}/api/replay/summary`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  const anonymous = await replayPost("{}");
  check(
    "anonymous replay read is rejected",
    anonymous.status === 401,
    `status ${anonymous.status}`,
  );

  const malformed = await replayPost("{");
  check(
    "body is not parsed before auth",
    malformed.status === 401,
    `status ${malformed.status}`,
  );

  const forged = await replayPost("{}", {
    cookie: "sb-invalid-project-auth-token=forged",
  });
  check(
    "forged session cookie is rejected",
    forged.status === 401,
    `status ${forged.status}`,
  );

  const devLogin = await fetch(`${BASE}/api/auth/dev-login`, {
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check(
    "dev login is off in production",
    devLogin.status === 404,
    `status ${devLogin.status}`,
  );

  const missing = await fetch(`${BASE}/definitely-not-a-route`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check(
    "unknown routes still 404",
    missing.status === 404,
    `status ${missing.status}`,
  );
  const missingBody = await missing.text();
  check(
    "custom 404 renders",
    missingBody.toLowerCase().includes("page not found"),
    "404 heading missing",
  );

  const robots = await fetch(`${BASE}/robots.txt`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  check(
    "crawlers are disallowed",
    robots.status === 200 && (await robots.text()).includes("Disallow: /"),
    `status ${robots.status}`,
  );
} catch (error) {
  failures.push(error.message);
  console.error(`\n${error.message}\n`);
  if (serverOutput.trim()) {
    console.error(serverOutput.trim());
  }
} finally {
  stopServer();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}

console.log("\nAll auth smoke checks passed.");
