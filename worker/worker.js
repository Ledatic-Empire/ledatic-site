// ─── Security ────────────────────────────────────────────────────────────────

const CSP = [
  "default-src 'self'",
  // 'unsafe-inline' is load-bearing for the plasma viewers (mobile.html,
  // live4k.html, holo.html) — they ship their entire poll/render loop as
  // an inline <script> per page, intentionally so each viewer is
  // self-contained and cacheable independently. Without this, iOS Safari
  // (and any strict-CSP browser) silently blocks the inline script — page
  // renders the static HUD but pulse/step/rho stay on `…` placeholders
  // forever and no /entropy/* fetch ever fires. Earned 2026-05-02 from
  // an iPhone test of /mobile.html that black-screened with no console
  // signal anywhere on the page. Migration to per-script SHA-256 hashes
  // is a future tightening, not a now-fix.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://static.cloudflareinsights.com",
  // Inline styles are load-bearing on site2030 (animation-delay, per-page page-style blocks).
  // Google Fonts are pulled from fonts.googleapis.com.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://pub-e9d7c87d3a1b43bea50d3bd0d8ba9ffb.r2.dev",
  "connect-src 'self' https://cloudflareinsights.com https://liveplasma.ledatic.org",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const SECURITY_HEADERS = {
  "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "content-security-policy": CSP,
};

function sec(headers) {
  return { ...SECURITY_HEADERS, ...headers };
}

// ─── Deny list ───────────────────────────────────────────────────────────────

// Any KV key whose raw value must never be exposed via a public URL.
// Colon-namespaced keys (client:*, reports:*, session:*, entropy:* internals)
// are denied by pattern. Everything else is enumerated.
const DENY_EXACT = new Set([
  // Internal data with no dedicated /data/ handler
  "intakes",
  "snapshot",          // written via /api/update; public read route retired 2026-06-10
  "devlog",            // written via /api/update; public read route retired 2026-06-10
  "_test_ping",
  // Dead-page orphans from older site incarnations
  "agent.html",
  "demo.html",
  "pipeline.html",
  "tls",
  "tls/main.css",
  "assets/app.js",
  "assets/index-De4AavCV.js",
  "css/style.css",
  "js/main.js",
  // NOTE: "playground" and "playground.html" used to be denied here as
  // dead-page orphans from a 2024 site incarnation. v0 playground (2026-05-13)
  // re-uses the slug for the live editor + /api/playground/compile route.
]);

// The retired Lakes demo's pages, app assets and order ring (2026-10-19).
const LAKES_KEY = /^(portcall|greatlakes|vessel)/;

function isPrivateKey(key) {
  return key.includes(":") || DENY_EXACT.has(key) || LAKES_KEY.test(key);
}

// ─── MIME + cache ────────────────────────────────────────────────────────────

const MIME = {
  html: "text/html; charset=utf-8",
  htm:  "text/html; charset=utf-8",
  css:  "text/css; charset=utf-8",
  js:   "application/javascript; charset=utf-8",
  mjs:  "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml:  "application/xml; charset=utf-8",
  xsl:  "text/xsl; charset=utf-8",
  txt:  "text/plain; charset=utf-8",
  py:   "text/plain; charset=utf-8",
  sha256: "text/plain; charset=utf-8",
  svg:  "image/svg+xml",
  png:  "image/png",
  jpg:  "image/jpeg",
  jpeg: "image/jpeg",
  gif:  "image/gif",
  webp: "image/webp",
  ico:  "image/x-icon",
  woff: "font/woff",
  woff2:"font/woff2",
  ttf:  "font/ttf",
  wasm: "application/wasm",
  pck:  "application/octet-stream",
  frag: "text/plain; charset=utf-8",
  glsl: "text/plain; charset=utf-8",
  sh:   "text/x-shellscript; charset=utf-8",
  pem:  "application/x-pem-file",
  // Generic binary blobs — recording frames, packed-float arrays, etc.
  // MUST live in BINARY_EXT below or KV.get() decodes as text and the
  // bytes get UTF-8-mangled (every non-ASCII byte → U+FFFD, 3 bytes).
  // A 393 KB binary frame bloats to ~675 KB on the wire, unreadable.
  // Earned 2026-05-02 on the ot-stable recording deploy.
  bin:  "application/octet-stream",
  // /aliens content types — pursue mirror surface.
  pdf:  "application/pdf",
  csv:  "text/csv; charset=utf-8",
  jsonl: "application/jsonl",
  // DVIDS-hosted video records get inline-playable MIME so the browser
  // streams them instead of force-downloading.
  mp4:  "video/mp4",
  mov:  "video/quicktime",
  m4v:  "video/x-m4v",
  webm: "video/webm",
};

const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico",
  "woff", "woff2", "ttf",
  "wasm",
  "pck",
  "bin",
  "pdf",
  "mp4", "mov", "m4v", "webm",
]);

const LONG_CACHE_EXT = new Set([
  "css", "js", "mjs", "json", "xml", "xsl", "txt", "svg",
  "woff", "woff2", "ttf",
  "png", "jpg", "jpeg", "gif", "webp", "ico",
  "wasm",
  "pck",
  "frag", "glsl",
  "bin",
  "pdf",
]);

function extOf(key) {
  const slash = key.lastIndexOf("/");
  const dot = key.lastIndexOf(".");
  if (dot < 0 || dot < slash) return "";
  return key.slice(dot + 1).toLowerCase();
}

function notFound() {
  return new Response("Not Found", {
    status: 404,
    headers: sec({
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=60",
    }),
  });
}

// Branded 404 for page-shaped URLs — an honest empty state instead of the
// old homepage fallback, which 200'd every unknown path and lied to both
// humans and crawlers about what exists. Inline + dependency-free so it
// renders even if KV is unreachable.
function notFoundPage() {
  const html = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>404 — Ledatic</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { background: #0a0a0a; color: #33ff33; font-family: 'Courier New', monospace;
    min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  .box { text-align: center; padding: 24px; }
  .code { font-size: 2.2em; font-weight: bold; letter-spacing: 4px;
    text-shadow: 0 0 12px rgba(51,255,51,0.35); }
  .msg { color: #1a8a1a; margin-top: 12px; font-size: 0.9em; }
  a { color: #33ff33; }
</style></head><body>
<div class="box">
  <div class="code">&gt; 404</div>
  <div class="msg">no such page on this server.</div>
  <div class="msg"><a href="/">return home</a></div>
</div></body></html>`;
  return new Response(html, {
    status: 404,
    headers: sec({
      "content-type": MIME.html,
      "cache-control": "public, max-age=60",
    }),
  });
}

// ── Playground per-IP rate limiter ───────────────────────────────────
// KV-backed token bucket (Session C, 2026-05-13). Replaces the
// per-isolate Map limiter that under-counted across isolates — CF
// load-balances POSTs to multiple isolates so a 10/min cap could
// effectively become Nx10/min when traffic spread out. Now globally
// honest: the bucket lives in LEDATIC_KV under
//   pg:rl:<ip>:<minute_bucket>
// where minute_bucket = floor(now_ms / 60000). KV TTL is 70 s so a
// fresh bucket auto-expires shortly after its window closes; no
// cleanup pass needed.
//
// Function signature + return shape preserved (true=allow, false=deny)
// so the call site doesn't have to change beyond awaiting it.
//
// Failure mode: if KV.get/put throws (e.g. KV namespace 5xx), we
// FAIL OPEN — return true. Rationale: a flaky KV must not take down
// the playground; the upstream compile_server's 5 s wall-time cap is
// the real DoS backstop, and Worker isolate-affinity still soaks up
// most repeat traffic. We log to console.warn so the metrics endpoint
// can surface it later.
const PG_RL_RATE   = 10;           // requests per window
const PG_RL_WINDOW_MS = 60 * 1000; // 60 s
const PG_RL_TTL    = 70;           // KV TTL seconds (must be > window/1000)

// /api/tios/match budget. KV writes measured 640 to 930 a day over
// 2026-10-12..18 against the 1,000 cap, so TIOS gets a hard daily ceiling,
// and the per-IP throttle costs no write (in-isolate memory, best-effort).
const TIOS_DAILY_CAP = 25;   // KV writes (= recorded matches) per UTC day
const TIOS_RECENT = 200;     // records kept in tios/war_agg for the harvest
const TIOS_IP_PER_MIN = 2;   // posts per IP per minute, per isolate
// Native builds of c4997bb (2026-07-15), hosted as GitHub Release assets.
const TIOS_DIST_BASE = "https://github.com/Ledatic-Empire/tios-releases/releases/download/v-c4997bb";
const TIOS_DIST_FILES = new Set(["tios_macos.zip", "tios_windows.zip", "tios_linux.zip"]);
const _tiosHits = new Map();
function tiosIsolateAllow(ip) {
  const minute = Math.floor(Date.now() / 60000);
  const h = _tiosHits.get(ip);
  if (!h || h.m !== minute) { _tiosHits.set(ip, { m: minute, n: 1 }); return true; }
  if (_tiosHits.size > 5000) _tiosHits.clear();
  return ++h.n <= TIOS_IP_PER_MIN;
}

async function playgroundRateLimit(ip, env) {
  // Defensive: missing env binding (e.g. local wrangler dev without KV) =>
  // fail open with a clear console mark so the metrics path can detect.
  if (!env || !env.LEDATIC_KV) {
    console.warn("pg-ratelimit: LEDATIC_KV missing, failing open");
    return true;
  }
  const minuteBucket = Math.floor(Date.now() / PG_RL_WINDOW_MS);
  const key = `pg:rl:${ip}:${minuteBucket}`;
  try {
    const raw = await env.LEDATIC_KV.get(key);
    const count = raw ? parseInt(raw, 10) || 0 : 0;
    if (count >= PG_RL_RATE) {
      return false;
    }
    // Increment + write back. Race window: two concurrent requests can
    // both read N and both write N+1 (we lose one count). At v0 traffic
    // levels this under-rejects by at most 1 per IP per minute — strictly
    // looser than intent, never tighter, which is the correct safety
    // direction for a public playground.
    await env.LEDATIC_KV.put(key, String(count + 1), { expirationTtl: PG_RL_TTL });
    return true;
  } catch (e) {
    console.warn(`pg-ratelimit: KV error (${e && e.message || e}), failing open`);
    return true;
  }
}

// ── Playground metrics (KV-backed, best-effort) ─────────────────────
// Spec/standalone copy: worker/playground_metrics.js. Inlined here
// because the deployed Worker is a single-file ESM upload. Keep both
// in sync if you change either.
const PGM_COUNTERS_KEY = "pgm:counters";
const PGM_TIMING_KEY   = "pgm:timing:build_ms";
const PGM_REJECT_KEY   = "pgm:rejections";
const PGM_LAST_KEY     = "pgm:last";
const PGM_TIMING_CAP   = 256;
const PGM_REJECT_CAP   = 10;
const PGM_COUNTER_NAMES = [
  "total_compiles", "ok_compiles", "sanitize_rejected", "compile_error",
  "http_error", "timeout", "rate_limited", "upstream_unreachable",
];
async function pgMetricsInc(env, name) {
  if (!env || !env.LEDATIC_KV) return;
  if (!PGM_COUNTER_NAMES.includes(name)) return;
  try {
    const raw = await env.LEDATIC_KV.get(PGM_COUNTERS_KEY);
    const c = raw ? JSON.parse(raw) : {};
    c[name] = (c[name] || 0) + 1;
    await env.LEDATIC_KV.put(PGM_COUNTERS_KEY, JSON.stringify(c));
  } catch (_) {}
}
async function pgMetricsRecordBuildMs(env, ms) {
  if (!env || !env.LEDATIC_KV) return;
  if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return;
  try {
    const raw = await env.LEDATIC_KV.get(PGM_TIMING_KEY);
    const t = raw ? JSON.parse(raw) : { samples: [], total: 0 };
    t.samples.push(ms | 0);
    if (t.samples.length > PGM_TIMING_CAP) t.samples = t.samples.slice(-PGM_TIMING_CAP);
    t.total = (t.total || 0) + 1;
    await env.LEDATIC_KV.put(PGM_TIMING_KEY, JSON.stringify(t));
  } catch (_) {}
}
async function pgMetricsRecordRejection(env, reason) {
  if (!env || !env.LEDATIC_KV) return;
  if (typeof reason !== "string" || reason.length === 0) return;
  const key = reason.slice(0, 80);
  try {
    const raw = await env.LEDATIC_KV.get(PGM_REJECT_KEY);
    const r = raw ? JSON.parse(raw) : {};
    r[key] = (r[key] || 0) + 1;
    const entries = Object.entries(r).sort((a, b) => b[1] - a[1]).slice(0, PGM_REJECT_CAP);
    await env.LEDATIC_KV.put(PGM_REJECT_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (_) {}
}
function pgmPercentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}
async function pgMetricsRead(env) {
  if (!env || !env.LEDATIC_KV) return { error: "no KV binding" };
  const [cRaw, tRaw, rRaw, lRaw] = await Promise.all([
    env.LEDATIC_KV.get(PGM_COUNTERS_KEY),
    env.LEDATIC_KV.get(PGM_TIMING_KEY),
    env.LEDATIC_KV.get(PGM_REJECT_KEY),
    env.LEDATIC_KV.get(PGM_LAST_KEY),
  ]);
  const counters = cRaw ? JSON.parse(cRaw) : {};
  for (const n of PGM_COUNTER_NAMES) if (counters[n] === undefined) counters[n] = 0;
  const timing = tRaw ? JSON.parse(tRaw) : { samples: [], total: 0 };
  const sorted = [...(timing.samples || [])].sort((a, b) => a - b);
  return {
    schema_version: 1,
    counters,
    build_ms: {
      samples_in_window: sorted.length,
      total_observed: timing.total || 0,
      p50_ms: pgmPercentile(sorted, 50),
      p95_ms: pgmPercentile(sorted, 95),
      p99_ms: pgmPercentile(sorted, 99),
      min_ms: sorted[0] || 0,
      max_ms: sorted[sorted.length - 1] || 0,
    },
    top_rejections: rRaw ? JSON.parse(rRaw) : {},
    last: lRaw ? JSON.parse(lRaw) : null,
    note: "best-effort; KV last-writer-wins under concurrency",
  };
}

async function serveFromKV(key, env) {
  const ext = extOf(key);
  const isBin = BINARY_EXT.has(ext);
  const val = isBin
    ? await env.LEDATIC_KV.get(key, "arrayBuffer")
    : await env.LEDATIC_KV.get(key);
  if (val === null || val === undefined) return null;
  // An extension we do not know is text, never a page: HTML here would run
  // any script stored under that key (CSP allows inline script).
  const mime = MIME[ext] || MIME.txt;
  const cache = LONG_CACHE_EXT.has(ext)
    ? "public, max-age=3600, s-maxage=3600"
    : "public, max-age=300, s-maxage=300";
  return new Response(val, {
    headers: sec({
      "content-type": mime,
      "cache-control": cache,
    }),
  });
}

// ─── reports.ledatic.org helpers ─────────────────────────────────────────────

const SESSION_TTL = 86400 * 30; // 30 days

// TODO(security): unsalted single SHA-256. Migrating to salted PBKDF2 via
// crypto.subtle.deriveBits would invalidate every client.password_hash already
// stored in KV (provisioned via /api/update create_client), so it must ship as
// a coordinated re-hash/rotation of stored client records — not a drive-by
// edit here. Brute-force exposure is mitigated by the login rate limit below.
async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Login brute-force guard — KV-counted POST /login attempts per IP.
// 10 attempts per 15-minute window; KV TTL handles cleanup. Colon-namespaced
// key is auto-denied from public KV reads. Fails OPEN on KV errors (same
// rationale as the playground limiter: a flaky KV must not lock out clients).
const LOGIN_RL_MAX = 10;
const LOGIN_RL_WINDOW_MS = 15 * 60 * 1000;
async function loginRateLimited(request, env) {
  try {
    const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";
    const bucket = Math.floor(Date.now() / LOGIN_RL_WINDOW_MS);
    const key = `reports:rl:${ip}:${bucket}`;
    const n = parseInt((await env.LEDATIC_KV.get(key)) || "0", 10);
    if (n >= LOGIN_RL_MAX) return true;
    await env.LEDATIC_KV.put(key, String(n + 1), { expirationTtl: 16 * 60 });
    return false;
  } catch (_) {
    return false; // fail open
  }
}

async function createSession(clientId, env) {
  const token = crypto.randomUUID();
  await env.LEDATIC_KV.put(`session:${token}`, clientId, { expirationTtl: SESSION_TTL });
  return token;
}

async function getSession(request, env) {
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/lr_session=([^;]+)/);
  if (!match) return null;
  return await env.LEDATIC_KV.get(`session:${match[1]}`);
}

function setCookie(token, host) {
  const secure = host.includes("ledatic.org") ? "; Secure" : "";
  return `lr_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}${secure}`;
}

function clearCookie(host) {
  const secure = host.includes("ledatic.org") ? "; Secure" : "";
  return `lr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

async function getClient(clientId, env) {
  return await env.LEDATIC_KV.get(`client:${clientId}`, { type: "json" });
}

async function getClientReports(clientId, env) {
  return (await env.LEDATIC_KV.get(`reports:${clientId}`, { type: "json" })) || [];
}

function loginPage(error) {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ledatic Reports</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { background: #0a0a0a; color: #e2e8f0; font-family: 'Courier New', monospace;
    min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  .login { width: 100%; max-width: 380px; padding: 24px; }
  .brand { color: #33ff33; font-size: 1.4em; font-weight: bold; letter-spacing: 2px;
    text-shadow: 0 0 10px rgba(51,255,51,0.3); margin-bottom: 4px; text-align: center; }
  .sub { color: #1a8a1a; font-size: 0.8em; margin-bottom: 32px; text-align: center; }
  label { display: block; color: #1a8a1a; font-size: 0.75em; letter-spacing: 2px;
    text-transform: uppercase; margin-bottom: 6px; margin-top: 16px; }
  input { width: 100%; background: #111; border: 1px solid #1a3a1a; color: #e2e8f0;
    font-family: inherit; font-size: 1em; padding: 10px 12px; outline: none; }
  input:focus { border-color: #33ff33; }
  button { width: 100%; background: #33ff3322; border: 1px solid #33ff3344; color: #33ff33;
    font-family: inherit; font-size: 0.9em; padding: 10px; margin-top: 24px; cursor: pointer;
    letter-spacing: 1px; text-transform: uppercase; font-weight: bold; }
  button:hover { background: #33ff3333; }
  .err { color: #ff3333; font-size: 0.8em; margin-top: 12px; text-align: center; }
</style></head><body>
<div class="login">
  <div class="brand">&gt; LEDATIC REPORTS</div>
  <div class="sub">client portal</div>
  <form method="POST" action="/login">
    <label>Client ID</label>
    <input type="text" name="client_id" autocomplete="username" required autofocus>
    <label>Password</label>
    <input type="password" name="password" autocomplete="current-password" required>
    <button type="submit">Log In</button>
    ${error ? `<div class="err">${error}</div>` : ""}
  </form>
</div></body></html>`;
}

function dashboardPage(client, reports) {
  const byVertical = {};
  for (const r of reports) {
    if (!byVertical[r.vertical]) byVertical[r.vertical] = [];
    byVertical[r.vertical].push(r);
  }
  const verticalCards = Object.entries(byVertical).sort(([a],[b]) => a.localeCompare(b)).map(([vertical, rpts]) => {
    const niceName = vertical.replace(/_/g, " ");
    const fileLinks = rpts.sort((a,b) => (b.uploaded||"").localeCompare(a.uploaded||"")).map(r => {
      const sz = r.size > 1048576 ? (r.size/1048576).toFixed(1)+" MB" : Math.round(r.size/1024)+" KB";
      const date = r.uploaded ? r.uploaded.slice(0,10) : "";
      return `<div class="rpt"><a href="/dl/${encodeURIComponent(r.r2_key)}" target="_blank">${r.name}</a><span class="meta">${sz} &middot; ${date}</span></div>`;
    }).join("");
    return `<div class="vertical"><div class="v-header"><span class="v-name">${niceName}</span><span class="v-count">${rpts.length} report${rpts.length!==1?"s":""}</span></div>${fileLinks}</div>`;
  }).join("");
  const totalReports = reports.length;
  const totalVerticals = Object.keys(byVertical).length;
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Ledatic Reports — ${client.name}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { background: #0a0a0a; color: #e2e8f0; font-family: 'Courier New', monospace;
    min-height: 100vh; padding: 40px 24px; max-width: 760px; margin: 0 auto; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 32px; }
  .brand { color: #33ff33; font-size: 1.4em; font-weight: bold; letter-spacing: 2px;
    text-shadow: 0 0 10px rgba(51,255,51,0.3); margin-bottom: 4px; }
  .sub { color: #1a8a1a; font-size: 0.8em; }
  .logout { color: #333; font-size: 0.75em; text-decoration: none; padding: 4px 12px;
    border: 1px solid #222; }
  .logout:hover { color: #666; border-color: #444; }
  .section-title { color: #33ff33; font-size: 0.7em; letter-spacing: 3px;
    text-transform: uppercase; margin-bottom: 12px; padding-bottom: 8px;
    border-bottom: 1px solid #1a3a1a; }
  .vertical { border: 1px solid #1a2a1a; padding: 16px 20px; margin-bottom: 8px;
    border-radius: 6px; }
  .vertical:hover { border-color: #33ff3344; }
  .v-header { display: flex; justify-content: space-between; align-items: center;
    margin-bottom: 10px; }
  .v-name { font-weight: bold; font-size: 1em; }
  .v-count { font-size: 0.7em; color: #666; }
  .rpt { padding: 4px 0; font-size: 0.8em; display: flex; justify-content: space-between;
    align-items: center; }
  .rpt a { color: #33ff33; text-decoration: none; }
  .rpt a:hover { text-decoration: underline; }
  .rpt .meta { color: #1a6a1a; font-size: 0.85em; }
  .stats { margin-top: 32px; padding-top: 16px; border-top: 1px solid #1a2a1a;
    display: flex; gap: 32px; font-size: 0.8em; color: #1a8a1a; }
  .stats .num { color: #33ff33; font-weight: bold; }
  .empty { color: #333; font-size: 0.85em; padding: 40px 0; text-align: center; }
</style></head><body>
<div class="top">
  <div>
    <div class="brand">&gt; LEDATIC REPORTS</div>
    <div class="sub">${client.name}</div>
  </div>
  <a href="/logout" class="logout">log out</a>
</div>
<div class="section-title">Your Reports</div>
${verticalCards || '<div class="empty">No reports yet. They will appear here as they are generated.</div>'}
<div class="stats">
  <div><span class="num">${totalVerticals}</span> verticals</div>
  <div><span class="num">${totalReports}</span> reports</div>
  <div><span class="num">$0</span> per report</div>
</div>
</body></html>`;
}

// ─── reports.ledatic.org handler ─────────────────────────────────────────────

// Public access switch. false = portal archived (410 + honest page); all
// portal code below is preserved and the /api/update ingestion endpoint
// stays live, so flipping this back fully restores the product.
const REPORTS_PUBLIC = false;

function reportsArchivedPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>archived — ledatic</title>
<style>body{background:#050805;color:#7dff9a;font:16px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:34rem;padding:2rem;text-align:center}
h1{font-size:1.1rem;letter-spacing:.12em;font-weight:600}
p{color:#4eae68}a{color:#7dff9a}</style></head><body><main>
<h1>// REPORT PORTAL — ARCHIVED</h1>
<p>This client portal completed its engagement and has been archived
from public view. The reports, their attestations, and the software
that produced them are preserved intact.</p>
<p><a href="https://ledatic.org/">ledatic.org</a></p>
</main></body></html>`;
}

async function handleReports(request, env, pathname) {
  const method = request.method;
  const host = request.headers.get("Host") || "";

  if (pathname === "/" || pathname === "/login") {
    if (method === "GET") {
      const clientId = await getSession(request, env);
      if (clientId) return Response.redirect(new URL("/dashboard", request.url).href, 302);
      return new Response(loginPage(), { headers: sec({ "content-type": MIME.html }) });
    }
    if (method === "POST") {
      if (await loginRateLimited(request, env)) {
        return new Response(loginPage("Too many attempts — try again in a few minutes"), {
          status: 429, headers: sec({ "content-type": MIME.html, "retry-after": "900" }),
        });
      }
      const form = await request.formData();
      const clientId = (form.get("client_id") || "").trim().toLowerCase();
      const password = form.get("password") || "";
      const client = await getClient(clientId, env);
      if (!client) {
        return new Response(loginPage("Invalid client ID or password"), {
          status: 401, headers: sec({ "content-type": MIME.html }),
        });
      }
      const hash = await hashPassword(password);
      if (hash !== client.password_hash) {
        return new Response(loginPage("Invalid client ID or password"), {
          status: 401, headers: sec({ "content-type": MIME.html }),
        });
      }
      const token = await createSession(clientId, env);
      return new Response(null, {
        status: 302,
        headers: sec({ "location": "/dashboard", "set-cookie": setCookie(token, host) }),
      });
    }
  }

  if (pathname === "/logout") {
    return new Response(null, {
      status: 302,
      headers: sec({ "location": "/", "set-cookie": clearCookie(host) }),
    });
  }

  // Authed-only below
  const clientId = await getSession(request, env);
  if (!clientId) return Response.redirect(new URL("/", request.url).href, 302);
  const client = await getClient(clientId, env);
  if (!client) {
    return new Response(null, {
      status: 302,
      headers: sec({ "location": "/", "set-cookie": clearCookie(host) }),
    });
  }

  if (pathname === "/dashboard") {
    const reports = await getClientReports(clientId, env);
    return new Response(dashboardPage(client, reports), { headers: sec({ "content-type": MIME.html }) });
  }

  if (pathname.startsWith("/dl/")) {
    const r2Key = decodeURIComponent(pathname.slice(4));
    if (!r2Key.startsWith(clientId + "/")) {
      return new Response("Forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
    }
    const obj = await env.REPORTS_R2.get(r2Key);
    if (!obj) return notFound();
    const filename = r2Key.split("/").pop();
    return new Response(obj.body, {
      headers: sec({
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${filename}"`,
        "cache-control": "private, max-age=3600",
      }),
    });
  }

  return notFound();
}

// ─── Internal API (Bearer-authed, shared across hosts) ───────────────────────
// Token lives in the env.API_BEARER secret binding (deploy_worker.sh reads it
// from ~/.ledatic/api/bearer_token and uploads as secret_text).

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: sec({ "content-type": "application/json" }),
  });
}

// ─── Verifiability SDK witness counter-signer (WebCrypto Ed25519) ────────────
// Backs POST /attest/witness. The pubkey is public and pinned in the SDK
// verifier (rail repo: tools/verify_sdk/sdk.rail); only the 32-byte seed is
// secret, held as the SDK_WITNESS_KEY env binding — a DEDICATED key, not
// the fleet witness key, so a CF-secret leak is contained to this product.
// Verified byte-identical to the Rail reference signer
// (tools/verify_sdk/witness_sign.rail) over RFC 8032, so prod is a drop-in
// for the selftest's offline oracle.
const SDK_WITNESS_PUBKEY = "45ad2e2d671eab439f1e201b9b52bc40803c3f09fd2553d1e751e4a9afe768a7";
const SDK_WITNESS_PK_FP  = SDK_WITNESS_PUBKEY.slice(0, 16);
// PKCS8 DER header for an Ed25519 private key: SEQUENCE(version=0,
// AlgorithmId(1.3.101.112), OCTET STRING(OCTET STRING(seed))). Fixed 16 bytes,
// then the raw 32-byte seed — the standard way to feed a seed to WebCrypto.
const ED25519_PKCS8_PREFIX = new Uint8Array([0x30,0x2e,0x02,0x01,0x00,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x04,0x22,0x04,0x20]);
function sdkHexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
function sdkBytesToHex(bytes) {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

// Constant-time compare of two equal-length hex strings — no early exit, so
// signature verification leaks no timing signal about how many chars matched.
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ─── Dataset delivery (R2-gated downloads) ───────────────────────────────────
// Each data SKU maps to an R2 object under the REPORTS_R2 bucket. A purchase
// (or admin grant) mints a random, time-limited, download-capped token in KV;
// GET /data/download/<token> streams the object. No public bucket, no S3 creds.
// 2026-07-25: automated delivery went OFF when R2 was retired (free-tier pivot).
// 2026-10-29 (the agent stall, docs/plans/2026-10-29-agent-stall.md step 3): the
// pairs tarball (805 KB, sha256 cebed0a4...) lives in KV as `deliverable:pairs`
// and is served from there, so a pairs sale needs no human. The corpus (2.45 GB)
// stays offline: streaming it through a Free zone is what CF's ToS §2.8
// prohibits, and KV caps a value at 25 MB. A pack with `online: false` mints no
// token, so the claim endpoint keeps saying "delivery by email within 24h",
// which is true; the stall_watch job on the Mini rings on every sale.
const DATA_DELIVERABLES = {
  pairs: {
    online: true,
    kv_key: "deliverable:pairs",
    r2_key: "data-deliverables/rail-verified-pairs-v2.tar.gz",
    filename: "rail-verified-pairs-v2.tar.gz",
    size_bytes: 805232,
    sha256: "cebed0a4072df5116812b024e7818aeb3eaa1a5334b7882c3c8e59dd7a967fff",
  },
  corpus: {
    online: false,
    kv_key: null,
    r2_key: "data-deliverables/attested-text-corpus-v2.tar.gz",
    filename: "attested-text-corpus-v2.tar.gz",
    size_bytes: 2449467895,
    sha256: "36a799c793d3c055f92e741445539710e48a92542f07acba13799bdc6d373bb1",
  },
};

async function mintDownloadToken(env, pack, ref) {
  const meta = DATA_DELIVERABLES[pack];
  if (!meta) return null;
  // No live origin → no token. A null here makes the claim endpoint report
  // "delivery by email within 24h", which is true, instead of handing the
  // buyer a download URL that 404s.
  if (!meta.online) return null;
  const token = sdkBytesToHex(crypto.getRandomValues(new Uint8Array(24)));
  const now = Math.floor(Date.now() / 1000);
  const grant = {
    pack, kv_key: meta.kv_key || null, r2_key: meta.r2_key, filename: meta.filename, sha256: meta.sha256,
    created_at: now, expires_at: now + 30 * 24 * 3600, max: 25, used: 0, ref,
  };
  // KV TTL as a backstop to the explicit expiry check.
  await env.LEDATIC_KV.put(`dl:${token}`, JSON.stringify(grant), { expirationTtl: 30 * 24 * 3600 });
  return token;
}

// ─── x402: agents buy the stall's goods with USDC (agent stall step 5, 2026-10-29) ─
// GET /x402/<slug> without a payment header answers 402 with a PAYMENT-REQUIRED
// header (x402 v2, base64 JSON; the same JSON is the body). With a
// PAYMENT-SIGNATURE header (v1 X-PAYMENT is read but refused) the Worker asks the
// facilitator to verify, then settle, the signed USDC authorization; on a settled
// transfer it mints a download grant and returns a receipt signed by the stall's
// Ed25519 key (X402_GRANT_KEY binding; public half at /x402/key).
// X402_MODE binding: "off" (503, buy by card); "sepolia" (Base Sepolia test USDC
// through the public x402.org facilitator; delivers the FREE SAMPLE, never the
// paid file, so testnet coins buy nothing real); "mainnet" (Base USDC through
// Coinbase's CDP facilitator, which needs CDP_API_KEY_ID + CDP_API_KEY_SECRET;
// delivers the paid file). The nonce of every authorization is kept 7 days so a
// replayed header answers 409 before the facilitator is asked. Plan:
// docs/plans/2026-10-29-agent-stall.md; local gate: node tests/x402_harness.mjs.
const X402_PAY_TO = "0x64b9ee0EC9bE1dcC7d39Afa37AA75CCACd32eFD7";   // key: ~/.ledatic/stall/base_wallet.json
const X402_NETWORKS = {
  mainnet: { id: "eip155:8453", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", eip712: { name: "USD Coin", version: "2" },
             facilitator: "https://api.cdp.coinbase.com/platform/v2/x402",
             cdpHost: "api.cdp.coinbase.com", cdpPath: "/platform/v2/x402" },
  sepolia: { id: "eip155:84532", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", eip712: { name: "USDC", version: "2" },
             facilitator: "https://x402.org/facilitator" },
};
const X402_PRODUCTS = {
  "rail-verified-pairs-v2": {
    pack: "pairs", usd: 199, buy: "https://buy.stripe.com/6oU28j5cBbsDaoC3lN0Fi03",
    description: "Rail Verified-Pairs Corpus v2: 52,243 compiler-verified pairs (tar.gz, 805,232 bytes)",
    sample: "https://ledatic.org/data/rail-verified-pairs-v2-sample200.jsonl",
  },
  "attested-text-corpus-v2": {
    pack: "corpus", usd: 499, buy: "https://buy.stripe.com/fZudR17kJ54f1S64pR0Fi04",
    description: "Attested Text Corpus v2 (2.45 GB)", sample: null,
  },
  // Look inside: one USDC buys the public 200-pair sample through the paid path,
  // with the same signed receipt a $199 buyer gets. It exists so an agent (and we)
  // can exercise the whole flow, 402 to receipt, for a dollar. The file itself is
  // free at the sample URL; the receipt is what is bought.
  "rail-verified-pairs-v2-look-inside": {
    pack: "pairs", usd: 1, buy: null, lookInside: true,
    description: "Look inside Rail Verified-Pairs v2 for 1 USDC: the public 200-pair sample (37,173 bytes JSONL) delivered through the paid path with a signed Ed25519 receipt (verifiable offline against /x402/key). The full file, 52,243 compiler-verified Rail pairs (805,232 bytes tar.gz), is the same flow at https://ledatic.org/x402/rail-verified-pairs-v2 for 199 USDC.",
    sample: "https://ledatic.org/data/rail-verified-pairs-v2-sample200.jsonl",
    sampleSha256: "79f5265567f075617163f57d050073b6b687ef897980919daf51ea15c52e6e64",
  },
  // Bound draws (2026-11-27, plan docs/plans/2026-11-27-draw-pack.md): one USDC buys a pack of 100
  // draws, spent one at a time at /x402/draw. What is bought is the pack token; the receipt's sha256
  // is the token's.
  "bound-draws-100": {
    pack: null, usd: 1, buy: null, draws: 100, sample: null,
    // under 500 characters: the CDP facilitator refused the payment payload with the first, 514-character text (2026-11-27)
    description: "100 bound random draws for 1 USDC (a cent a draw). A draw is 32 bytes fixed by your bind value, the public beacon pulse current when served, and Ledatic's Ed25519 receipt key; neither side chooses it and it checks offline against /x402/key. Spend at /x402/draw?token=<pack token>&bind=<hex>. Not a secret: do not use a draw as a key.",
  },
};
const X402_TIMEOUT = 300;
const X402_DRAW_HELP = "buy a pack at https://ledatic.org/x402/bound-draws-100 (x402 v2, 1 USDC for 100 draws), then GET /x402/draw?token=<pack token>&bind=<up to 64 bytes of hex>";

function x402B64(obj) {
  const b = new TextEncoder().encode(JSON.stringify(obj));
  let s = ""; for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}
function x402UnB64(str) {
  try {
    const bin = atob(String(str).trim());
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(b));
  } catch { return null; }
}
function x402B64Url(bytes) {
  let s = ""; for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function x402PrivateKey(seedHex, extractable = false) {
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + 32);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(sdkHexToBytes(seedHex), ED25519_PKCS8_PREFIX.length);
  return crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, extractable, ["sign"]);
}
async function x402PubHex(env) {
  const jwk = await crypto.subtle.exportKey("jwk", await x402PrivateKey(env.X402_GRANT_KEY.trim(), true));
  const bin = atob(jwk.x.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - jwk.x.length % 4) % 4));
  return sdkBytesToHex(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
// Coinbase CDP bearer: an EdDSA JWT over {sub: key id, iss: "cdp", aud: ["cdp_service"],
// nbf, exp: +120 s, uri: "POST host/path"}; header carries kid and a random nonce.
async function x402CdpJwt(env, method, net, suffix) {
  const kid = (env.CDP_API_KEY_ID || "").trim();
  const secret = (env.CDP_API_KEY_SECRET || "").trim();
  if (!kid || !secret) return null;
  let seed;
  if (/^[0-9a-f]{64}$/i.test(secret)) seed = sdkHexToBytes(secret);
  else seed = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0)).slice(0, 32);   // CDP keys: base64(seed || pub)
  const now = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const header = x402B64Url(enc.encode(JSON.stringify({
    alg: "EdDSA", typ: "JWT", kid, nonce: sdkBytesToHex(crypto.getRandomValues(new Uint8Array(16))) })));
  const claims = x402B64Url(enc.encode(JSON.stringify({
    sub: kid, iss: "cdp", aud: ["cdp_service"], nbf: now, exp: now + 120,
    uri: `${method} ${net.cdpHost}${net.cdpPath}${suffix}` })));
  const key = await x402PrivateKey(sdkBytesToHex(seed));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(`${header}.${claims}`)));
  return `${header}.${claims}.${x402B64Url(sig)}`;
}
async function x402Facilitator(env, net, suffix, body) {
  const headers = { "content-type": "application/json" };
  if (net.cdpHost) {
    const jwt = await x402CdpJwt(env, "POST", net, suffix);
    if (!jwt) return { error: "settlement not configured: the Worker holds no CDP API key" };
    headers.authorization = `Bearer ${jwt}`;
  }
  let resp;
  try {
    resp = await fetch(net.facilitator + suffix, {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch (e) { return { error: `facilitator unreachable: ${e.message}` }; }
  let data; try { data = await resp.json(); } catch { data = {}; }
  // CDP answers a declined verify with HTTP 400 and a full verdict body
  // ({isValid: false, invalidReason, invalidMessage}); that is a decision about the
  // payment, not a facilitator failure, so it flows back to the buyer as a 402.
  if (!resp.ok && data && (data.isValid === false || data.success === false)) return data;
  if (!resp.ok) return { error: `facilitator ${suffix} answered ${resp.status}`, detail: data };
  // EXTENSION-RESPONSES: base64 JSON keyed by extension; bazaar.status says whether
  // the facilitator took the discovery declaration (success, processing, rejected).
  const ext = resp.headers.get("extension-responses");
  if (ext) data.extensionResponses = x402UnB64(ext) || ext;
  return data;
}
// The Bazaar discovery declaration (Coinbase's x402 catalog). The CDP facilitator
// indexes a resource only after a settled payment whose 402 carried this block;
// without it, validate says "no bazaar discovery extension found" (2026-10-29).
// Shape copied from the SDK's declare_discovery_extension for a GET with no input.
function x402BazaarExtension(slug, prod) {
  const example = prod.draws ? {
    receipt: {
      product: slug, amount: String(prod.usd * 1000000), asset: X402_NETWORKS.mainnet.usdc, network: X402_NETWORKS.mainnet.id,
      pay_to: X402_PAY_TO, delivered: `${prod.draws} bound draws: GET the download_url with &bind=<your hex> once a draw`,
      download_url: "https://ledatic.org/x402/draw?token=<64 hex, the pack token>",
    },
    draw: { draw_hex: "<64 hex>", index: 0, remaining: prod.draws - 1, bind: "<your hex>", pulse_id: 10735748,
            verify: "draw_hex is the sha256 of the signature bytes; the signature is ed25519 over the utf-8 bytes of canonical_sha256; public key at /x402/key" },
    verify: "ed25519: signature over the utf-8 bytes of canonical_sha256, public key at /x402/key",
  } : {
    receipt: {
      product: slug, sha256: prod.lookInside ? prod.sampleSha256 : DATA_DELIVERABLES[prod.pack].sha256,
      amount: String(prod.usd * 1000000), asset: X402_NETWORKS.mainnet.usdc, network: X402_NETWORKS.mainnet.id,
      payer: "0x7874DD28b9b4751E267B48D13172247cE55beE49",
      transaction: "0x981b58e02c164365bf8f48daf5126f0e44f06b5ef41c705996dddb47aefe01e0", pay_to: X402_PAY_TO,
      delivered: prod.lookInside ? "look inside: the public 200-pair sample, receipted; the full file is https://ledatic.org/x402/rail-verified-pairs-v2 (199 USDC)"
        : "the paid file (30-day link, 25 downloads)",
      download_url: prod.lookInside ? prod.sample : "https://ledatic.org/data/download/7f3a9c1e2b5d4a6f8e0c1b2a3d4e5f60",
      beacon_pulse: 9522259, issued_at: "2026-10-29T19:19:04.963Z",
    },
    canonical_sha256: "4592040c9413c403e112f0f073f0eb6976e188e3c649968f180b8c6b3fa70cc7",
    signature: "50bb37a327fbe82e1d8866fe5ed8dcf5f9c70644e552676b0855b8f7a672fdb9544f0dbca14666bcbad47f86fc9dc3d8b3d0b844ff14281f9396f61df5377304",
    public_key_hex: "abe6541ed50705b183d6d88caea0c17cc03e752a0951ce5af8acd5cca88c2939",
    verify: "ed25519: signature over the utf-8 bytes of canonical_sha256, public key at /x402/key",
  };
  return {
    info: { input: { type: "http", method: "GET" }, output: { type: "json", example } },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", required: ["input"],
      properties: {
        input: { type: "object", required: ["type", "method"], additionalProperties: false,
          properties: { type: { type: "string", const: "http" }, method: { type: "string", enum: ["GET", "HEAD", "DELETE"] } } },
        output: { type: "object", required: ["type"], properties: { type: { type: "string" }, example: { type: "object" } } },
      },
    },
  };
}
// The payment terms of one product in one mode, or null when the route would not
// answer 402 for it. handleX402 builds its challenge from this and so does the
// discovery file at /.well-known/x402, so the published price cannot drift from
// the live one.
function x402Requirements(mode, prod) {
  const net = X402_NETWORKS[mode];
  if (!net) return null;
  const meta = prod.draws ? { online: true } : DATA_DELIVERABLES[prod.pack];
  if (mode === "mainnet" && !meta.online) return null;
  if (mode === "sepolia" && !prod.sample && !prod.draws) return null;
  return {
    scheme: "exact", network: net.id, amount: String(prod.usd * 1000000), asset: net.usdc, payTo: X402_PAY_TO,
    maxTimeoutSeconds: X402_TIMEOUT, extra: net.eip712,   // the token's EIP-712 domain, read from name() and version() on chain
  };
}
// GET /.well-known/x402: the discovery file crawlers read (x402scan's shape, also
// read by SealKeeper, which listed the stall on its own; 2026-12-05). One entry per
// product that answers 402 now, each with the terms of its live challenge.
// ownershipProofs is empty: a proof is an EIP-191 signature of "https://ledatic.org"
// by the pay-to wallet's key, and signing with that key is the owner's call.
function handleX402Discovery(env) {
  const mode = (env.X402_MODE || "off").trim();
  const resources = [];
  for (const [slug, prod] of Object.entries(X402_PRODUCTS)) {
    const r = x402Requirements(mode, prod);
    if (!r) continue;
    resources.push({ url: `https://ledatic.org/x402/${slug}`, method: "GET", description: prod.description,
      accepts: [{ scheme: r.scheme, network: r.network, asset: r.asset, amount: r.amount, payTo: r.payTo }] });
  }
  return jsonResponse({ version: 1, resources, ownershipProofs: [],
    instructions: "x402 v2. GET a resource url for its PAYMENT-REQUIRED challenge; receipts verify offline against https://ledatic.org/x402/key. Catalog: https://ledatic.org/data/catalog.json" }, 200);
}
async function handleX402(request, env, url, pathname) {
  const mode = (env.X402_MODE || "off").trim();
  if (pathname === "/x402/key") {
    if (!env.X402_GRANT_KEY) return jsonResponse({ error: "no receipt key bound" }, 503);
    return jsonResponse({ algorithm: "ed25519", public_key_hex: await x402PubHex(env),
      message: "the utf-8 bytes of canonical_sha256 (sha256 hex of the receipt JSON with sorted keys, no spaces)" }, 200);
  }
  if (pathname === "/x402/draw") return x402Draw(env, url);
  const slug = pathname.slice("/x402/".length).replace(/\/+$/, "");
  const prod = X402_PRODUCTS[slug];
  if (!prod) return jsonResponse({ error: "unknown product", catalog: "https://ledatic.org/data/catalog.json" }, 404);
  const meta = prod.draws ? { online: true, sha256: null } : DATA_DELIVERABLES[prod.pack];
  if (mode !== "sepolia" && mode !== "mainnet") {
    return jsonResponse({ error: "x402 is not enabled on this product yet", buy_url: prod.buy,
      note: "card checkout works today; see the catalog's x402.status" }, 503);
  }
  if (mode === "mainnet" && !meta.online) {
    return jsonResponse({ error: "not delivered over x402 yet (2.45 GB; card checkout, then email within 24 h)", buy_url: prod.buy }, 503);
  }
  if (mode === "sepolia" && !prod.sample && !prod.draws) {
    return jsonResponse({ error: "no testnet sample for this product" }, 503);
  }
  const net = X402_NETWORKS[mode];
  const requirements = x402Requirements(mode, prod);
  const resource = {
    url: `https://ledatic.org/x402/${slug}`,
    description: prod.description + (mode === "sepolia" ? " (TESTNET: pays test USDC, receives the free sample plus a signed receipt)" : ""),
    mimeType: "application/json",
    iconUrl: "https://ledatic.org/og.png",
  };
  const extensions = { bazaar: x402BazaarExtension(slug, prod) };
  const required = { x402Version: 2, resource, accepts: [requirements], extensions };
  const deny = (error, status = 402) => new Response(JSON.stringify({ ...required, error }), {
    status, headers: sec({ "content-type": "application/json", "payment-required": x402B64({ ...required, error }), "cache-control": "no-store" }),
  });
  const header = request.headers.get("payment-signature") || request.headers.get("x-payment") || "";
  if (!header) return deny("payment required");
  const payload = x402UnB64(header);
  if (!payload || payload.x402Version !== 2) return deny("x402 v2 payload required (PAYMENT-SIGNATURE: base64 JSON with x402Version 2)");
  const acc = payload.accepted || {};
  const okAmount = /^\d+$/.test(String(acc.amount || "")) && BigInt(acc.amount) >= BigInt(requirements.amount);
  if (acc.scheme !== "exact" || acc.network !== net.id || String(acc.asset || "").toLowerCase() !== net.usdc.toLowerCase()
      || String(acc.payTo || "").toLowerCase() !== X402_PAY_TO.toLowerCase() || !okAmount) {
    return deny("accepted requirements do not match this resource");
  }
  const auth = (payload.payload || {}).authorization || {};
  const nonce = String(auth.nonce || "");
  if (!/^0x[0-9a-fA-F]{64}$/.test(nonce)) return deny("malformed authorization nonce");
  if (await env.LEDATIC_KV.get(`x402nonce:${nonce}`)) return jsonResponse({ error: "this payment authorization was already used" }, 409);
  // Indexing needs the declaration and the resource on the settle call too; a client
  // that did not echo them from the 402 gets ours (the SDK clients do echo them).
  if (!payload.resource) payload.resource = resource;
  if (!payload.extensions || !payload.extensions.bazaar) payload.extensions = { ...(payload.extensions || {}), ...extensions };
  const body = { x402Version: 2, paymentPayload: payload, paymentRequirements: requirements };
  const v = await x402Facilitator(env, net, "/verify", body);
  if (v.error) return jsonResponse({ error: v.error, detail: v.detail || null }, 503);
  if (!v.isValid) return deny(`payment not valid: ${v.invalidReason || "unknown"}`);
  await env.LEDATIC_KV.put(`x402nonce:${nonce}`, "1", { expirationTtl: 7 * 86400 });
  const s = await x402Facilitator(env, net, "/settle", body);
  if (s.error) return jsonResponse({ error: s.error, detail: s.detail || null }, 503);
  if (!s.success) return deny(`settlement failed: ${s.errorReason || "unknown"}`);
  let downloadUrl, delivered, packSha = null;
  if (prod.draws) {
    const token = sdkBytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    packSha = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
    await env.LEDATIC_KV.put(`drawpack:${token}`, JSON.stringify({ size: prod.draws, remaining: prod.draws,
      transaction: s.transaction, mode, created_at: Math.floor(Date.now() / 1000) }));
    downloadUrl = `https://ledatic.org/x402/draw?token=${token}`;
    delivered = `${prod.draws} bound draws${mode === "sepolia" ? " (TESTNET pack)" : ""}: GET the download_url with &bind=<your hex> once a draw`;
  } else if (mode === "mainnet" && !prod.lookInside) {
    const token = await mintDownloadToken(env, prod.pack, `x402:${s.transaction}`);
    downloadUrl = `https://ledatic.org/data/download/${token}`;
    delivered = "the paid file (30-day link, 25 downloads)";
  } else if (prod.lookInside) {
    downloadUrl = prod.sample;
    delivered = "look inside: the public 200-pair sample, receipted; the full file is https://ledatic.org/x402/rail-verified-pairs-v2 (199 USDC)";
  } else {
    downloadUrl = prod.sample;
    delivered = "testnet: the free sample";
  }
  const deliveredSha = prod.draws ? packSha : prod.lookInside ? prod.sampleSha256 : meta.sha256;
  let pulse = null;
  try {
    // The beacon origin directly: a Worker cannot fetch its own zone's routes.
    const p = await fetch("https://beacon.ledatic.org/pulse", { signal: AbortSignal.timeout(3000) });
    const j = await p.json();
    pulse = j.pulse_id ?? j.id ?? j.pulse ?? null;
  } catch { pulse = null; }
  const receipt = {
    product: slug, sha256: deliveredSha, amount: requirements.amount, asset: net.usdc, network: net.id,
    payer: s.payer || v.payer || null, transaction: s.transaction, pay_to: X402_PAY_TO, delivered,
    download_url: downloadUrl, beacon_pulse: pulse, issued_at: new Date().toISOString(),
  };
  const canonical = JSON.stringify(receipt, Object.keys(receipt).sort());
  const digest = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical))));
  const signature = await sdkWitnessSign(env.X402_GRANT_KEY.trim(), digest);
  const sale = { receipt, signature, created_at: Math.floor(Date.now() / 1000), mode,
    extension_responses: s.extensionResponses || null };
  await env.LEDATIC_KV.put(`x402sale:${s.transaction}`, JSON.stringify(sale));
  try {
    const log = JSON.parse((await env.LEDATIC_KV.get("x402sales:log")) || "[]");
    log.push({ transaction: s.transaction, product: slug, amount: requirements.amount, payer: receipt.payer,
               network: net.id, created_at: sale.created_at, mode });
    await env.LEDATIC_KV.put("x402sales:log", JSON.stringify(log.slice(-500)));
  } catch { /* best-effort ledger */ }
  return new Response(JSON.stringify({
    receipt, canonical_sha256: digest, signature, public_key_hex: await x402PubHex(env),
    verify: "ed25519: signature over the utf-8 bytes of canonical_sha256, public key at /x402/key",
    facilitator_extensions: s.extensionResponses || null,
  }), { status: 200, headers: sec({ "content-type": "application/json", "cache-control": "no-store",
    "payment-response": x402B64({ success: true, transaction: s.transaction, network: net.id, payer: receipt.payer }) }) });
}
// GET /x402/draw?token=<pack token>&bind=<hex>: one bound draw from a paid pack. The draw is fixed by
// the caller's bind, the beacon pulse current when it is served and this Worker's receipt key: the
// Ed25519 signature (RFC 8032, no randomness of its own) over the canonical record, hashed. The pack
// is counted down in KV after the pulse is read and the draw is signed, so a failed draw costs nothing.
// KV is eventually consistent: two draws on one token in the same instant can share an index.
async function x402Draw(env, url) {
  if (!env.X402_GRANT_KEY) return jsonResponse({ error: "no receipt key bound" }, 503);
  const token = (url.searchParams.get("token") || "").trim();
  const bind = (url.searchParams.get("bind") || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) return jsonResponse({ error: "a pack token is required", how: X402_DRAW_HELP }, 403);
  if (!/^([0-9a-f]{2}){0,64}$/.test(bind)) return jsonResponse({ error: "bind must be hex, at most 64 bytes" }, 400);
  const raw = await env.LEDATIC_KV.get(`drawpack:${token}`);
  if (!raw) return jsonResponse({ error: "unknown pack token", how: X402_DRAW_HELP }, 404);
  const pack = JSON.parse(raw);
  if (!(pack.remaining > 0)) return jsonResponse({ error: "this pack is spent", how: X402_DRAW_HELP }, 410);
  let pulse = null;
  try {
    const p = await fetch("https://beacon.ledatic.org/pulse", { signal: AbortSignal.timeout(3000) });
    const j = await p.json();
    if (Number.isInteger(j.pulse_id) && /^[0-9a-f]{64}$/.test(j.value_hex || "")) pulse = j;
  } catch { pulse = null; }
  if (!pulse) return jsonResponse({ error: "the beacon did not answer; the draw was not taken, try again" }, 503);
  const tokenSha = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
  const record = { v: 1, pack_sha256: tokenSha, index: pack.size - pack.remaining, bind,
                   pulse_id: pulse.pulse_id, pulse_value_hex: pulse.value_hex };
  const canonical = JSON.stringify(record, Object.keys(record).sort());
  const digest = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical))));
  const signature = await sdkWitnessSign(env.X402_GRANT_KEY.trim(), digest);
  const draw = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", sdkHexToBytes(signature))));
  pack.remaining -= 1;
  await env.LEDATIC_KV.put(`drawpack:${token}`, JSON.stringify(pack));
  return new Response(JSON.stringify({
    draw_hex: draw, record, canonical_sha256: digest, signature, public_key_hex: await x402PubHex(env),
    remaining: pack.remaining, pulse_timestamp_utc: pulse.timestamp_utc || null,
    verify: "record is JSON with sorted keys and no spaces; canonical_sha256 is its sha256 hex; signature is ed25519 over the utf-8 bytes of canonical_sha256 (key at /x402/key); draw_hex is the sha256 of the 64 signature bytes; the pulse is public at https://ledatic.org/entropy",
  }), { status: 200, headers: sec({ "content-type": "application/json", "cache-control": "no-store" }) });
}
async function sdkWitnessSign(seedHex, msg) {
  const seed = sdkHexToBytes(seedHex);
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + 32);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(msg));
  return sdkBytesToHex(new Uint8Array(sig));
}

// ─── fleet0 witness receipts: verified before they are stored (2026-10-18) ───
// PUT /witness/fleet0/latest used to persist anything that carried the shared
// token, and /entropy re-checked the signature only in each visitor's browser.
// Now the Worker checks it first and refuses a receipt that does not verify,
// so a bad signer is turned away at the door instead of served to strangers.
// The witness signs the exact bytes `${pulse_id}|${value_hex}|${witnessed_at}`
// (it does not sign prev_hex). Key: attest/fleet0.pub.pem in this repo, the
// file served at /attest/fleet0.pub.pem, base64 DER SPKI below; its fingerprint
// (first 16 hex of SHA-256 of the DER) is cac5f21a70564aeb, re-derived at
// first use so a mangled constant fails loud instead of rejecting every PUT.
const FLEET0_SPKI_B64 = "MCowBQYDK2VwAyEABYCyN+fTbPuRA0BKpSmWhzW+auY1IXiOo99C4cmXBQI=";
const FLEET0_PK_FP = "cac5f21a70564aeb";
let fleet0KeyPromise = null;
function fleet0VerifyKey() {
  if (!fleet0KeyPromise) {
    fleet0KeyPromise = (async () => {
      const der = Uint8Array.from(atob(FLEET0_SPKI_B64), (c) => c.charCodeAt(0));
      const fp = sdkBytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", der))).slice(0, 16);
      if (fp !== FLEET0_PK_FP) throw new Error(`embedded fleet0 key has fingerprint ${fp}, expected ${FLEET0_PK_FP}`);
      return crypto.subtle.importKey("spki", der, { name: "Ed25519" }, false, ["verify"]);
    })();
    fleet0KeyPromise.catch(() => { fleet0KeyPromise = null; });   // retry next request
  }
  return fleet0KeyPromise;
}
// null when the receipt verifies, else the reason it does not. Throws only
// when the key itself cannot be loaded (the caller answers 503, not 400).
async function fleet0ReceiptProblem(rec) {
  if (!rec || typeof rec !== "object") return "receipt is not a JSON object";
  const { pulse_id, value_hex, witnessed_at, sig } = rec;
  if (pulse_id === undefined || value_hex === undefined || witnessed_at === undefined) {
    return "receipt lacks pulse_id, value_hex or witnessed_at";
  }
  if (typeof sig !== "string" || !sig) return "receipt has no sig";
  let sigBytes;
  try { sigBytes = Uint8Array.from(atob(sig), (c) => c.charCodeAt(0)); }
  catch { return "sig is not base64"; }
  if (sigBytes.length !== 64) return `sig is ${sigBytes.length} bytes, an Ed25519 signature is 64`;
  const key = await fleet0VerifyKey();
  let ok = false;
  try {
    ok = await crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes,
      new TextEncoder().encode(`${pulse_id}|${value_hex}|${witnessed_at}`));
  } catch { ok = false; }
  if (ok) return null;
  const named = rec.pk_fp && rec.pk_fp !== FLEET0_PK_FP ? ` (the receipt names pk_fp ${String(rec.pk_fp).slice(0, 32)})` : "";
  return `Ed25519 signature over pulse_id|value_hex|witnessed_at does not verify against the fleet0 key ${FLEET0_PK_FP}${named}`;
}

async function handleAPI(request, env) {
  if (!env.API_BEARER || request.headers.get("Authorization") !== `Bearer ${env.API_BEARER}`) {
    return new Response("Unauthorized", { status: 401, headers: sec({ "content-type": "text/plain" }) });
  }

  const body = await request.json();

  if (body.type === "devlog") {
    const today = body.date || new Date().toISOString().slice(0, 10);
    const tagList = Array.isArray(body.tags) ? body.tags : (body.tags || "").split(",").map(t => t.trim()).filter(Boolean);
    const entries = await env.LEDATIC_KV.get("devlog", { type: "json" }) || [];
    entries.unshift({ date: today, title: body.title, body: body.entry_body, tags: tagList });
    await env.LEDATIC_KV.put("devlog", JSON.stringify(entries.slice(0, 20)));
    return jsonResponse({ ok: true });
  }

  if (body.type === "snapshot") {
    const cur = await env.LEDATIC_KV.get("snapshot", { type: "json" }) || {};
    const updated = Object.assign({}, cur, {
      updated: new Date().toISOString().slice(0, 10),
      stats: Object.assign({}, cur.stats, body.stats || {}),
      services: Object.assign({}, cur.services, body.services || {}),
    });
    await env.LEDATIC_KV.put("snapshot", JSON.stringify(updated));
    return jsonResponse({ ok: true });
  }

  if (body.type === "focus") {
    const cur = await env.LEDATIC_KV.get("snapshot", { type: "json" }) || {};
    cur.focus = { big_picture: body.big_picture, next_up: body.next_up, set_at: body.set_at };
    await env.LEDATIC_KV.put("snapshot", JSON.stringify(cur));
    return jsonResponse({ ok: true });
  }

  if (body.type === "oversight_status") {
    const cur = await env.LEDATIC_KV.get("snapshot", { type: "json" }) || {};
    cur.oversight_status = { tuning: body.tuning, regime: body.regime, this_week: body.this_week || [], updated_at: body.updated_at };
    await env.LEDATIC_KV.put("snapshot", JSON.stringify(cur));
    return jsonResponse({ ok: true });
  }

  if (body.type === "report_meta") {
    const { client_id, vertical, report } = body;
    if (!client_id || !report) return jsonResponse({ error: "Missing fields" }, 400);
    const key = `reports:${client_id}`;
    const existing = await env.LEDATIC_KV.get(key, { type: "json" }) || [];
    existing.unshift({ ...report, vertical });
    await env.LEDATIC_KV.put(key, JSON.stringify(existing));
    return jsonResponse({ ok: true, count: existing.length });
  }

  if (body.type === "create_client") {
    const { client_id, name, password } = body;
    if (!client_id || !name || !password) return jsonResponse({ error: "Missing fields" }, 400);
    const hash = await hashPassword(password);
    const client = {
      id: client_id,
      name: name,
      password_hash: hash,
      created: new Date().toISOString(),
      preferences: {},
    };
    await env.LEDATIC_KV.put(`client:${client_id}`, JSON.stringify(client));
    return jsonResponse({ ok: true, client_id });
  }

  if (body.type === "update_client_prefs") {
    const { client_id, preferences } = body;
    if (!client_id) return jsonResponse({ error: "Missing client_id" }, 400);
    const client = await env.LEDATIC_KV.get(`client:${client_id}`, { type: "json" });
    if (!client) return jsonResponse({ error: "Client not found" }, 404);
    client.preferences = Object.assign({}, client.preferences, preferences);
    await env.LEDATIC_KV.put(`client:${client_id}`, JSON.stringify(client));
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "Unknown type" }, 400);
}

// ─── ledatic.org handler ─────────────────────────────────────────────────────

async function handleSite(request, env, url) {
  // http → https
  if (url.protocol === "http:") {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 301);
  }

  // www → apex
  if (url.hostname === "www.ledatic.org") {
    url.hostname = "ledatic.org";
    return Response.redirect(url.toString(), 301);
  }

  // api.ledatic.org is a retired subdomain (formerly served a Solana-token
  // signal API). Capture residual traffic by 301-redirecting it to /work on
  // the apex. Search engines treat 301 as canonical reassignment, so they
  // will eventually drop the old surface from their index and pin the new
  // one in its place.
  if (url.hostname === "api.ledatic.org") {
    return Response.redirect("https://ledatic.org/", 301);
  }

  const pathname = url.pathname;
  const method = request.method;

  // Retired pages (2026-10-06 cleanup): the aitwoz-era /work pitch, the DDA-era
  // /intel brief surface and /dda closing page, and the paused /playground. Each
  // 301s to the surface that replaced it so old links and search results land
  // somewhere true. The KV keys were deleted the same day.
  const RETIRED = {
    "/work": "/", "/intel": "/case-campaign-intel", "/dda": "/case-campaign-intel", "/playground": "/rail",
  };
  const retiredKey = pathname.replace(/\.html$/, "").replace(/\/$/, "") || pathname;
  if (Object.prototype.hasOwnProperty.call(RETIRED, retiredKey)) {
    return Response.redirect("https://ledatic.org" + RETIRED[retiredKey], 301);
  }

  // NOTE: /data/devlog.json + /data/snapshot.json read routes were retired
  // 2026-06-10 — zero consumers in any site page or generator. The underlying
  // KV keys ("devlog", "snapshot") are still written via /api/update and stay
  // on the deny list below.

  // Lakes demo retired 2026-10-19: /portcall and /greatlakes answer 410 and
  // serve no data. Its pages, orders and accounts stay in KV, unserved (see
  // isPrivateKey), so the demo can come back as it was.
  if (pathname === "/portcall" || pathname.startsWith("/portcall/") ||
      pathname === "/greatlakes" || pathname.startsWith("/greatlakes/")) {
    return new Response("This demo has been retired.\n", {
      status: 410,
      headers: sec({ "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex", "cache-control": "public, max-age=3600" }),
    });
  }

  // Entropy beacon page is now served by site2030 as entropy.html via the
  // extension-less → .html routing below. Legacy entropy:index KV key ignored.
  if (pathname === "/entropy/pulse" && method === "PUT") {
    // Beacon-daemon write path. R2 has no 60s runtime cache, so reads
    // from /entropy/pulse go live within ~1s of each write. Auth via
    // shared BEACON_TOKEN env secret.
    if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
      return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
    }
    const body = await request.text();
    await env.REPORTS_R2.put("entropy/pulse.json", body, {
      httpMetadata: { contentType: "application/json" },
    });
    // The rolling log used to be appended here, one KV WRITE per mirrored
    // pulse. Nothing has read that key since 2026-08-28, when
    // /entropy/pulse/log was repointed at the Mini origin, which serves the
    // same 50 records from the archive and cannot go stale.
    //
    // Left in place it was not merely dead, it was expensive. The beacon
    // mirrors every 180th pulse, so this cost ~480 KV writes a day against
    // a 1,000/day free-tier cap already committed to the fleet0 witness
    // (~480) and /fleet/status.json (~144). The budget was over quota
    // before a single deploy ran. When it tipped over, KV writes started
    // failing with error 10048, the witness PUT threw inside this Worker,
    // Cloudflare served 1101, and the self-healer tripped its breaker on a
    // witness that had gone silent while the Pi was healthy and signing.
    //
    // A write nobody reads is not free. Removing it returns the standing
    // budget to roughly 624 a day.
    // Persist this pulse under a by-id key so a verifier can confirm a
    // receipt's cited pulse_id -> value_hex on the public chain. This is what
    // lights up the SDK's already-built `verify --check-beacon` membership
    // proof (forward time-binding). Best-effort; forward-only — pulses from
    // before this write path shipped are not backfilled.
    try {
      const p = JSON.parse(body);
      if (p && Number.isInteger(p.pulse_id)) {
        await env.REPORTS_R2.put(`entropy/pulse/${p.pulse_id}.json`, body, {
          httpMetadata: { contentType: "application/json" },
        });
      }
    } catch (e) { /* swallow — primary write already succeeded */ }
    return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
  }
  if (pathname === "/entropy/pulse") {
    // 2026-07-24: proxy the Mini origin (beacon.ledatic.org via tunnel) —
    // the full-cadence local chain is the truth; R2 retired (free-tier pivot).
    const r = await fetch("https://beacon.ledatic.org/pulse").catch(() => null);
    if (!r || !r.ok) return new Response('{"error":"beacon origin unreachable"}', {
      status: 503,
      headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
    });
    return new Response(await r.text(), {
      headers: sec({ "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" }),
    });
  }
  if (pathname === "/entropy/pulse/log") {
    // 2026-08-28: proxy the Mini origin, same as /entropy/pulse above.
    // This route was the last consumer of KV key "entropy:pulse:log", and
    // that key stopped being written on 2026-07-21 when the free-tier pivot
    // moved the chain to the origin but only repointed /pulse and /pulse/<id>.
    // The result was a feed frozen 2.25M pulses in the past under a header
    // clock that showed live, on the page whose entire argument is that you
    // can check the chain yourself. Reading from the archive means the feed
    // cannot go stale unless the chain itself does.
    const r = await fetch("https://beacon.ledatic.org/pulse/log").catch(() => null);
    if (!r || !r.ok) return new Response('{"error":"beacon origin unreachable"}', {
      status: 503,
      headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
    });
    return new Response(await r.text(), {
      headers: sec({ "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" }),
    });
  }
  if (pathname === "/entropy/v2/key" && method === "GET") {
    // 2026-10-18, pulse format 2 (spec: /entropy/spec): the operator's Ed25519
    // public key as PEM, proxied from the origin like /entropy/pulse. Every
    // format 2 pulse is signed with it; key_id is the first 16 hex of SHA-256
    // of its DER SubjectPublicKeyInfo. Fail loud: a verifier that cannot get
    // the key must see a 503, and anything that is not a PEM public key (an
    // origin error page answered 200, say) is refused rather than cached as
    // the key for five minutes.
    const r = await fetch("https://beacon.ledatic.org/key").catch(() => null);
    const pem = r && r.ok ? await r.text().catch(() => "") : "";
    if (!pem.startsWith("-----BEGIN PUBLIC KEY-----")) return new Response('{"error":"beacon origin unreachable or served no public key"}', {
      status: 503,
      headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
    });
    return new Response(pem, {
      headers: sec({ "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" }),
    });
  }
  // Pulse-by-id (free, public): the membership oracle for `verify --check-beacon`.
  // Digits-only, so it never shadows /entropy/pulse or /entropy/pulse/log above.
  const pulseByIdMatch = pathname.match(/^\/entropy\/pulse\/(\d+)$/);
  if (pulseByIdMatch && method === "GET") {
    // 2026-07-24: by-id archive served by the Mini origin (full cadence,
    // no quota) instead of R2 (free-tier pivot).
    const r = await fetch(`https://beacon.ledatic.org/pulse/${pulseByIdMatch[1]}`).catch(() => null);
    if (!r || !r.ok) return new Response('{"error":"no pulse for that id"}', {
      status: 404,
      headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
    });
    return new Response(await r.text(), {
      headers: sec({ "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" }),
    });
  }
  // Witness surface — fleet nodes sign observations of /entropy/pulse and
  // publish their signed latest here. Shape mirrors the beacon write path:
  // PUT writes R2 (strongly consistent), GET reads R2. Auth reuses the shared
  // BEACON_TOKEN — witnesses are fleet-internal writers, same trust bucket.
  // Node name is path-restricted to known witnesses to limit attack surface.
  const WITNESSES = new Set(["fleet0"]);
  const witnessMatch = pathname.match(/^\/witness\/([^/]+)\/latest$/);
  if (witnessMatch) {
    const node = witnessMatch[1];
    if (!WITNESSES.has(node)) return notFound();
    // 2026-07-24 free-tier pivot: R2 -> KV with a write throttle. The Pi
    // pushes every ~5s; KV free tier allows 1k writes/day, so we accept
    // every PUT but persist only when the stored record is >180s old
    // (~480 writes/day). Freshness contract stays inside the healer's
    // 5-minute staleness alarm.
    const kvKey = `witness:${node}:latest`;
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      // Every PUT is parsed and its signature checked, throttled or not, so
      // a witness that starts signing badly is refused on its next push, not
      // on the next persisted one. WITNESSES holds only fleet0; a second
      // witness needs its own key here before it is added to that set.
      let rec;
      try { rec = JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      let problem;
      try { problem = await fleet0ReceiptProblem(rec); }
      catch (e) {
        return new Response(JSON.stringify({
          error: "witness record not checked",
          reason: `the fleet0 verification key could not be loaded: ${String(e && e.message || e).slice(0, 200)}`,
        }), { status: 503, headers: sec({ "content-type": "application/json" }) });
      }
      if (problem) {
        return new Response(JSON.stringify({ error: "witness record rejected", reason: problem }),
          { status: 400, headers: sec({ "content-type": "application/json" }) });
      }
      const prev = await env.LEDATIC_KV.get(kvKey, { type: "json" });
      const nowS = Math.floor(Date.now() / 1000);
      if (!prev || !prev.witnessed_at || (nowS - prev.witnessed_at) > 180) {
        // Say WHY the write failed instead of throwing.
        //
        // On 2026-08-28 the KV free-tier daily write cap was exhausted and
        // this put() threw. An uncaught throw in a Worker is served as
        // Cloudflare error 1101, which is indistinguishable from a code
        // bug: the Pi saw HTTP 500, the healer saw a silent witness, and
        // the actual cause (quota) was only found by writing to KV by hand
        // from the API and reading error 10048. A failure that cannot name
        // itself costs more than the outage.
        try {
          await env.LEDATIC_KV.put(kvKey, body);
        } catch (e) {
          return new Response(JSON.stringify({
            error: "witness record not persisted",
            reason: String(e && e.message || e).slice(0, 200),
            hint: "KV free tier allows 1000 writes/day and resets at 00:00 UTC",
          }), { status: 503, headers: sec({ "content-type": "application/json" }) });
        }
      }
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const rec = await env.LEDATIC_KV.get(kvKey);
      if (!rec) return new Response('{"error":"no witness record yet"}', {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(rec, {
        headers: sec({ "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" }),
      });
    }
  }

  // Fleet attestation snapshot — Mini-side publisher PUTs here every ~60s
  // with {nodes, pulse_id, sig}.  The pulse_id binds the snapshot to
  // physical time; the sig binds the bundle to fleet0's Ed25519 key, so
  // tampering between writer and reader is detectable.  Cache: no-store
  // (fresh state each request, like the witness endpoint).
  if (pathname === "/fleet/status.json") {
    // 2026-07-24 free-tier pivot: R2 -> KV, persisted at most every 600s
    // (~144 writes/day) — snapshot freshness of minutes is fine for /system.
    const kvKey = "fleet:status:latest";
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 64 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      let parsed;
      try { parsed = JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      const prevRaw = await env.LEDATIC_KV.get(kvKey);
      let stale = true;
      if (prevRaw) {
        try {
          const prev = JSON.parse(prevRaw);
          const prevAt = prev.updated_at || prev.ts || 0;
          const nowS = Math.floor(Date.now() / 1000);
          stale = !prevAt || (nowS - prevAt) > 600;
        } catch { stale = true; }
      }
      if (stale) {
        if (!parsed.updated_at && !parsed.ts) parsed.updated_at = Math.floor(Date.now() / 1000);
        await env.LEDATIC_KV.put(kvKey, JSON.stringify(parsed));
      }
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const rec = await env.LEDATIC_KV.get(kvKey);
      if (!rec) return new Response('{"error":"no fleet snapshot yet"}', {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(rec, {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        }),
      });
    }
  }

  // ─── Verifiability SDK: metered witness counter-signature ────────────────
  // The paid grade of the SDK (rail repo: tools/verify_sdk). A "bare" receipt
  // is the caller's own Ed25519 sig, verified fully offline and never touching
  // us — the free distribution flywheel. An ANCHORED receipt additionally
  // carries OUR counter-signature over the same canonical attest message the
  // rest of the attest infra uses:
  //   attest|v1|<sha256>|<pulse_id>|<value_hex>|<witnessed_at>
  // proving "Ledatic observed digest D at pulse N at server-time T". We set
  // witnessed_at, so an anchored receipt cannot be backdated. We sign the
  // tuple as presented (no PII, opaque digests only); whether value_hex truly
  // belongs to pulse_id is the verifier's job via the free /entropy/pulse/<id>
  // chain — that separation keeps this endpoint cheap and stateless.
  //
  // PHASING: ship token-gated first (un-metered beta) by minting keys with a
  // large balance. The balance check below IS the metering, so beta vs paid is
  // a provisioning choice, not a code change.
  if (pathname === "/attest/witness" && method === "POST") {
    // Key check before the limiter: the limiter writes KV, and an anonymous
    // reject must not spend the free tier's 1,000 writes a day.
    const apiKey = request.headers.get("x-sdk-key") || "";
    if (!apiKey) return jsonResponse({ error: "unauthorized" }, 401);
    const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";
    if (!(await playgroundRateLimit(ip, env))) return jsonResponse({ error: "rate_limited" }, 429);
    const acctRaw = await env.LEDATIC_KV.get(`account:${apiKey}`);
    if (!acctRaw) return jsonResponse({ error: "unauthorized" }, 401);
    let acct;
    try { acct = JSON.parse(acctRaw); } catch { return jsonResponse({ error: "unauthorized" }, 401); }
    const now = Math.floor(Date.now() / 1000);
    if ((acct.expires_at && now > acct.expires_at) || (acct.balance || 0) <= 0) {
      return jsonResponse({ error: "payment_required" }, 402);
    }

    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: "bad_request" }, 400); }
    const sha256 = String(body.sha256 || "");
    const value_hex = String(body.value_hex || "");
    const pulse_id = body.pulse_id;
    if (!/^[0-9a-f]{64}$/.test(sha256) || !/^[0-9a-f]{64}$/.test(value_hex) || !Number.isInteger(pulse_id)) {
      return jsonResponse({ error: "bad_request" }, 400);
    }
    if (!env.SDK_WITNESS_KEY || !/^[0-9a-f]{64}$/.test(env.SDK_WITNESS_KEY)) {
      return jsonResponse({ error: "witness_unconfigured" }, 503);
    }

    const witnessed_at = now;
    const msg = `attest|v1|${sha256}|${pulse_id}|${value_hex}|${witnessed_at}`;
    const sig = await sdkWitnessSign(env.SDK_WITNESS_KEY, msg);

    // Commit the spend. A race can under-charge by <=1 (two requests read the
    // same balance), never over — the same safety direction as the limiter.
    acct.balance = (acct.balance || 0) - 1;
    await env.LEDATIC_KV.put(`account:${apiKey}`, JSON.stringify(acct));

    return jsonResponse({ witnessed_at, alg: "ed25519", pk_fp: SDK_WITNESS_PK_FP, sig }, 200);
  }

  // POST /attest/admin/mint {pack} — manual provisioning, Bearer API_BEARER.
  // Zero-human-compatible: no signup flow. Keys are minted out of band and
  // handed to the buyer; the 402 wall above is the whole retention mechanism.
  // Stripe self-serve top-up is a later phase, not this.
  if (pathname === "/attest/admin/mint" && method === "POST") {
    if (!env.API_BEARER || request.headers.get("Authorization") !== `Bearer ${env.API_BEARER}`) {
      return jsonResponse({ error: "forbidden" }, 403);
    }
    let body;
    try { body = await request.json(); } catch { body = {}; }
    const PACKS = { micro: 100, starter: 10000, growth: 100000, scale: 1000000 };
    const pack = String(body.pack || "starter");
    const credits = PACKS[pack];
    if (!credits) return jsonResponse({ error: "unknown_pack", packs: Object.keys(PACKS) }, 400);
    const apiKey = "lsk_" + sdkBytesToHex(crypto.getRandomValues(new Uint8Array(24)));
    const now = Math.floor(Date.now() / 1000);
    const expires_at = now + 365 * 24 * 3600; // ~12 months
    const acct = { balance: credits, expires_at, pack, created_at: now };
    await env.LEDATIC_KV.put(`account:${apiKey}`, JSON.stringify(acct));
    return jsonResponse({ api_key: apiKey, pack, balance: credits, expires_at }, 200);
  }

  // ─── Stripe autopilot (self-serve fulfillment, zero-human) ──────────────
  //
  // Flow: Payment Link (metadata.pack = starter|growth|scale|pairs|corpus,
  // success URL → /thanks?session_id={CHECKOUT_SESSION_ID})
  //   → Stripe POSTs checkout.session.completed to /attest/stripe/webhook
  //   → signature verified (HMAC-SHA256, STRIPE_WEBHOOK_SECRET binding)
  //   → receipts packs: mint an lsk_ key; data products: record the order
  //   → sale stored at KV stripesale:<session_id>
  //   → the /thanks page calls GET /attest/stripe/claim?session_id=… and
  //     shows the customer their key immediately. No email in the loop.
  //
  // Fails closed: missing secret → 503; bad signature → 401; unknown pack →
  // recorded but nothing minted (manual follow-up via sales ledger).
  // Dataset orders are recorded + surfaced on claim as "delivery by email
  // within 24h" — data delivery stays manual until R2 links exist.
  if (pathname === "/attest/stripe/webhook" && method === "POST") {
    if (!env.STRIPE_WEBHOOK_SECRET) return jsonResponse({ error: "unconfigured" }, 503);
    const sigHeader = request.headers.get("stripe-signature") || "";
    const rawBody = await request.text();
    const parts = Object.fromEntries(
      sigHeader.split(",").map((kv) => kv.split("=", 2)).filter((p) => p.length === 2)
    );
    const t = parts.t, v1 = parts.v1;
    if (!t || !v1) return jsonResponse({ error: "bad_signature_header" }, 401);
    // 5-minute tolerance window against replay.
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(t)) > 300) {
      return jsonResponse({ error: "timestamp_out_of_tolerance" }, 401);
    }
    const enc = new TextEncoder();
    const hmacKey = await crypto.subtle.importKey(
      "raw", enc.encode(env.STRIPE_WEBHOOK_SECRET),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const mac = await crypto.subtle.sign("HMAC", hmacKey, enc.encode(`${t}.${rawBody}`));
    const expected = sdkBytesToHex(new Uint8Array(mac));
    if (!timingSafeEqualHex(expected, v1)) return jsonResponse({ error: "bad_signature" }, 401);

    let event;
    try { event = JSON.parse(rawBody); } catch { return jsonResponse({ error: "bad_json" }, 400); }
    if (event.type !== "checkout.session.completed") {
      return jsonResponse({ received: true, ignored: event.type }, 200);
    }
    const session = event.data?.object || {};
    const sessionId = String(session.id || "");
    if (!sessionId) return jsonResponse({ error: "no_session_id" }, 400);
    // Idempotent: Stripe retries webhooks — never mint twice for one session.
    const existing = await env.LEDATIC_KV.get(`stripesale:${sessionId}`);
    if (existing) return jsonResponse({ received: true, duplicate: true }, 200);

    const pack = String(session.metadata?.pack || "");
    const email = String(session.customer_details?.email || session.customer_email || "");
    const now = Math.floor(Date.now() / 1000);
    const sale = {
      session_id: sessionId, pack, email,
      amount_total: session.amount_total, currency: session.currency,
      created_at: now, kind: "unknown",
      // The session_id rides in the /thanks URL, so cap how long it can be
      // exchanged for the secret. The key/download itself has its own
      // lifetime; this only bounds re-fetch via the URL param.
      claim_until: now + 24 * 3600,
    };
    const PACKS = { micro: 100, starter: 10000, growth: 100000, scale: 1000000 };
    if (PACKS[pack]) {
      const apiKey = "lsk_" + sdkBytesToHex(crypto.getRandomValues(new Uint8Array(24)));
      const acct = { balance: PACKS[pack], expires_at: now + 365 * 24 * 3600, pack, created_at: now };
      await env.LEDATIC_KV.put(`account:${apiKey}`, JSON.stringify(acct));
      sale.kind = "receipts";
      sale.api_key = apiKey;
    } else if (DATA_DELIVERABLES[pack]) {
      sale.kind = "data";
      sale.download_token = await mintDownloadToken(env, pack, sessionId);
    }
    await env.LEDATIC_KV.put(`stripesale:${sessionId}`, JSON.stringify(sale));
    // Running order log for reconciliation (best-effort, last-writer-wins).
    try {
      const logRaw = (await env.LEDATIC_KV.get("stripesales:log")) || "[]";
      const log = JSON.parse(logRaw);
      log.push({ session_id: sessionId, pack, email, kind: sale.kind, ts: now });
      await env.LEDATIC_KV.put("stripesales:log", JSON.stringify(log.slice(-500)));
    } catch (e) { /* best-effort */ }
    return jsonResponse({ received: true, kind: sale.kind }, 200);
  }

  // The /thanks page exchanges the Stripe session id for the purchase
  // result. Session ids are unguessable (cs_live_… high entropy) and the
  // response contains only what the buyer already owns.
  if (pathname === "/attest/stripe/claim" && method === "GET") {
    const sessionId = url.searchParams.get("session_id") || "";
    if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(sessionId)) {
      return jsonResponse({ error: "bad_session_id" }, 400);
    }
    const raw = await env.LEDATIC_KV.get(`stripesale:${sessionId}`);
    if (!raw) return jsonResponse({ error: "not_found_yet", hint: "webhook may lag a few seconds; retry" }, 404);
    const sale = JSON.parse(raw);
    // After the claim window, the session_id URL no longer yields the secret.
    if (sale.claim_until && Math.floor(Date.now() / 1000) > sale.claim_until) {
      return jsonResponse({
        kind: sale.kind, pack: sale.pack, expired: true,
        note: "This confirmation link has expired for security. If you saved your key or download, keep using it — otherwise email hello@ledatic.org with your Stripe receipt and we'll re-send it.",
      }, 200);
    }
    if (sale.kind === "receipts") {
      return jsonResponse({ kind: "receipts", pack: sale.pack, api_key: sale.api_key }, 200);
    }
    if (sale.kind === "data" && sale.download_token) {
      const meta = DATA_DELIVERABLES[sale.pack] || {};
      return jsonResponse({
        kind: "data", pack: sale.pack,
        download_url: `https://ledatic.org/data/download/${sale.download_token}`,
        filename: meta.filename, size_bytes: meta.size_bytes,
      }, 200);
    }
    return jsonResponse({ kind: sale.kind, pack: sale.pack, note: "delivery by email within 24h" }, 200);
  }

  // Gated dataset download. The token is minted at purchase (or by admin
  // grant), unguessable, time-limited, and download-capped — a worker-native
  // stand-in for an S3 presigned URL that needs no S3 credentials. Streams
  // the object straight from R2; the bucket is never public.
  if (pathname === "/.well-known/x402" && method === "GET") return handleX402Discovery(env);
  if (pathname.startsWith("/x402/") && method === "GET") {
    return handleX402(request, env, url, pathname);
  }

  if (pathname.startsWith("/data/download/") && (method === "GET" || method === "HEAD")) {
    const token = pathname.slice("/data/download/".length);
    if (!/^[0-9a-f]{48}$/.test(token)) return notFound();
    const raw = await env.LEDATIC_KV.get(`dl:${token}`);
    if (!raw) return new Response("link expired or invalid", { status: 404, headers: sec({ "content-type": "text/plain" }) });
    const grant = JSON.parse(raw);
    const now = Math.floor(Date.now() / 1000);
    if (grant.expires_at && now > grant.expires_at) {
      return new Response("download link expired — contact hello@ledatic.org", { status: 410, headers: sec({ "content-type": "text/plain" }) });
    }
    if ((grant.used || 0) >= (grant.max || 25)) {
      return new Response("download limit reached — contact hello@ledatic.org", { status: 429, headers: sec({ "content-type": "text/plain" }) });
    }
    // Since 2026-10-29 a small deliverable is read from KV (`grant.kv_key`); the
    // R2 path stays for the day a bucket exists again. Both degrade to the 503
    // text below, never to a 200 with an empty body.
    let obj = null;
    if (grant.kv_key) {
      const buf = await env.LEDATIC_KV.get(grant.kv_key, "arrayBuffer");
      if (buf && buf.byteLength > 0) obj = { body: buf, size: buf.byteLength };
    } else {
      obj = await env.REPORTS_R2.get(grant.r2_key);
    }
    // A token minted before delivery went offline must not read as "your link
    // is bad" — the purchase is valid, only the automated path is down.
    if (!obj) return new Response(
      "Your purchase is valid — automated download is temporarily offline.\n" +
      "Email hello@ledatic.org with your Stripe receipt and we'll send\n" +
      "the file and its signed manifest directly, same day.\n",
      { status: 503, headers: sec({ "content-type": "text/plain", "cache-control": "no-store" }) },
    );
    if (method === "GET") {
      grant.used = (grant.used || 0) + 1;
      await env.LEDATIC_KV.put(`dl:${token}`, JSON.stringify(grant)); // best-effort meter
    }
    return new Response(method === "HEAD" ? null : obj.body, {
      headers: sec({
        "content-type": "application/gzip",
        "content-disposition": `attachment; filename="${grant.filename}"`,
        "content-length": String(obj.size),
        "cache-control": "private, no-store",
      }),
    });
  }

  // Admin: mint a dataset download link out of band (manual fulfillment /
  // re-issue). Bearer API_BEARER. Body {pack}. Returns the download URL so
  // fulfill.sh can email a link instead of a 2.4 GB attachment.
  if (pathname === "/attest/data/grant" && method === "POST") {
    if (!env.API_BEARER || request.headers.get("Authorization") !== `Bearer ${env.API_BEARER}`) {
      return jsonResponse({ error: "forbidden" }, 403);
    }
    let body; try { body = await request.json(); } catch { body = {}; }
    const pack = String(body.pack || "");
    if (!DATA_DELIVERABLES[pack]) return jsonResponse({ error: "unknown_pack", packs: Object.keys(DATA_DELIVERABLES) }, 400);
    const token = await mintDownloadToken(env, pack, `admin:${body.note || ""}`);
    const meta = DATA_DELIVERABLES[pack];
    if (!token) return jsonResponse({ error: "pack_offline", pack, note: "no automated delivery for this pack; send it by email" }, 409);
    return jsonResponse({
      pack, download_url: `https://ledatic.org/data/download/${token}`,
      filename: meta.filename, expires_in_days: 30,
    }, 200);
  }

  // 256² OT MHD on the training node's GPU — sister surface to the live
  // 128² beacon.  Same frame format (16B header + 32B metrics +
  // planes), 4× resolution, ~388 fps.  Studio publisher PUTs the raw
  // frame bytes here; the attestation sidecar lives at
  // /entropy/frame/ot256/latest.attestation.json (signed by fleet0).
  if (pathname === "/entropy/frame/ot256/current") {
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.arrayBuffer();
      if (!body.byteLength || body.byteLength > 16 * 1024 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      await env.REPORTS_R2.put("entropy/frame_ot256.bin", body, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    const obj = await env.REPORTS_R2.get("entropy/frame_ot256.bin");
    if (!obj) return new Response("No 256² frame yet", {
      status: 503, headers: sec({ "content-type": "text/plain" }),
    });
    return new Response(await obj.arrayBuffer(), {
      headers: sec({
        "content-type": "application/octet-stream",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
        "content-disposition": 'attachment; filename="plasma_ot256.bin"',
      }),
    });
  }
  if (pathname === "/entropy/frame/ot256/latest.attestation.json") {
    const r2Key = "entropy/frame_ot256.latest.attestation.json";
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 16 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      try { JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      // KV, not R2 (2026-07-26). This PUT had returned 500 on every publisher
      // tick since the pivot — ~2,700 failures a day. The read path is served
      // from the Rail origin, so this is now a redundant second copy; the
      // point of fixing it is that a permanently-500 log line hides the next
      // real failure behind noise.
      await env.LEDATIC_KV.put(r2Key, body);
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const obj = await env.REPORTS_R2.get(r2Key);
      if (!obj) return new Response('{"error":"no ot256 attestation yet"}', {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(await obj.text(), {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        }),
      });
    }
  }

  // Per-frame attestation snapshot — frame_attest_publisher signs
  // sha256(/tmp/plasma_live.bin) every ~30 s and PUTs here.  Anyone
  // pulling /entropy/frame/current at the same time can re-derive the
  // hash and check the sig — proves "this frame existed at pulse N".
  if (pathname === "/entropy/frame/latest.attestation.json") {
    const r2Key = "entropy/frame.latest.attestation.json";
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 16 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      try { JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      await env.REPORTS_R2.put(r2Key, body, {
        httpMetadata: { contentType: "application/json" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      // R2 is retired, and this route's PUT has 500'd on every tick since —
      // so /entropy's prove button was offering proof of a frame with nothing
      // behind it. The publisher now writes the signed attestation to
      // Mini-local state every ~32 s and the Rail origin serves it.
      const fr = await fetch("https://beacon.ledatic.org/frame/latest.attestation.json").catch(() => null);
      if (fr && fr.ok) {
        return new Response(await fr.text(), {
          headers: sec({
            "content-type": "application/json",
            "cache-control": "no-store",
            "access-control-allow-origin": "*",
          }),
        });
      }
      const obj = await env.REPORTS_R2.get(r2Key);
      if (!obj) return new Response('{"error":"no frame attestation yet"}', {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(await obj.text(), {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        }),
      });
    }
  }

  // ─── Provenance Tier ────────────────────────────────────────────────
  // Provenance manifests for AI reports. Pattern mirrors the entropy frame
  // attestations: a Studio-side publisher composes the manifest, SSHes to
  // fleet0 to get an Ed25519 witness signature, then PUTs here. Anyone can
  // GET the manifest and re-derive the digest from individual fields, then
  // verify the signature in-browser at /verify/<id>. See
  // docs/proposals/provable_ai.md for the threat model + buyer.
  if (pathname.startsWith("/provenance/manifest/")) {
    const reportId = pathname.slice("/provenance/manifest/".length);
    if (!reportId || !/^[A-Za-z0-9_-]{1,64}$/.test(reportId)) {
      return new Response("bad report_id", { status: 400, headers: sec({ "content-type": "text/plain" }) });
    }
    const r2Key = `provenance/manifests/${reportId}.json`;
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 64 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      let m;
      try { m = JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      if (m.kind !== "ledatic.report.provenance" || m.report_id !== reportId) {
        return new Response("bad manifest shape", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      // Per-version structural sanity (security-b H5, 2026-05-12). Verifier
      // logic lives in verify.html; here we just refuse manifests whose
      // declared version disagrees with their inner_message prefix, so a
      // freshly-signed v2 cannot be downgraded by PUTting a v1-prefixed body.
      const version       = (m.version === 2 || m.format_version === "v2") ? 2
                          : ((m.version === 1 || m.format_version === "v1") ? 1 : 0);
      const innerMsg      = m && m.attest && typeof m.attest.inner_message === "string" ? m.attest.inner_message : "";
      const innerPrefix   = innerMsg.startsWith("report|v2|") ? 2
                          : (innerMsg.startsWith("report|v1|") ? 1 : 0);
      if (version === 0 || innerPrefix === 0 || version !== innerPrefix) {
        return new Response("version/inner_message disagreement", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      await env.REPORTS_R2.put(r2Key, body, {
        httpMetadata: { contentType: "application/json" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const obj = await env.REPORTS_R2.get(r2Key);
      if (!obj) return new Response('{"error":"manifest not found","report_id":"' + reportId + '"}', {
        status: 404,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(await obj.text(), {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "public, max-age=60",
          "access-control-allow-origin": "*",
        }),
      });
    }
    return new Response("method not allowed", { status: 405, headers: sec({ "content-type": "text/plain" }) });
  }

  // /api/intel/waitlist — public email capture for /intel landing.
  // Stored under KV key `intel:waitlist:<rand>` (colon-prefix → isPrivateKey
  // auto-denies public reads). Rate-limited per IP via cf-connecting-ip + KV.
  if (pathname === "/api/intel/waitlist" && method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "invalid JSON" }), {
        status: 400, headers: sec({ "content-type": "application/json" }),
      });
    }
    const email = (body.email || "").trim().toLowerCase();
    const ref   = String(body.ref || "/intel").slice(0, 200);
    // Honeypot: a hidden `hp_field` lives in the form; real browsers leave it
    // empty, drive-by bots auto-fill every text input. Silently 200 so the bot
    // doesn't learn to skip it next time.
    const hp = (body.hp_field || "").toString();
    if (hp.length > 0) {
      return new Response(JSON.stringify({ ok: true, status: "added" }), {
        headers: sec({ "content-type": "application/json" }),
      });
    }
    // Cheap email shape check — full RFC 5322 isn't worth it for a waitlist.
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return new Response(JSON.stringify({ error: "invalid email" }), {
        status: 400, headers: sec({ "content-type": "application/json" }),
      });
    }
    // Disposable-mail denylist — 10 of the most common throwaway providers.
    // Substring match catches subdomains like *.mailinator.com.
    const DISPOSABLE_DOMAINS = [
      "mailinator.com", "tempmail", "guerrillamail", "10minutemail",
      "throwaway", "yopmail.com", "trashmail", "fakeinbox",
      "sharklasers.com", "dispostable.com",
    ];
    const emailDomain = email.split("@")[1] || "";
    if (DISPOSABLE_DOMAINS.some(d => emailDomain.includes(d))) {
      return new Response(JSON.stringify({ error: "disposable email not accepted" }), {
        status: 400, headers: sec({ "content-type": "application/json" }),
      });
    }
    // Dedup: if this email is already on the list, return success (idempotent).
    const dedupKey = `intel:waitlist:by_email:${email}`;
    const existing = await env.LEDATIC_KV.get(dedupKey);
    const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";
    if (existing) {
      return new Response(JSON.stringify({ ok: true, status: "already_on_list" }), {
        headers: sec({ "content-type": "application/json" }),
      });
    }
    // Rate-limit: max 5 signups per IP per hour. KV TTL handles cleanup.
    const ipKey = `intel:waitlist:ip:${ip}`;
    const ipCount = parseInt((await env.LEDATIC_KV.get(ipKey)) || "0", 10);
    if (ipCount >= 5) {
      return new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429, headers: sec({ "content-type": "application/json" }),
      });
    }
    const id = crypto.randomUUID().split("-")[0];
    const ts = new Date().toISOString();
    const record = JSON.stringify({ email, ref, ip, ts, id });
    await env.LEDATIC_KV.put(`intel:waitlist:${ts}:${id}`, record);
    await env.LEDATIC_KV.put(dedupKey, ts, { expirationTtl: 86400 * 365 });
    await env.LEDATIC_KV.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 });
    return new Response(JSON.stringify({ ok: true, status: "added", id }), {
      headers: sec({ "content-type": "application/json" }),
    });
  }

  // /admin/intel/waitlist — list waitlist entries (bearer auth, internal use).
  if (pathname === "/admin/intel/waitlist" && method === "GET") {
    if (request.headers.get("Authorization") !== `Bearer ${env.API_BEARER}`) {
      return new Response("Unauthorized", { status: 401, headers: sec({ "content-type": "text/plain" }) });
    }
    const list = await env.LEDATIC_KV.list({ prefix: "intel:waitlist:", limit: 1000 });
    const entries = [];
    for (const k of list.keys) {
      if (k.name.startsWith("intel:waitlist:by_email:") || k.name.startsWith("intel:waitlist:ip:")) continue;
      const v = await env.LEDATIC_KV.get(k.name);
      if (v) try { entries.push(JSON.parse(v)); } catch {}
    }
    entries.sort((a, b) => (b.ts || "").localeCompare(a.ts || ""));
    return new Response(JSON.stringify({ count: entries.length, entries }, null, 2), {
      headers: sec({ "content-type": "application/json" }),
    });
  }

  // /verify/<report_id> — public verification page. Static HTML lives in KV
  // as `verify.html`; the page reads the report_id from window.location and
  // verifies the Ed25519 signature in-browser via crypto.subtle. Same KV key
  // serves all report IDs — no backend templating needed.
  if (pathname.startsWith("/verify/") && method === "GET") {
    const reportId = pathname.slice("/verify/".length);
    if (!reportId || !/^[A-Za-z0-9_-]{1,64}$/.test(reportId)) {
      return new Response("bad report_id", { status: 400, headers: sec({ "content-type": "text/plain" }) });
    }
    const html = await env.LEDATIC_KV.get("verify.html");
    if (!html) return notFound();
    return new Response(html, {
      headers: sec({ "content-type": MIME.html, "cache-control": "public, max-age=300" }),
    });
  }

  // Frame binary — beacon daemon PUTs here (auth via BEACON_TOKEN) and the
  // plasma viewport reads. R2-backed because KV has a 60s edge cache that
  // would freeze the live viz at 1Hz publish rate.
  if (pathname === "/entropy/frame/current") {
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.arrayBuffer();
      await env.REPORTS_R2.put("entropy/frame.bin", body, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    // 2026-10-19: from the Mini origin, like /entropy/pulse. The PUT above
    // has thrown since R2 was retired (2026-07-24), and the KV fallback had
    // served one frozen frame (step 247) to every viewer ever since. A stale
    // frame is never served now: no origin answer is a 503 the viewers show.
    const obj = await env.REPORTS_R2.get("entropy/frame.bin");
    let frame = obj ? await obj.arrayBuffer() : null;
    if (!frame) {
      const r = await fetch("https://beacon.ledatic.org/frame/current").catch(() => null);
      if (r && r.ok) frame = await r.arrayBuffer();
    }
    if (!frame) return new Response("frame feed unavailable", {
      status: 503, headers: sec({ "content-type": "text/plain", "cache-control": "no-store" }),
    });
    return new Response(frame, {
      headers: sec({
        "content-type": "application/octet-stream",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
        "content-disposition": 'attachment; filename="plasma_frame.bin"',
      }),
    });
  }

  // Shields.io endpoint badges — composed from /<kind>/latest +
  // /<kind>/<sha>/result.json so a single img URL renders live state.
  // Returns the schemaVersion=1 endpoint format Shields expects.
  // Cached 60 s — Shields caches its own renders for ~5 min anyway.
  const badgeMatch = pathname.match(/^\/attest\/badge\/(builds|selfhost)\.json$/);
  if (badgeMatch && method === "GET") {
    const kind = badgeMatch[1];
    // R2 is retired, so pointer + record now come from the Rail origin, which
    // reads them out of the pristine origin/master checkout. R2 is still tried
    // first so a re-enabled bucket transparently wins again.
    const fetchJson = async (path) => {
      const obj = await env.REPORTS_R2.get(`attest${path}`);
      if (obj) {
        try { return JSON.parse(await obj.text()); } catch { return null; }
      }
      const kv = await env.LEDATIC_KV.get(`attest${path}`, "json");
      return kv || null;
    };
    const ptr = await fetchJson(`/${kind}/latest/index.json`);
    let label, message, color = "lightgrey";
    if (kind === "builds") {
      label = "build";
      const r = ptr ? await fetchJson(`/builds/${ptr.short}/result.json`) : null;
      if (!r) {
        message = "no record";
      } else {
        message = `${r.short} · ${r.pass}/${r.total} · pulse ${r.pulse_end}`;
        color = r.status === "ok" ? "brightgreen" : "red";
      }
    } else {
      label = "self-host";
      const r = ptr ? await fetchJson(`/selfhost/${ptr.short}/result.json`) : null;
      if (!r) {
        message = "no record";
      } else {
        const fp = r.fixed_point && r.seed_match;
        message = `${r.short} · ${fp ? "fixed point" : "drift"} · pulse ${r.pulse_end}`;
        color = fp ? "brightgreen" : "red";
      }
    }
    const body = JSON.stringify({
      schemaVersion: 1, label, message, color, cacheSeconds: 60,
    });
    return new Response(body, {
      headers: sec({
        "content-type": "application/json",
        "cache-control": "public, max-age=60",
        "access-control-allow-origin": "*",
      }),
    });
  }

  // Canonical "what is the current attested state" pointer — one URL that
  // names the freshest builds/selfhost records.  Composes the existing R2
  // latest pointers (same data the badges read); read-only, no new writer
  // surface.  Wired 2026-06-09: the PAOS audit found /attest/latest fell
  // through to the homepage.
  if (pathname === "/attest/latest" && method === "GET") {
    // R2 is retired, so pointer + record now come from the Rail origin, which
    // reads them out of the pristine origin/master checkout. R2 is still tried
    // first so a re-enabled bucket transparently wins again.
    const fetchJson = async (path) => {
      const obj = await env.REPORTS_R2.get(`attest${path}`);
      if (obj) {
        try { return JSON.parse(await obj.text()); } catch { return null; }
      }
      const kv = await env.LEDATIC_KV.get(`attest${path}`, "json");
      return kv || null;
    };
    const out = { kind: "ledatic.attest.latest", version: 1 };
    for (const k of ["builds", "selfhost"]) {
      const ptr = await fetchJson(`/${k}/latest/index.json`);
      const rec = ptr ? await fetchJson(`/${k}/${ptr.short}/result.json`) : null;
      out[k] = ptr ? {
        short: ptr.short,
        updated_utc: ptr.updated_utc ?? null,
        record: rec ? `https://ledatic.org/${k}/${ptr.short}/result.json` : null,
        status: rec
          ? (k === "builds" ? rec.status : ((rec.fixed_point && rec.seed_match) ? "ok" : "drift"))
          : null,
        pulse_end: rec ? (rec.pulse_end ?? null) : null,
      } : null;
    }
    return new Response(JSON.stringify(out), {
      headers: sec({
        "content-type": "application/json",
        "cache-control": "public, max-age=60",
        "access-control-allow-origin": "*",
      }),
    });
  }

  // Signed site-deploy manifests (spec §5.4) — written to KV by deploy.sh
  // (attest/site/<n>.json + attest/site/latest.json: file list + sha256s +
  // pulse anchor + Ed25519 signature; pubkey at /attest/site_deploy.pub.pem).
  // Public read, no-store so latest.json is never edge-stale — the /replay
  // ledger and per-page self-checks poll it. (/replay itself needs no route
  // here: replay.html in KV is served by the extension-less fallback below,
  // same as every other page.) Explicit handler beats the generic KV
  // fallthrough, which would apply default caching.
  const siteManifestMatch = pathname.match(/^\/attest\/site\/(latest|[0-9]{1,9})\.json$/);
  if (siteManifestMatch && method === "GET") {
    const body = await env.LEDATIC_KV.get(`attest/site/${siteManifestMatch[1]}.json`);
    if (!body) {
      return new Response('{"error":"no site deploy manifest"}', {
        status: 404,
        headers: sec({
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        }),
      });
    }
    return new Response(body, {
      headers: sec({
        "content-type": "application/json",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      }),
    });
  }

  // Attestation surfaces — releases, builds, selfhost.
  // Authoring path = R2.  Public reads, BEACON_TOKEN-gated writes.
  // Each attestation.json was signed by fleet0's Ed25519 witness key,
  // so the live endpoint is a delivery channel, not a trust root —
  // tampering at this layer is detectable by `tools/attest/verify.sh`.
  // Path components restricted to [A-Za-z0-9._-]+ to keep R2 key shape
  // predictable.  File names: any *.json (validated as parseable JSON,
  // capped at 256 KB) OR the binary allowlist below.  The allowlist
  // keeps the surface narrow — release bytes go here, nothing else.
  const ATTEST_BINARY_ALLOW = new Set(["rail_native", "compile.rail"]);
  const attestMatch = pathname.match(
    /^\/(releases|builds|selfhost)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/
  );
  if (attestMatch) {
    const [, kind, ident, file] = attestMatch;
    const isJson = file.endsWith(".json");
    const isBinary = ATTEST_BINARY_ALLOW.has(file);
    if (!isJson && !isBinary) {
      return new Response("not allowed", { status: 404, headers: sec({ "content-type": "text/plain" }) });
    }
    const r2Key = `attest/${kind}/${ident}/${file}`;
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      if (isJson) {
        const body = await request.text();
        if (!body || body.length > 256 * 1024) {
          return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
        }
        try { JSON.parse(body); }
        catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
        // 2026-07-26: writes land in KV, matching where reads come from. This
        // PUT went to R2 and had been returning 500 on every daily attest run
        // since the free-tier pivot — the records were produced correctly and
        // simply had nowhere to go, which is how the badges went stale.
        await env.LEDATIC_KV.put(r2Key, body);
      } else {
        // Binary upload — cap at 16 MB to keep the surface honest, and well
        // under KV's 25 MB per-value ceiling.
        const body = await request.arrayBuffer();
        if (!body.byteLength || body.byteLength > 16 * 1024 * 1024) {
          return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
        }
        await env.LEDATIC_KV.put(r2Key, body);
      }
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      let obj = await env.REPORTS_R2.get(r2Key);
      // 2026-07-25: R2 is retired and these were never published anywhere
      // else, so /rail's ledger buttons have been pressing dead links. The
      // release attestations live on the Mini (~/projects/rail/releases/) and
      // the Rail origin now serves them; fall through to it for reads.
      if (!obj && isJson) {
        // Static attestation records live in KV. They were never served at all
        // before today (R2 held them, and the ledger pressed dead links); the
        // Rail origin can't host them because its read_file leaks on ENOENT.
        const kv = await env.LEDATIC_KV.get(`attest/${kind}/${ident}/${file}`);
        if (kv) {
          return new Response(kv, {
            headers: sec({
              "content-type": "application/json",
              "cache-control": "public, max-age=3600",
              "access-control-allow-origin": "*",
            }),
          });
        }
      }
      // Release binaries come from KV, not the Rail origin: a Mach-O has NUL
      // bytes, and Rail strings would truncate at the first one — silently
      // serving short bytes on the one path whose whole job is byte-integrity.
      // They are ~1 MB, immutable, and written once, so KV is the right shelf.
      if (!obj && kind === "releases" && isBinary) {
        const bin = await env.LEDATIC_KV.get(`releases/${ident}/${file}`, "arrayBuffer");
        if (bin) {
          return new Response(bin, {
            headers: sec({
              "content-type": "application/octet-stream",
              "cache-control": "public, max-age=31536000, immutable",
              "access-control-allow-origin": "*",
            }),
          });
        }
      }
      if (!obj) {
        return new Response(isJson ? '{"error":"not found"}' : "not found", {
          status: 404,
          headers: sec({
            "content-type": isJson ? "application/json" : "text/plain",
            "access-control-allow-origin": "*",
          }),
        });
      }
      if (isJson) {
        return new Response(await obj.text(), {
          headers: sec({
            "content-type": "application/json",
            "cache-control": "public, max-age=300",
            "access-control-allow-origin": "*",
          }),
        });
      }
      return new Response(await obj.arrayBuffer(), {
        headers: sec({
          "content-type": "application/octet-stream",
          "cache-control": "public, max-age=3600",
          "access-control-allow-origin": "*",
          "content-disposition": `attachment; filename="${file}"`,
        }),
      });
    }
  }

  // ─── DDA archive (engagement closed 2026-05-12) ──────────────────────────
  // /dda             → static portal HTML from KV (key: dda.html)
  // /dda/handoff.pdf → R2-served handoff document
  // The live Q&A engine that once backed /dda/api/* was decommissioned when
  // the engagement closed; those routes now return an honest 410 below.
  if (pathname === "/dda" || pathname === "/dda/") {
    const html = await env.LEDATIC_KV.get("dda.html");
    if (!html) return notFound();
    return new Response(html, {
      headers: sec({
        "content-type": MIME.html,
        "cache-control": "public, max-age=300, s-maxage=300",
      }),
    });
  }
  if (pathname === "/dda/handoff.pdf" && method === "GET") {
    const obj = await env.REPORTS_R2.get("dda/handoff.pdf");
    if (!obj) return notFound();
    return new Response(obj.body, {
      headers: sec({
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="DDA_POC_Handoff_2026-05-12.pdf"',
        "cache-control": "public, max-age=600",
      }),
    });
  }
  // /dda/api/* — Q&A engine retired with the engagement (closed 2026-05-12,
  // backend decommissioned). Honest 410 Gone, not a dead proxy or a silent
  // homepage fallthrough. Attestation archive + static surfaces stay live.
  if (pathname.startsWith("/dda/api/")) {
    return jsonResponse({ error: "gone", message: "This engagement closed 2026-05-12; the Q&A engine has been retired." }, 410);
  }

  // DDA brief attestation surface — pulse + sig + sha256 only, NEVER
  // brief bytes.  The moat is "Ledatic holds the briefs; the world can
  // prove they existed at a given moment under a given model."
  // Allowed shapes (file regex below enforces structurally):
  //   /dda/index.json                                          (top-level rollup)
  //   /dda/<model>/<week>/<vertical>/manifest.json             (per-week rollup)
  //   /dda/<model>/<week>/<vertical>/<brief>.<ext>.attestation.json
  // Anything else 404s — no path can name a brief content file.
  if (pathname === "/dda/index.json") {
    const r2Key = "dda/index.json";
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 256 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      try { JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      await env.REPORTS_R2.put(r2Key, body, {
        httpMetadata: { contentType: "application/json" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const obj = await env.REPORTS_R2.get(r2Key);
      // Engagement closed + paid 2026-05-12; the rollup lived in R2 and is not
      // coming back. "no index yet" read as pending — 410 says retired, which
      // is what it is, and lets the endpoint walker assert closure instead of
      // alarming daily on a route that is correctly dark.
      if (!obj) return jsonResponse(
        { error: "gone", message: "This engagement closed 2026-05-12; the brief index has been retired." }, 410);
      return new Response(await obj.text(), {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
        }),
      });
    }
  }
  const ddaMatch = pathname.match(
    /^\/dda\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/
  );
  if (ddaMatch) {
    const [, model, week, vertical, file] = ddaMatch;
    // File-name allowlist: manifest.json or *.attestation.json only.
    // No way to name `monday.json` or `monday.md` — brief content is
    // structurally unreachable through this surface.
    const isManifest = file === "manifest.json";
    const isAttest = file.endsWith(".attestation.json");
    if (!isManifest && !isAttest) {
      return new Response("not allowed", { status: 404, headers: sec({ "content-type": "text/plain" }) });
    }
    const r2Key = `dda/${model}/${week}/${vertical}/${file}`;
    if (method === "PUT") {
      if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
        return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.text();
      if (!body || body.length > 256 * 1024) {
        return new Response("bad body", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      try { JSON.parse(body); }
      catch { return new Response("not json", { status: 400, headers: sec({ "content-type": "text/plain" }) }); }
      await env.REPORTS_R2.put(r2Key, body, {
        httpMetadata: { contentType: "application/json" },
      });
      return new Response("ok", { headers: sec({ "content-type": "text/plain" }) });
    }
    if (method === "GET") {
      const obj = await env.REPORTS_R2.get(r2Key);
      if (!obj) return new Response('{"error":"not found"}', {
        status: 404, headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
      return new Response(await obj.text(), {
        headers: sec({
          "content-type": "application/json",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
        }),
      });
    }
  }

  // ── Playground compile proxy (v0, 2026-05-13) ───────────────────────
  // POST /api/playground/compile  →  { src }  →  proxied to the Rail
  // compile_server (tools/playground/compile_server.rail) at the
  // env.PLAYGROUND_BACKEND origin. Returns the upstream JSON response
  // verbatim with CORS headers.
  //
  // Caps:
  //   - body ≤ 32 KB (matches sanitize.rail's source-size guard)
  //   - per-IP rate limit: 10 compiles / minute (in-memory token bucket
  //     scoped to the current Worker isolate — coarse enough for v0
  //     "unannounced launch" traffic; KV-backed limiter is a v1 thing).
  //   - upstream timeout: 8 s (compile_server itself uses 5 s)
  if (pathname === "/api/playground/compile" && method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: sec({
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "Content-Type",
        "access-control-max-age": "600",
      }),
    });
  }
  if (pathname === "/api/playground/compile" && method === "POST") {
    // No backend bound (retired 2026-10-06): answer before the limiter and
    // the metrics counter write KV for a request that cannot be served.
    if (!env.PLAYGROUND_BACKEND) {
      return new Response(JSON.stringify({ ok: false, error: "playground backend not configured" }), {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
    }
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (!(await playgroundRateLimit(ip, env))) {
      // Best-effort metrics increment; don't fail the response if it throws.
      try { await pgMetricsInc(env, "rate_limited"); } catch (_) {}
      return new Response(JSON.stringify({ ok: false, error: "rate limit (10/min)" }), {
        status: 429,
        headers: sec({
          "content-type": "application/json",
          "access-control-allow-origin": "*",
          "retry-after": "60",
        }),
      });
    }
    // 32 KB cap on the POST body.
    const cl = parseInt(request.headers.get("content-length") || "0", 10);
    if (cl > 32 * 1024) {
      return new Response(JSON.stringify({ ok: false, error: "source too large (>32 KB)" }), {
        status: 413,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
    }
    const body = await request.text();
    if (body.length > 32 * 1024) {
      return new Response(JSON.stringify({ ok: false, error: "source too large (>32 KB)" }), {
        status: 413,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
    }
    const upstreamBase = env.PLAYGROUND_BACKEND || "";
    if (!upstreamBase) {
      return new Response(JSON.stringify({ ok: false, error: "playground backend not configured" }), {
        status: 503,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
    }
    try { await pgMetricsInc(env, "total_compiles"); } catch (_) {}
    try {
      const upstream = await fetch(`${upstreamBase}/api/playground/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(8000),
      });
      const upstreamText = await upstream.text();
      // Best-effort: classify response for metrics. Don't fail the
      // user request if metrics writes throw.
      try {
        const j = JSON.parse(upstreamText);
        if (j && j.ok === true) {
          await pgMetricsInc(env, "ok_compiles");
          if (typeof j.build_ms === "number") {
            await pgMetricsRecordBuildMs(env, j.build_ms);
          }
        } else if (j && j.ok === false && typeof j.error === "string") {
          if (j.error.startsWith("sanitize:")) {
            await pgMetricsInc(env, "sanitize_rejected");
            await pgMetricsRecordRejection(env, j.error.slice("sanitize:".length).trim());
          } else if (j.error.startsWith("compile failed:")) {
            await pgMetricsInc(env, "compile_error");
          } else {
            await pgMetricsInc(env, "http_error");
          }
        }
      } catch (_) { /* non-JSON upstream; skip metrics */ }
      return new Response(upstreamText, {
        status: upstream.status,
        headers: sec({
          "content-type": upstream.headers.get("content-type") || "application/json",
          "access-control-allow-origin": "*",
          "cache-control": "no-store",
        }),
      });
    } catch (e) {
      const msg = e && e.message || String(e);
      // AbortSignal.timeout() throws TimeoutError / DOMException("...timed out").
      const isTimeout = /timeout|aborted/i.test(msg);
      try { await pgMetricsInc(env, isTimeout ? "timeout" : "upstream_unreachable"); } catch (_) {}
      // Generic error only — raw e.message can name the backend origin on an
      // unauthenticated route.
      return new Response(JSON.stringify({ ok: false, error: isTimeout ? "upstream timeout" : "upstream unreachable" }), {
        status: 502,
        headers: sec({ "content-type": "application/json", "access-control-allow-origin": "*" }),
      });
    }
  }

  // GET /api/playground/metrics — bearer-token authed read of the
  // KV-backed counters/timing/rejections. Same API_BEARER as
  // /api/update + /api/intel/waitlist (read).
  if (pathname === "/api/playground/metrics" && method === "GET") {
    const auth = request.headers.get("Authorization") || "";
    if (!env.API_BEARER || auth !== `Bearer ${env.API_BEARER}`) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: sec({ "content-type": "application/json" }),
      });
    }
    const data = await pgMetricsRead(env);
    return new Response(JSON.stringify(data, null, 2), {
      headers: sec({
        "content-type": "application/json",
        "cache-control": "no-store",
      }),
    });
  }

  // API
  if (pathname === "/api/update" && method === "POST") {
    return handleAPI(request, env);
  }

  // /pursue/files/<path>  →  R2 (REPORTS_R2 bucket, prefix "pursue/files/").
  // Used by /aliens to serve the byte-for-byte mirrored gov files.  Read-only
  // public surface — uploads happen via wrangler / direct R2 API on our end.
  // Decode percent-escapes in the URL so keys with literal spaces (e.g.
  // "department of war/...") match what wrangler/R2 stored.
  // HEAD returns just headers (no body) so the recheck pipeline can ask
  // "is this already mirrored?" without downloading.
  if (pathname.startsWith("/pursue/files/") && (method === "GET" || method === "HEAD")) {
    let r2key;
    try { r2key = decodeURIComponent(pathname.slice(1)); }
    catch { return notFound(); }
    if (r2key.includes("..") || r2key.length > 512) {
      return notFound();
    }
    // 2026-07-25: R2 is retired. Thumbnails (162 of them, 37.7 MB, each one
    // byte-verified against its attested thumbnail_sha256 before publishing)
    // now live in KV so the archive renders. Document bytes are NOT
    // republished — 10.5 GB with a 513 MB tail is exactly the shape CF's ToS
    // §2.8 prohibits on a Free zone, and war.gov 403s us so there is no
    // upstream to redirect to either. The proof surface does not depend on
    // them: every record verifies from its inline attestation in the manifest.
    const kvBytes = await env.LEDATIC_KV.get(r2key, "arrayBuffer");
    if (kvBytes) {
      const kext = (r2key.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
      const kct = MIME[kext] || "application/octet-stream";
      return new Response(method === "HEAD" ? null : kvBytes, {
        headers: sec({
          "content-type": kct,
          "content-length": String(kvBytes.byteLength),
          "cache-control": "public, max-age=31536000, immutable",
        }),
      });
    }
    if (method === "HEAD") {
      const obj = await env.REPORTS_R2.head(r2key);
      if (!obj) return notFound();
      const ext = (r2key.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
      const ct = MIME[ext] || "application/octet-stream";
      return new Response(null, {
        headers: sec({
          "content-type": ct,
          "content-length": String(obj.size),
          "cache-control": "public, max-age=3600, s-maxage=3600",
        }),
      });
    }
    const obj = await env.REPORTS_R2.get(r2key);
    if (!obj) return notFound();
    const ext = (r2key.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
    const ct = MIME[ext] || "application/octet-stream";
    return new Response(obj.body, {
      headers: sec({
        "content-type": ct,
        "cache-control": "public, max-age=3600, s-maxage=3600",
      }),
    });
  }

  // /pursue/manifest.jsonl → Mini origin (2026-07-25). R2 held a copy; the
  // master has always been ~/projects/pursue/scrape/pursue.jsonl, now served
  // by the pure-Rail beacon origin over the tunnel. Same pattern as the pulse
  // routes above. /aliens needs only this file to verify: each record carries
  // its inline Ed25519 attestation, checked over the attested digest.
  if (pathname === "/pursue/manifest.jsonl" && method === "GET") {
    const r = await fetch("https://beacon.ledatic.org/pursue/manifest.jsonl").catch(() => null);
    if (!r || !r.ok) return new Response("manifest origin unreachable", {
      status: 503,
      headers: sec({ "content-type": "text/plain", "cache-control": "no-store" }),
    });
    return new Response(r.body, {
      headers: sec({
        "content-type": "application/jsonl",
        "cache-control": "public, max-age=300, s-maxage=300",
      }),
    });
  }

  // /admin/pursue-upload?key=<r2-key>  →  single-shot PUT body to R2.
  // Cloudflare's edge caps request bodies before they reach the worker,
  // so this path only works for files within the edge body limit (~100 MiB).
  // Use the multipart endpoints below for larger files.
  if (pathname === "/admin/pursue-upload" && method === "PUT") {
    if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
      return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
    }
    const key = url.searchParams.get("key") || "";
    if (!key.startsWith("pursue/files/") || key.includes("..") || key.length > 512) {
      return new Response("bad key", { status: 400, headers: sec({ "content-type": "text/plain" }) });
    }
    const ct = request.headers.get("content-type") || "application/octet-stream";
    await env.REPORTS_R2.put(key, request.body, { httpMetadata: { contentType: ct } });
    return new Response(JSON.stringify({ ok: true, key }), {
      headers: sec({ "content-type": "application/json" }),
    });
  }

  // R2 multipart for files past the CF edge body cap.  Three endpoints:
  //   POST /admin/pursue-mp-init?key=<r2-key>
  //   PUT  /admin/pursue-mp-part?key=<r2-key>&uploadId=<id>&part=<N>
  //   POST /admin/pursue-mp-complete?key=<r2-key>&uploadId=<id>
  // The client splits the file locally; R2 assembles.
  if (pathname.startsWith("/admin/pursue-mp-")) {
    if (request.headers.get("x-beacon-token") !== env.BEACON_TOKEN) {
      return new Response("forbidden", { status: 403, headers: sec({ "content-type": "text/plain" }) });
    }
    const key = url.searchParams.get("key") || "";
    if (!key.startsWith("pursue/files/") || key.includes("..") || key.length > 512) {
      return new Response("bad key", { status: 400, headers: sec({ "content-type": "text/plain" }) });
    }
    if (pathname === "/admin/pursue-mp-init" && method === "POST") {
      const ct = request.headers.get("x-target-content-type") || "application/pdf";
      const mp = await env.REPORTS_R2.createMultipartUpload(key, {
        httpMetadata: { contentType: ct },
      });
      return new Response(JSON.stringify({ ok: true, key, uploadId: mp.uploadId }), {
        headers: sec({ "content-type": "application/json" }),
      });
    }
    if (pathname === "/admin/pursue-mp-part" && method === "PUT") {
      const uploadId = url.searchParams.get("uploadId") || "";
      const part = parseInt(url.searchParams.get("part") || "0", 10);
      if (!uploadId || !part || part < 1) {
        return new Response("bad part", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      const mp = env.REPORTS_R2.resumeMultipartUpload(key, uploadId);
      const uploaded = await mp.uploadPart(part, request.body);
      return new Response(JSON.stringify({ ok: true, partNumber: part, etag: uploaded.etag }), {
        headers: sec({ "content-type": "application/json" }),
      });
    }
    if (pathname === "/admin/pursue-mp-complete" && method === "POST") {
      const uploadId = url.searchParams.get("uploadId") || "";
      if (!uploadId) {
        return new Response("bad uploadId", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      const body = await request.json().catch(() => null);
      if (!body || !Array.isArray(body.parts)) {
        return new Response("bad parts manifest", { status: 400, headers: sec({ "content-type": "text/plain" }) });
      }
      const mp = env.REPORTS_R2.resumeMultipartUpload(key, uploadId);
      const obj = await mp.complete(body.parts);
      return new Response(JSON.stringify({ ok: true, key, etag: obj.httpEtag }), {
        headers: sec({ "content-type": "application/json" }),
      });
    }
    return new Response("bad multipart endpoint", { status: 404, headers: sec({ "content-type": "text/plain" }) });
  }

  // ─── /tios telemetry: every public match folds into the communal front ──
  // POST /api/tios/match: anonymous match record (doctrine/outcome/metrics,
  // no identity, disclosed on /tios). Validated and size-capped. R2 is gone
  // (2026-07-24), so the record lives in KV: ONE write per match, the fold
  // into tios/war_agg, which also keeps the last TIOS_RECENT records as the
  // harvestable corpus. The per-IP throttle is in-isolate memory (no KV
  // write); the daily cap is what protects the shared 1,000-write budget.
  if (pathname === "/api/tios/match" && method === "POST") {
    const tip = request.headers.get("cf-connecting-ip") || "unknown";
    if (!tiosIsolateAllow(tip)) {
      return new Response("slow down, commander", { status: 429, headers: sec({}) });
    }
    const raw = await request.text();
    if (raw.length > 4096) return new Response("too large", { status: 413, headers: sec({}) });
    let rec;
    try { rec = JSON.parse(raw); } catch { return new Response("bad json", { status: 400, headers: sec({}) }); }
    if (typeof rec.doctrine !== "string" || typeof rec.proctor_win !== "boolean"
        || typeof rec.duration_s !== "number") {
      return new Response("bad record", { status: 400, headers: sec({}) });
    }
    // A doctrine is a name like BESIEGER: /tios/war shows them, so nothing
    // that could be markup is ever stored.
    if (!/^[A-Z][A-Z_]{1,22}$/.test(rec.doctrine)) {
      return new Response("bad doctrine", { status: 400, headers: sec({}) });
    }
    // KV last-writer-wins: a concurrent post can lose one tick. Tolerable
    // for a scoreboard. A quota throw reaches the top-level 503 handler.
    const agg = await env.LEDATIC_KV.get("tios/war_agg", { type: "json" }) || {
      total: 0, held: 0, lost: 0, web: 0, native: 0, real: 0, doctrines: {}, updated: 0 };
    const day = new Date().toISOString().slice(0, 10);
    if (agg.day !== day) { agg.day = day; agg.day_n = 0; }
    if (agg.day_n >= TIOS_DAILY_CAP) {
      return new Response("the front is full for today", { status: 429, headers: sec({}) });
    }
    agg.day_n += 1;
    agg.total += 1;
    if (rec.proctor_win) agg.lost += 1; else agg.held += 1;
    if (rec.src === "web") agg.web += 1; else agg.native += 1;
    if (rec.map === "THRESHOLD") agg.real += 1;
    if (rec.doctrine.length < 24) {
      agg.doctrines[rec.doctrine] = (agg.doctrines[rec.doctrine] || 0) + 1;
    }
    agg.updated = Date.now();
    agg.recent = [...(agg.recent || []), { t: agg.updated, ...rec }].slice(-TIOS_RECENT);
    await env.LEDATIC_KV.put("tios/war_agg", JSON.stringify(agg));
    return new Response(null, { status: 204, headers: sec({}) });
  }
  // GET /api/tios/war: the communal front, public. Every commander moves the
  // same line: position is the running balance of held vs lost, centered at
  // 50 and clamped off the walls so the war is never displayed as over.
  if (pathname === "/api/tios/war" && method === "GET") {
    const agg = await env.LEDATIC_KV.get("tios/war_agg", { type: "json" }) || {
      total: 0, held: 0, lost: 0, web: 0, native: 0, real: 0, doctrines: {}, updated: 0 };
    delete agg.recent; delete agg.day; delete agg.day_n;
    const swing = agg.total ? (agg.held - agg.lost) / Math.max(agg.total, 20) : 0;
    agg.front = Math.max(8, Math.min(92, Math.round(50 + swing * 42)));
    return new Response(JSON.stringify(agg), {
      headers: sec({ "content-type": "application/json",
        "cache-control": "public, max-age=60" }),
    });
  }
  // GET /api/tios/matches: harvest the corpus (bearer-protected, JSONL):
  // the last TIOS_RECENT records kept inside tios/war_agg.
  if (pathname === "/api/tios/matches" && method === "GET") {
    const auth = request.headers.get("authorization") || "";
    if (auth !== `Bearer ${env.API_BEARER}`) {
      return new Response("unauthorized", { status: 401, headers: sec({}) });
    }
    const agg = await env.LEDATIC_KV.get("tios/war_agg", { type: "json" }) || {};
    const lines = (agg.recent || []).map((r) => JSON.stringify(r));
    return new Response(lines.join("\n") + "\n", {
      headers: sec({ "content-type": "application/jsonl" }),
    });
  }

  // ─── /tios — the playable web build ────────────────────────────────────
  // Guide page lives at KV "tios.html" (generic fallthrough serves it at
  // /tios). Versioned immutable bundles live at tios/v-<ver>/…; /tios/play
  // 302s to the current version (KV "tios/current"). Game responses carry
  // COOP/COEP (threaded build needs crossOriginIsolated) and a game CSP with
  // worker-src blob: (emscripten pthreads). The 37 MB engine wasm exceeds
  // KV's 25 MB value cap, so it's stored gzipped (~11 MB) and served
  // pre-encoded with encodeBody:"manual".
  // /tios/dist/<file>: native build downloads. The zips (85-122 MB) exceed
  // KV's 25 MB value cap and R2 is retired, so they are GitHub Release
  // assets; this route 302s to them so the /tios links never change.
  if (pathname.startsWith("/tios/dist/") && method === "GET") {
    const file = pathname.slice("/tios/dist/".length);
    if (!TIOS_DIST_FILES.has(file)) return notFound();
    return Response.redirect(`${TIOS_DIST_BASE}/${file}`, 302);
  }
  if (pathname === "/tios/play" || pathname === "/tios/play/") {
    const ver = await env.LEDATIC_KV.get("tios/current");
    if (!ver) return notFound();
    return Response.redirect(
      new URL(`/tios/v-${ver.trim()}/index.html`, request.url).href, 302);
  }
  if (pathname.startsWith("/tios/v-")) {
    const key = pathname.slice(1);
    const gameHeaders = {
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
      "content-security-policy": CSP.replace(
        "default-src 'self'", "default-src 'self'; worker-src 'self' blob:"),
      "cache-control": "public, max-age=31536000, immutable", // versioned = immutable
    };
    if (key.endsWith(".wasm")) {
      const gz = await env.LEDATIC_KV.get(key + ".gz", "arrayBuffer");
      if (!gz) return notFound();
      return new Response(gz, {
        encodeBody: "manual",
        headers: sec({
          "content-type": MIME.wasm,
          "content-encoding": "gzip",
          ...gameHeaders,
        }),
      });
    }
    const served = await serveFromKV(key, env);
    if (!served) return notFound();
    const h = new Headers(served.headers);
    for (const [k, v] of Object.entries(gameHeaders)) h.set(k, v);
    return new Response(served.body, { status: served.status, headers: h });
  }

  // Canonicalize /index.html → /
  if (pathname === "/index.html") {
    return Response.redirect(new URL("/", request.url).href, 301);
  }

  // Static content via KV
  let key = pathname === "/" ? "index.html" : pathname.slice(1);
  // Trailing slash → directory-style: serve <key>index.html (e.g. /rail/docs/ → rail/docs/index.html)
  if (key.endsWith("/")) key = key + "index.html";

  // Deny internal namespaces + dead orphans
  if (isPrivateKey(key)) return notFound();

  // A key with no extension is route state (portcall_orders, tios/current,
  // snapshot...), never a page, so it is not served raw. 2026-10-19: an
  // anonymous POST /portcall/order put script into portcall_orders and this
  // fallthrough served it back as text/html on the apex.
  const served = extOf(key) ? await serveFromKV(key, env) : null;
  if (served) return served;

  // Extension-less URLs: try <key>.html before falling back.
  // This lets `/rail` serve the `rail.html` KV entry without ugly URLs.
  if (!extOf(key)) {
    const htmlKey = key + ".html";
    if (!isPrivateKey(htmlKey)) {
      const htmlServed = await serveFromKV(htmlKey, env);
      if (htmlServed) return htmlServed;
    }
  }

  // Unknown page-shaped URL → honest branded 404. (Previously fell back to
  // serving the homepage with a 200, which misrepresented what exists.)
  if (!extOf(key) || extOf(key) === "html" || extOf(key) === "htm") {
    return notFoundPage();
  }

  return notFound();
}

// ─── Top-level dispatch ──────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    // 2026-07-24 free-tier pivot: R2 is disabled on the account and the
    // REPORTS_R2 binding is no longer deployable. This stub keeps all call
    // sites safe: reads behave as "object not found" (routes take their
    // existing 404/empty paths), writes throw and surface as the same 500s
    // those routes already returned while R2 was dead. Live pulse traffic
    // is served by the Mini origin (beacon.ledatic.org) instead.
    if (!env.REPORTS_R2) {
      const r2Dead = () => { throw new Error("R2 disabled (free-tier pivot 2026-07-24)"); };
      env = Object.assign({}, env, { REPORTS_R2: {
        get: async () => null,
        // head() was missing from the original stub, so HEAD /pursue/files/*
        // threw an uncaught TypeError and surfaced as a 500 instead of the
        // 404 the route already handles. Reads must degrade, never throw.
        head: async () => null,
        put: r2Dead,
        delete: async () => null,
        list: async () => ({ objects: [] }),
        // Admin upload paths: throwing is correct (they must not silently
        // appear to succeed), but they have to exist to throw.
        createMultipartUpload: r2Dead,
        resumeMultipartUpload: r2Dead,
      } });
    }
    const url = new URL(request.url);

    // HEAD = GET minus body. Route handlers below branch on GET, so HEAD on
    // real resources (/dda/handoff.pdf, /fleet/status.json, …) used to fall
    // through to 404. Re-dispatch as GET, then strip the body but keep
    // status + headers. /pursue/files/ keeps its native HEAD path — its
    // R2 .head() answers without fetching the object bytes at all.
    const isHead = request.method === "HEAD" && !url.pathname.startsWith("/pursue/files/");
    if (isHead) {
      request = new Request(request.url, { method: "GET", headers: request.headers });
    }

    // Turn a KV write-quota failure into an answer that says so.
    //
    // Cloudflare's free tier allows 1,000 KV writes a day. When it runs out
    // every put() throws, and an uncaught throw in a Worker is served as
    // error 1101, which is indistinguishable from a code bug. On 2026-08-28
    // that cost hours: the fleet0 witness went silent, the self-healer
    // tripped its breaker, and the Pi was investigated at length while
    // healthy and signing normally. The witness PUT was given its own
    // handler that day; every other write path in this file still threw
    // bare, which the rail PR #59 author noted for the builds path.
    //
    // Doing it here covers all of them at once. Deliberately narrow: ONLY
    // quota errors are converted. Anything else rethrows and keeps its
    // existing behaviour, because a handler that swallows every exception
    // would hide the real bugs this is meant to make legible.
    const isQuota = (e) => /exceeded the daily|limit exceeded|free usage limit|\b10048\b/i
      .test(String((e && e.message) || e));
    const quotaResponse = (e) => new Response(JSON.stringify({
      error: "write not persisted",
      reason: String((e && e.message) || e).slice(0, 200),
      hint: "Cloudflare KV free tier allows 1000 writes/day and resets at 00:00 UTC. Reads are unaffected.",
    }), { status: 503, headers: sec({ "content-type": "application/json" }) });

    let resp;
    try {
    if (url.hostname.startsWith("reports.") || url.hostname.startsWith("reports-")) {
      if (url.pathname === "/api/update" && request.method === "POST") {
        resp = await handleAPI(request, env);
      } else if (!REPORTS_PUBLIC) {
        // Portal archived from public view 2026-06-10 (engagement closed;
        // data, format, and software fully preserved). Flip REPORTS_PUBLIC
        // to true to restore the login-gated portal as-was.
        resp = new Response(reportsArchivedPage(), {
          status: 410,
          headers: sec({ "content-type": MIME.html, "x-robots-tag": "noindex" }),
        });
      } else {
        resp = await handleReports(request, env, url.pathname);
      }
    } else {
      resp = await handleSite(request, env, url);
    }
    } catch (e) {
      if (isQuota(e)) return quotaResponse(e);
      throw e;
    }

    if (isHead) {
      return new Response(null, { status: resp.status, headers: resp.headers });
    }
    return resp;
  },
};
