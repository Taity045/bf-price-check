// ---------- private stats (cookieless, aggregate only) ----------
// What we count, per day (South African time): page views, unique-ish visitors, price checks and
// their outcomes, shops, button clicks, countries, referrer domains and device types. Only daily
// totals are stored (table m_counts). A visitor is a SHA-256 hash of a random salt + IP + browser,
// truncated; the salt changes every day and the old salt and hashes are deleted, so a visitor can't
// be followed from one day to the next and the hash can't be turned back into an IP. No cookies,
// no client library: the page sends one small sendBeacon per tracked button press.
// The dashboard lives on its own host (STATS_HOST, default stats.veldwire.com) behind Cloudflare
// Access. The worker checks the Access JWT itself and fails closed: no valid token = 403.
const STATS_HOST_DEFAULT = "stats.veldwire.com";
const M_OFFSET_MS = 2 * 3600e3;            // Africa/Johannesburg is UTC+2 all year (no daylight saving)
const M_KEEP_DAYS = 400;
const M_CLICKS = ["share", "share_whatsapp", "share_copy", "share_more", "save", "compare_open", "request_open", "saved_open", "shops_open", "example", "search_check", "search_open"];
// AB-48: counts the page sends with the same beacon, stored as daily events (aggregate only, never item data):
// favourite_add = one tap that saves a product (the product is not sent); return_visit = at most one a day per
// browser, when the browser's own first-visit date (localStorage, never sent) is before today.
// Home audit PR 1 (measure): counts only, never words, IDs or query text. route_* = which way the home box sent one
// submit; route_override = "Not what you meant?" or "Ask AI instead" (the same words run another way);
// example_chip = a tap on one of the 3 example buttons under the box; deal_open = a deal card tap; pick_history =
// "Check price history" in Ask AI or plan results. plan_share and plan_save are allowed now; the page sends them
// when the planner gets Share and Save. plan_run is counted by the server (statsTap "plan"), not sent by the page.
// js_alive = the page's own script ran (sendBeacon on load). Separates HTML scrapers from real browsers. Count only.
const M_MEASURE = ["plan_run", "route_link", "route_goal", "route_picks", "route_search", "route_override", "example_chip", "deal_open", "pick_history", "plan_share", "plan_save", "js_alive"];
const M_EVENTS = ["favourite_add", "return_visit", ...M_MEASURE.filter((n) => n !== "plan_run")];
const M_OUTCOMES = ["ok", "noprice", "blocked", "error", "invalid", "rate_limited"];
const M_BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|slack|skype|headless|lighthouse|pagespeed|pingdom|uptime|monitor|curl|wget|python|node|axios|undici|go-http|java\/|okhttp|scrapy|httpx|libwww|smoke|playwright|puppeteer|phantom/i;

const mDay = (t = now()) => new Date(t + M_OFFSET_MS).toISOString().slice(0, 10);
const mHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function mSha(s) { return mHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }

// Classify a request for cookieless stats. Tiers:
//   human  = likely real browser (counted as visitors / page_views / clicks)
//   suspect = Mozilla-shaped but missing normal browser signals, or mid Cloudflare bot score
//   bot     = known crawler / headless / verified bot / prefetch / burst
// Cloudflare Bot Management fields on request.cf are used only when present (no paid plan required to keep working).
function mCfBot(req) {
  const cf = req.cf || {};
  const bm = cf.botManagement || cf.bot_management || null;
  if (!bm || typeof bm !== "object") return null;
  const score = Number(bm.score);
  return {
    verified: bm.verifiedBot === true || bm.verified_bot === true,
    score: Number.isFinite(score) ? score : null,
    corporate: bm.corporateProxy === true || bm.corporate_proxy === true,
  };
}
function mBrowserHints(req) {
  const al = req.headers.get("accept-language");
  const accept = req.headers.get("accept") || "";
  const mode = req.headers.get("sec-fetch-mode");
  const site = req.headers.get("sec-fetch-site");
  const dest = req.headers.get("sec-fetch-dest");
  const hasLang = !!(al && /[a-z]{2}/i.test(al));
  const hasHtmlAccept = !accept || /text\/html|\*\/\*/i.test(accept);
  const hasFetch = !!(mode || site || dest);
  return { hasLang, hasHtmlAccept, hasFetch, mode, site };
}
// Soft burst guard (per isolate): many page hits from one IP in one minute → bot/burst.
const M_BURST_MAX = 240;  // per IP per minute; high enough for shared CGNAT and CI browser runs
let mBurst = { min: 0, map: new Map() };
function mBurstHit(ip) {
  const min = Math.floor(now() / 60e3);
  if (mBurst.min !== min) { mBurst = { min, map: new Map() }; }
  const n = (mBurst.map.get(ip) || 0) + 1;
  mBurst.map.set(ip, n);
  return n > M_BURST_MAX;
}
function mClassify(req) {
  const ua = req.headers.get("user-agent") || "";
  if (!ua || !/^Mozilla\/5\.0 \(/.test(ua) || M_BOT.test(ua)) return { tier: "bot", reason: "ua" };
  if (req.headers.get("purpose") === "prefetch" || req.headers.get("sec-purpose") != null) return { tier: "bot", reason: "prefetch" };
  const cfb = mCfBot(req);
  // Use verifiedBot only. wrangler dev (and some plans) report botManagement.score = 1 for every
  // request, so a numeric score cutoff would mark real shoppers as bots.
  if (cfb && cfb.verified) return { tier: "bot", reason: "cf_verified" };
  const hints = mBrowserHints(req);
  // Document navigations from real browsers almost always send Accept-Language. Scrapers often omit it.
  if (!hints.hasLang) return { tier: "suspect", reason: "headers" };
  if (!hints.hasHtmlAccept) return { tier: "suspect", reason: "headers" };
  return { tier: "human", reason: "ok" };
}
function mHuman(req) { return mClassify(req).tier === "human"; }
function mDevice(ua) {
  ua = String(ua || "");
  if (/iPad|Tablet|PlayBook|Silk|Kindle|(Android(?!.*Mobile))/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini/i.test(ua)) return "phone";
  return "desktop";
}
// The referring site's domain only (never the path). null = our own site, which we don't count.
function mRefDomain(ref, selfHost) {
  if (!ref) return "direct";
  let h;
  try { const u = new URL(ref); if (!/^https?:$/.test(u.protocol)) return "other"; h = stripWww(u.hostname.toLowerCase()); } catch { return "other"; }
  if (h === stripWww(String(selfHost || "").toLowerCase()) || h === "veldwire.com" || h.endsWith(".veldwire.com") || h.endsWith(".workers.dev")) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || h.length > 80) return "other";
  if (/(^|\.)(google)\.[a-z.]+$/.test(h)) return "google";
  if (/(^|\.)(facebook\.com|fb\.com|l\.facebook\.com|lm\.facebook\.com)$/.test(h)) return "facebook.com";
  if (h === "t.co" || h === "x.com" || h === "twitter.com") return "x.com";
  return h;
}
function mCountry(req) { const c = String((req.cf && req.cf.country) || "").toUpperCase(); return /^[A-Z][A-Z0-9]$/.test(c) ? c : "XX"; }
// Requests from the browser tests (x-e2e-key) are not counted, unless the local test worker asks for it.
const mSkip = (req, env) => isE2E(req, env) && env.STATS_COUNT_E2E !== "1";

let mReady = false;
async function mTables(env) {
  if (mReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS m_counts (day TEXT NOT NULL, metric TEXT NOT NULL, key TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, metric, key))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS m_seen (day TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (day, h))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS m_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL)"),
  ]);
  mReady = true;
}
const mInc = (env, day, metric, key = "", by = 1) => env.DB.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, ?, ?, ?) ON CONFLICT (day, metric, key) DO UPDATE SET n = n + excluded.n").bind(day, metric, String(key).slice(0, 80), by);

let mSaltMem = null;
// Today's salt. The first visit of a new day makes it and deletes older salts and visitor hashes.
async function mSalt(env, day) {
  if (mSaltMem && mSaltMem.day === day) return mSaltMem.salt;
  let row = await env.DB.prepare("SELECT salt FROM m_salt WHERE day = ?").bind(day).first();
  if (!row) {
    const salt = mHex(crypto.getRandomValues(new Uint8Array(16)));
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO m_salt (day, salt) VALUES (?, ?)").bind(day, salt),
      env.DB.prepare("DELETE FROM m_salt WHERE day < ?").bind(day),
      env.DB.prepare("DELETE FROM m_seen WHERE day < ?").bind(day),
      env.DB.prepare("DELETE FROM m_counts WHERE day < ?").bind(mDay(now() - M_KEEP_DAYS * 864e5)),
    ]);
    row = await env.DB.prepare("SELECT salt FROM m_salt WHERE day = ?").bind(day).first();
  }
  mSaltMem = { day, salt: row.salt };
  return row.salt;
}

async function statsPageView(req, env) {
  if (mSkip(req, env)) return;
  await mTables(env);
  const day = mDay();
  // Always count a raw hit (bot/human/suspect) so Tatenda can see scraper load vs real browsers.
  const ip = req.headers.get("cf-connecting-ip") || "";
  let cls = mClassify(req);
  // Skip the burst guard while local e2e counting is on: the whole CI suite shares one loopback IP.
  if (cls.tier === "human" && ip && env.STATS_COUNT_E2E !== "1" && mBurstHit(ip)) cls = { tier: "bot", reason: "burst" };
  const s = [mInc(env, day, "hit")];
  if (cls.tier === "bot") {
    s.push(mInc(env, day, "bot"), mInc(env, day, "bot", cls.reason || "ua"));
    await env.DB.batch(s);
    return;
  }
  if (cls.tier === "suspect") {
    s.push(mInc(env, day, "suspect"), mInc(env, day, "suspect", cls.reason || "headers"));
    await env.DB.batch(s);
    return;
  }
  const ua = req.headers.get("user-agent") || "", url = new URL(req.url);
  const salt = await mSalt(env, day);
  const h = (await mSha(salt + "|" + ip + "|" + ua)).slice(0, 20);
  const fresh = await env.DB.prepare("INSERT OR IGNORE INTO m_seen (day, h) VALUES (?, ?)").bind(day, h).run();
  const ref = mRefDomain(req.headers.get("referer"), url.hostname);
  s.push(mInc(env, day, "pv"));
  if (ref) s.push(mInc(env, day, "ref", ref));
  if (url.searchParams.has("u")) s.push(mInc(env, day, "event", "shared_link_open"));
  const isNew = !!(fresh.meta && fresh.meta.changes > 0);
  if (isNew) s.push(mInc(env, day, "visitors"), mInc(env, day, "country", mCountry(req)), mInc(env, day, "device", mDevice(ua)));
  await env.DB.batch(s);
  return { day, h, ref, isNew };
}

// POST /api/e2e/stats-probe (test key only): runs one made-up page view through the real counting
// code on the live database, checks that it was counted, then takes it back out. Answers only
// yes/no, never the stats themselves.
async function statsProbe(req, env) {
  if (req.method !== "POST" || !isE2E(req, env)) return json({ error: "not found" }, 404);
  await mTables(env);
  const day = mDay();
  const get = async () => Object.fromEntries(((await env.DB.prepare("SELECT metric, n FROM m_counts WHERE day = ? AND key = '' AND metric IN ('pv', 'visitors')").bind(day).all()).results || []).map((r) => [r.metric, r.n]));
  const before = await get();
  const ip = "198.51.100." + (1 + Math.floor(Math.random() * 250)) + "-" + mHex(crypto.getRandomValues(new Uint8Array(4)));
  const fake = new Request(new URL("/", req.url), { headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "en-ZA,en;q=0.9", "cf-connecting-ip": ip, referer: "https://stats-probe.invalid/" } });
  const r = await statsPageView(fake, env);
  const after = await get();
  const pv = (after.pv || 0) - (before.pv || 0) >= 1, visitor = (after.visitors || 0) - (before.visitors || 0) >= 1;
  // take the made-up visit back out
  const undo = [mInc(env, r.day, "hit", "", -1), mInc(env, r.day, "pv", "", -1), mInc(env, r.day, "ref", r.ref, -1), env.DB.prepare("DELETE FROM m_seen WHERE day = ? AND h = ?").bind(r.day, r.h)];
  if (r.isNew) undo.push(mInc(env, r.day, "visitors", "", -1), mInc(env, r.day, "country", "XX", -1), mInc(env, r.day, "device", "desktop", -1));
  undo.push(env.DB.prepare("DELETE FROM m_counts WHERE day = ? AND n <= 0").bind(r.day));
  await env.DB.batch(undo);
  const back = await get();
  return json({ page_view_counted: pv, visitor_counted: visitor, removed_again: (back.pv || 0) === (before.pv || 0) && (back.visitors || 0) === (before.visitors || 0) });
}

// Counts an API answer after it is sent (reads a copy of the response; never delays the answer).
function statsTap(req, env, ctx, kind, res) {
  try {
    if (!ctx || mSkip(req, env) || !mHuman(req)) return res;
    const copy = res.clone(), status = res.status;
    ctx.waitUntil((async () => {
      await mTables(env);
      const day = mDay();
      if (kind === "check") {
        if (status === 400) return void await mInc(env, day, "outcome", "invalid").run();
        if (status === 429) return void await mInc(env, day, "outcome", "rate_limited").run();
        if (status !== 200) return void await mInc(env, day, "outcome", "error").run();
        // AB-48: the Saved list checks saved products again in the background (bg=1): not a person's check
        if (new URL(req.url).searchParams.get("bg") === "1") return;
        const d = await copy.json();
        const st = d.current && d.current.status;
        const outcome = st === "ok" || st === "noprice" || st === "blocked" ? st : "error";
        const host = String(d.host || "").toLowerCase().slice(0, 80) || "unknown";
        const s = [mInc(env, day, "check"), mInc(env, day, "outcome", outcome), mInc(env, day, "shop", host)];
        if (outcome === "ok") s.push(mInc(env, day, "shop_ok", host));
        await env.DB.batch(s);
      } else if (kind === "compare" && status === 200) {
        const d = await copy.json();
        if (d.shops && d.shops.length) await mInc(env, day, "event", "compare_search").run();
      } else if (kind === "compare_shop" && status === 200) {
        const d = await copy.json();
        if (d.status === "match") await mInc(env, day, "event", "compare_found").run();
      } else if (kind === "search" && status === 200) {
        await mInc(env, day, "event", "product_search").run();   // one count per search (not per shop)
      } else if (kind === "plan" && status === 200) {
        await mInc(env, day, "event", "plan_run").run();   // one count per plan answer (made or cached), not per shop
      } else if (kind === "assist" && status === 200) {
        await mInc(env, day, "event", "ask_ai").run();   // AB-5: one count per Ask AI answer (aggregate only)
      } else if (kind === "request" && status === 200) {
        await mInc(env, day, "event", "request_sent").run();
      }
    })().catch(() => {}));
  } catch {}
  return res;
}

// ---------- GET /api/agg-stats?days=N (AB-5): read-only daily totals for the owner's tools ----------
// Authorization: Bearer <AGG_STATS_KEY> (a Worker secret, 32 characters or more). Without the right key: 404, the
// same as a path that does not exist. Aggregate only, from m_counts: per day (South African time) visitors,
// page views, searches, Ask AI answers and price checks, plus totals. Never an IP, a browser, search words, an
// email or one visitor's row. No D1 writes; the answer is kept 5 minutes (memory + Cloudflare cache) and each
// isolate answers at most AGG_RL_MIN requests a minute.
const AGG_TTL = 5 * 60e3, AGG_RL_MIN = 30;
// visitors / page_views = likely-human only (stricter header + CF bot signals). bots / suspects / raw_hits are extra
// fields — older clients that only read visitors keep working. human_clicks is the sum of the 12 button counts.
const AGG_FIELDS = { visitors: ["visitors", ""], page_views: ["pv", ""], searches: ["event", "product_search"], ask_ai_calls: ["event", "ask_ai"], checks: ["check", ""],
  favourite_adds: ["event", "favourite_add"], return_visits: ["event", "return_visit"],   // AB-48
  bots: ["bot", ""], suspects: ["suspect", ""], raw_hits: ["hit", ""],   // bot-vs-human telemetry
  ...Object.fromEntries(M_MEASURE.map((k) => [k, ["event", k]])),   // home audit PR 1: one field per new event
  ...Object.fromEntries(M_CLICKS.map((k) => [k + "_clicks", ["click", k]])) };   // the 12 stored button counts
// The day each event count started (the deploy day, South African time). A field with no rows yet says
// "Tracking on since <day>. None so far.", so a zero reads as a real zero, not as "not working".
// The new events (M_MEASURE) start on AGG_MEASURE_START, the day this change was merged and deployed. Button counts
// started with the private stats (2026-11-25); search_check and search_open came on 2026-11-26.
const AGG_MEASURE_START = "2026-12-07";
const AGG_BOT_START = "2026-12-22";
const AGG_START = { ask_ai: "2026-11-30", favourite_add: "2026-12-01", return_visit: "2026-12-01",   // AB-5, AB-48
  bot: AGG_BOT_START, suspect: AGG_BOT_START, hit: AGG_BOT_START, js_alive: AGG_BOT_START,
  ...Object.fromEntries(M_MEASURE.map((k) => [k, k === "js_alive" ? AGG_BOT_START : AGG_MEASURE_START])),
  ...Object.fromEntries(M_CLICKS.map((k) => ["click:" + k, /^search_/.test(k) ? "2026-11-26" : "2026-11-25"])) };
const aggNote = (k, d) => (d ? "Counted since " + d + "." : "Tracking on since " + AGG_START[k] + ". None so far.");
// Bearer AGG_STATS_KEY (32 characters or more on the worker), compared in constant time.
function aggKeyOk(req, env) {
  const key = String(env.AGG_STATS_KEY || ""), auth = req.headers.get("authorization") || "";
  return key.length >= 32 && auth.startsWith("Bearer ") && timingSafeEq(auth.slice(7).trim(), key);
}
let aggRl = { min: 0, n: 0 };
async function apiAggStats(req, env) {
  const no = () => json({ error: "not found" }, 404);
  if ((req.method !== "GET" && req.method !== "HEAD") || !aggKeyOk(req, env)) return no();
  const raw = new URL(req.url).searchParams.get("days");
  const days = raw == null || raw === "" ? 7 : /^\d{1,2}$/.test(raw) ? Number(raw) : NaN;
  if (!(days >= 1 && days <= 90)) return json({ error: "days must be a whole number from 1 to 90" }, 400, { "cache-control": "no-store" });
  const min = Math.floor(now() / 60e3);
  if (aggRl.min !== min) aggRl = { min, n: 0 };
  if (++aggRl.n > AGG_RL_MIN) return json({ error: "Too many requests. Try again in a minute." }, 429, { "retry-after": "60", "cache-control": "no-store" });
  const to = mDay(), from = mDay(now() - (days - 1) * 864e5);
  const ck = "agg-stats-v4:" + days + ":" + to;
  let out = await cacheGet(env, ck).catch(() => null);
  if (!out) {
    await mTables(env);
    const evs = Object.values(AGG_FIELDS).filter(([m]) => m === "event").map(([, k]) => k), q = (l) => l.map(() => "?").join(", ");
    const bare = ["visitors", "pv", "check", "bot", "suspect", "hit"];
    const r = await env.DB.prepare(`SELECT day, metric, key, n FROM m_counts WHERE day >= ? AND day <= ? AND ((key = '' AND metric IN (${q(bare)})) OR (metric = 'event' AND key IN (${q(evs)})) OR (metric = 'click' AND key IN (${q(M_CLICKS)})))`).bind(from, to, ...bare, ...evs, ...M_CLICKS).all();
    const by = new Map();
    for (const x of r.results || []) by.set(x.day + "|" + x.metric + "|" + x.key, Number(x.n) || 0);
    const daily = [], totals = Object.fromEntries(Object.keys(AGG_FIELDS).map((f) => [f, 0]));
    for (let i = days - 1; i >= 0; i--) {
      const date = mDay(now() - i * 864e5), row = { date };
      for (const [f, [m, k]] of Object.entries(AGG_FIELDS)) { row[f] = Math.max(0, by.get(date + "|" + m + "|" + k) || 0); totals[f] += row[f]; }
      row.human_clicks = M_CLICKS.reduce((a, k) => a + (row[k + "_clicks"] || 0), 0);
      totals.human_clicks = (totals.human_clicks || 0) + row.human_clicks;
      daily.push(row);
    }
    if (!("human_clicks" in totals)) totals.human_clicks = 0;
    // the first day with a count, for each event and button (one query)
    const firsts = new Map();
    try { for (const x of (await env.DB.prepare(`SELECT metric, key, MIN(day) AS d FROM m_counts WHERE (metric = 'event' AND key IN (${q(evs)})) OR (metric = 'click' AND key IN (${q(M_CLICKS)})) OR (key = '' AND metric IN ('bot', 'suspect', 'hit')) GROUP BY metric, key`).bind(...evs, ...M_CLICKS).all()).results || []) firsts.set(x.metric === "click" ? "click:" + x.key : (x.key || x.metric), x.d); } catch {}
    const since = (k) => firsts.get(k);
    const [askSince, favSince, retSince] = [since("ask_ai"), since("favourite_add"), since("return_visit")];
    out = { days, from, to, timezone: "Africa/Johannesburg", daily, totals,
      notes: {
        visitors: "Likely-human visitors only (Mozilla browser + Accept-Language, not a known bot/scraper UA, and not flagged by Cloudflare bot metadata when present). Counted once per day per device/browser hash; the total is the sum of daily counts.",
        page_views: "Likely-human page views only. Compare with raw_hits and bots to see scraper load.",
        bots: aggNote("bot", since("bot")) + " Known crawlers, link-preview UAs, prefetch, verified Cloudflare bots, very low bot scores, and burst hits.",
        suspects: aggNote("suspect", since("suspect")) + " Mozilla-shaped requests missing normal browser headers (e.g. Accept-Language) or with a mid Cloudflare bot score. Not counted as visitors.",
        raw_hits: aggNote("hit", since("hit")) + " Every HTML page hit we considered (human + suspect + bot).",
        human_clicks: "Sum of the 12 button click counts. Beacons from bots/suspects are ignored.",
        js_alive: aggNote("js_alive", since("js_alive")) + " The page script ran and sent a cookieless beacon. HTML-only scrapers do not send this.",
        ask_ai_calls: aggNote("ask_ai", askSince),
        favourite_adds: aggNote("favourite_add", favSince) + " One count each time someone saves a product. No product data is sent.",
        return_visits: aggNote("return_visit", retSince) + " At most one count a day per browser, when the browser visited on an earlier day (a date kept only in the browser).",
        ...Object.fromEntries(M_MEASURE.filter((k) => k !== "js_alive").map((k) => [k, aggNote(k, since(k)) + (k === "plan_run" ? " One count each time the planner gives a plan (new or kept)." : k === "plan_share" ? " One count each time someone taps \u201cShare this list\u201d on a plan." : k === "plan_save" ? " One count each time someone saves a plan with \u201cSave this list\u201d. The list stays in the browser. No words are sent." : " A count only. No words, no IDs.")])),
        ...Object.fromEntries(M_CLICKS.map((k) => [k + "_clicks", aggNote("click:" + k, since("click:" + k)) + " Button taps, a count only."])) },
      schema: {
        visitors: "likely_human",
        page_views: "likely_human",
        bots: "bot",
        suspects: "suspect",
        raw_hits: "all_tiers",
        human_clicks: "likely_human_clicks_sum",
        js_alive: "browser_js_beacon",
      },
      generated_at: new Date().toISOString() };
    await cachePut(env, ck, out, AGG_TTL).catch(() => {});
  }
  return json(out, 200, { "cache-control": "private, no-store" });
}

// POST /api/m  body: one click name. Always 204, so it never shows errors in the page.
async function statsBeacon(req, env, ctx) {
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (req.method !== "POST" || mSkip(req, env) || !mHuman(req)) return done;
  const origin = req.headers.get("origin");
  if ((origin && origin !== new URL(req.url).origin) || req.headers.get("sec-fetch-site") === "cross-site") return done;
  const name = (await req.text().catch(() => "")).slice(0, 40).trim();
  if (!M_CLICKS.includes(name) && !M_EVENTS.includes(name)) return done;
  // Optional Turnstile: when keys are set, a body "name|token" can mark the event verified_*. Without keys, plain names still count (no-op / never blocks shoppers).
  let evName = name, verified = false;
  const pipe = name.indexOf("|");
  if (pipe > 0) {
    const base = name.slice(0, pipe), token = name.slice(pipe + 1);
    if ((M_CLICKS.includes(base) || M_EVENTS.includes(base)) && turnstileOn(env)) {
      const ip = req.headers.get("cf-connecting-ip") || "";
      if (await verifyTurnstile(env, token, ip)) { evName = base; verified = true; }
      else return done;
    } else if (M_CLICKS.includes(base) || M_EVENTS.includes(base)) evName = base;
    else return done;
  }
  ctx.waitUntil(mTables(env).then(async () => {
    const day = mDay();
    const metric = M_EVENTS.includes(evName) ? "event" : "click";
    const batch = [mInc(env, day, metric, evName)];
    if (verified) batch.push(mInc(env, day, "verified", evName));
    await env.DB.batch(batch);
  }).catch(() => {}));
  return done;
}

// POST /api/agg-stats/beacon-probe (Bearer AGG_STATS_KEY only; 404 without it, and nothing changes): sends one
// made-up "favourite_add" and one "return_visit" through the real beacon code (statsBeacon) on the live database,
// checks that each daily count went up by 1, then takes the probe's own +1 back out (and the row, when the probe
// made it). Answers only ok or fail per event, never the counts themselves.
const BEACON_PROBE = ["favourite_add", "return_visit"];
async function statsBeaconProbe(req, env) {
  if (req.method !== "POST" || !aggKeyOk(req, env)) return json({ error: "not found" }, 404);
  await mTables(env);
  const day = mDay(), origin = new URL(req.url).origin;
  const get = async (k) => { const r = await env.DB.prepare("SELECT n FROM m_counts WHERE day = ? AND metric = 'event' AND key = ?").bind(day, k).first(); return r ? Number(r.n) : null; };
  const events = {};
  for (const k of BEACON_PROBE) {
    const before = await get(k), waits = [];
    const fake = new Request(origin + "/api/m", { method: "POST", body: k, headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept-language": "en-ZA,en;q=0.9", origin, "sec-fetch-site": "same-origin", "content-type": "text/plain;charset=UTF-8" } });
    const res = await statsBeacon(fake, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const after = await get(k), counted = res.status === 204 && (after || 0) - (before || 0) === 1;
    if ((after || 0) > (before || 0)) await env.DB.batch([   // take back only the probe's own +1; drop the row if it is now empty
      mInc(env, day, "event", k, -1),
      env.DB.prepare("DELETE FROM m_counts WHERE day = ? AND metric = 'event' AND key = ? AND n <= 0").bind(day, k)]);
    const back = await get(k);
    events[k] = { counted, removed_again: back === before };
  }
  const ok = BEACON_PROBE.every((k) => events[k].counted && events[k].removed_again);
  return json({ ok, result: ok ? "ok" : "fail", events }, ok ? 200 : 500);
}

// ---------- Cloudflare Access check ----------
let mJwks = null;
async function mAccessKeys(team, force) {
  if (!force && mJwks && mJwks.team === team && now() - mJwks.at < 3600e3) return mJwks.keys;
  if (force && mJwks && mJwks.team === team && now() - mJwks.at < 30e3) return mJwks.keys; // refetch at most every 30 s
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("certs " + r.status);
  const d = await r.json(), keys = new Map();
  for (const k of d.keys || []) {
    if (k.kty !== "RSA" || !k.kid) continue;
    try { keys.set(k.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"])); } catch {}
  }
  mJwks = { team, at: now(), keys };
  return keys;
}
const mB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const mB64Json = (s) => JSON.parse(new TextDecoder().decode(mB64(s)));
function mTeam(env) {
  const t = String(env.ACCESS_TEAM_DOMAIN || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (/^[a-z0-9-]+$/.test(t)) return t + ".cloudflareaccess.com";
  return /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(t) ? t : null;
}
// Returns { ok: true, email } or { ok: false, reason }. Any doubt = not ok.
async function verifyAccess(req, env) {
  const team = mTeam(env), aud = String(env.ACCESS_AUD || "").trim();
  if (!team || !aud) return { ok: false, reason: "Cloudflare Access is not set up for this page yet." };
  const token = req.headers.get("cf-access-jwt-assertion") || "";
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "Sign in through Cloudflare Access to see this page." };
  try {
    const head = mB64Json(parts[0]), body = mB64Json(parts[1]);
    if (head.alg !== "RS256" || !head.kid) return { ok: false, reason: "The sign-in token is not valid." };
    let key = (await mAccessKeys(team)).get(head.kid);
    if (!key) key = (await mAccessKeys(team, true)).get(head.kid);
    if (!key) return { ok: false, reason: "The sign-in token is not valid." };
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, mB64(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    if (!good) return { ok: false, reason: "The sign-in token is not valid." };
    const t = Math.floor(now() / 1000);
    const auds = Array.isArray(body.aud) ? body.aud : [body.aud];
    if (body.iss !== `https://${team}` || !auds.includes(aud)) return { ok: false, reason: "The sign-in token is for another application." };
    if (!(typeof body.exp === "number" && body.exp > t) || (typeof body.nbf === "number" && body.nbf > t + 60)) return { ok: false, reason: "The sign-in has expired. Reload the page." };
    const allow = String(env.STATS_ALLOWED_EMAILS || env.OWNER_EMAIL || "").toLowerCase().split(/[,\s]+/).filter(Boolean);
    const email = String(body.email || "").toLowerCase();
    if (allow.length && !allow.includes(email)) return { ok: false, reason: "This account is not allowed to see this page." };
    if (!email) return { ok: false, reason: "This sign-in has no email address." };
    return { ok: true, email };
  } catch { return { ok: false, reason: "We could not check the sign-in. Try again." }; }
}

// ---------- dashboard ----------
const mIsStatsHost = (url, env) => url.hostname === String(env.STATS_HOST || STATS_HOST_DEFAULT).toLowerCase();
// Local development only: /__stats skips Access when STATS_DEV=1 (set only in .dev.vars, never in
// wrangler.toml) AND the request comes from this machine. wrangler dev rewrites the URL to the route's
// host, so a local request is plain http from 127.0.0.1. On Cloudflare, cf-connecting-ip is the real
// visitor address (set by Cloudflare, never loopback), so this can't match in production.
const mLoopback = (ip) => ip === "127.0.0.1" || ip === "::1";
const mIsDevStats = (req, url, env) => env.STATS_DEV === "1" && (url.pathname === "/__stats" || url.pathname.startsWith("/__stats/"))
  && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || (url.protocol === "http:" && mLoopback(req.headers.get("cf-connecting-ip") || "")));
const M_HEADERS = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

async function statsApp(req, env, url, dev) {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: M_HEADERS });
  const who = dev ? { ok: true, email: "dev" } : await verifyAccess(req, env);
  if (!who.ok) return new Response(mDeniedHtml(who.reason), { status: 403, headers: { ...M_HEADERS, "content-type": "text/html; charset=utf-8" } });
  const path = dev ? url.pathname.slice("/__stats".length) || "/" : url.pathname;
  const days = [7, 30, 90].includes(+url.searchParams.get("days")) ? +url.searchParams.get("days") : 30;
  if (path === "/api/data") return new Response(JSON.stringify(await statsData(env, days)), { headers: { ...M_HEADERS, "content-type": "application/json; charset=utf-8" } });
  if (path === "/" || path === "/index.html") return new Response(statsHtml(await statsData(env, days), dev ? "/__stats" : "", mDevice(req.headers.get("user-agent")) === "phone"), { headers: { ...M_HEADERS, "content-type": "text/html; charset=utf-8" } });
  if (path === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { ...M_HEADERS, "content-type": "text/plain" } });
  return new Response("Not found", { status: 404, headers: M_HEADERS });
}

async function statsData(env, days, t = now()) {
  await mTables(env);
  const dayList = [], prevStart = mDay(t - (2 * days - 1) * 864e5);
  for (let i = days - 1; i >= 0; i--) dayList.push(mDay(t - i * 864e5));
  const start = dayList[0];
  const rows = (await env.DB.prepare("SELECT day, metric, key, n FROM m_counts WHERE day >= ?").bind(prevStart).all()).results || [];
  const series = Object.fromEntries(dayList.map((d) => [d, { day: d, pv: 0, visitors: 0, checks: 0, ok: 0, bot: 0, suspect: 0, hit: 0 }]));
  const totals = { pv: 0, visitors: 0, checks: 0, ok: 0, bot: 0, suspect: 0, hit: 0 }, prev = { pv: 0, visitors: 0, checks: 0, ok: 0 };
  const groups = { outcome: {}, shop: {}, shop_ok: {}, country: {}, ref: {}, device: {}, click: {}, event: {} };
  for (const r of rows) {
    const cur = r.day >= start, n = Number(r.n) || 0;
    // Bare-key totals only (bot/suspect also store reason breakdowns under non-empty keys — skip those here).
    const bare = r.key === "" || r.key == null;
    const k = bare && r.metric === "pv" ? "pv" : bare && r.metric === "visitors" ? "visitors" : bare && r.metric === "check" ? "checks" : bare && r.metric === "bot" ? "bot" : bare && r.metric === "suspect" ? "suspect" : bare && r.metric === "hit" ? "hit" : r.metric === "outcome" && r.key === "ok" ? "ok" : null;
    if (k) { if (cur) { totals[k] += n; if (series[r.day]) series[r.day][k] += n; } else if (k in prev) prev[k] += n; }
    if (cur && groups[r.metric]) groups[r.metric][r.key] = (groups[r.metric][r.key] || 0) + n;
  }
  const top = (o, lim) => Object.entries(o).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, lim).map(([key, n]) => ({ key, n }));
  const today = series[dayList[dayList.length - 1]];
  return {
    days, from: start, to: dayList[dayList.length - 1], generated: t, tz: "SAST (UTC+2)",
    today, totals, prev, series: dayList.map((d) => series[d]),
    outcomes: M_OUTCOMES.map((key) => ({ key, n: groups.outcome[key] || 0 })),
    shops: top(groups.shop, 12).map((s) => ({ ...s, ok: groups.shop_ok[s.key] || 0 })),
    shop_count: Object.keys(groups.shop).length,
    countries: top(groups.country, 12), referrers: top(groups.ref, 10), devices: top(groups.device, 3),
    clicks: top(groups.click, 20), events: groups.event,
  };
}

function mDeniedHtml(reason) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Private</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:20px}main{max-width:420px}h1{font-size:22px;margin:0 0 6px}p{margin:0;opacity:.75}</style></head><body><main><h1>403 · This page is private</h1><p>${escHtml(reason)}</p></main></body></html>`;
}

const mFmt = (n) => Number(n || 0).toLocaleString("en-ZA").replace(/\u00a0/g, " ");
const mPct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
function mFlag(cc) { return /^[A-Z]{2}$/.test(cc) && cc !== "XX" ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "🌐"; }
function mCountryName(cc) {
  if (cc === "XX") return "Unknown"; if (cc === "T1") return "Tor";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(cc) || cc; } catch { return cc; }
}
function mDelta(cur, prev) {
  if (!prev) return cur ? `<span class="d up">new</span>` : `<span class="d">–</span>`;
  const p = Math.round(((cur - prev) / prev) * 100);
  return `<span class="d ${p > 0 ? "up" : p < 0 ? "down" : ""}">${p > 0 ? "▲" : p < 0 ? "▼" : ""}${Math.abs(p)}%</span>`;
}
function mBars(list, { label = (k) => escHtml(k), sub = null, empty = "No data yet." } = {}) {
  if (!list.length || !list.some((x) => x.n)) return `<p class="empty">${empty}</p>`;
  const max = Math.max(...list.map((x) => x.n), 1);
  return `<ol class="bars">${list.map((x) => `<li><div class="bl"><span class="bk">${label(x.key)}</span><span class="bn num">${mFmt(x.n)}${sub ? ` <small>${sub(x)}</small>` : ""}</span></div><i style="width:${Math.max(2, (x.n / max) * 100).toFixed(1)}%"></i></li>`).join("")}</ol>`;
}
function mTicks(max) {
  const raw = Math.max(1, max / 4), p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw);
  return { step, top: Math.ceil(max / step) * step || step * 4 };
}
function mChart(series, phone = false) {
  const W = phone ? 360 : 720, H = phone ? 230 : 220, L = phone ? 30 : 36, R = 8, T = 12, B = 26, n = series.length;
  const max = Math.max(4, ...series.map((d) => Math.max(d.pv, d.visitors, d.checks)));
  const { step: tick, top: nice } = mTicks(max);
  const x = (i) => L + ((W - L - R) * (i + 0.5)) / n, y = (v) => T + (H - T - B) * (1 - v / nice), bw = Math.max(2, ((W - L - R) / n) * 0.62);
  const grid = Array.from({ length: Math.round(nice / tick) + 1 }, (_, i) => i * tick).map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="g"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" class="ax" text-anchor="end">${mFmt(v)}</text>`).join("");
  const bars = series.map((d, i) => `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${y(d.visitors).toFixed(1)}" width="${bw.toFixed(1)}" height="${(y(0) - y(d.visitors)).toFixed(1)}" rx="2" class="bv"><title>${d.day}: ${d.visitors} visitors, ${d.pv} page views, ${d.checks} checks</title></rect>`).join("");
  const line = (k, cls) => `<polyline class="${cls}" points="${series.map((d, i) => `${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(" ")}"/>` + series.map((d, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(d[k]).toFixed(1)}" r="${n > 40 || phone ? 1.6 : 2.6}" class="${cls}p"><title>${d.day}: ${d[k]} ${k === "pv" ? "page views" : "checks"}</title></circle>`).join("");
  const every = Math.ceil(n / (phone ? 5 : 8));
  const labels = series.map((d, i) => (i % every === 0 || i === n - 1) && !(i !== n - 1 && n - 1 - i < every / 2) ? `<text x="${x(i).toFixed(1)}" y="${H - 8}" class="ax" text-anchor="middle">${d.day.slice(8)}/${d.day.slice(5, 7)}</text>` : "").join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily visitors, page views and checks">${grid}${bars}${line("pv", "lp")}${line("checks", "lc")}${labels}</svg>`;
}

const M_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const mNice = (day, year) => `${+day.slice(8)} ${M_MON[+day.slice(5, 7) - 1]}${year ? " " + day.slice(0, 4) : ""}`;
function statsHtml(d, base = "", phone = false) {
  const t = d.totals, okRate = t.checks ? mPct(t.ok, t.checks) + "%" : "–";
  const shares = d.clicks.filter((c) => /^share_/.test(c.key)).reduce((a, c) => a + c.n, 0);
  const outcomeTotal = d.outcomes.reduce((a, o) => a + o.n, 0);
  const OUT = { ok: ["Price read", "o1"], noprice: ["No price found", "o2"], blocked: ["Shop blocked us", "o3"], error: ["Error", "o4"], invalid: ["Bad link", "o5"], rate_limited: ["Rate limited", "o6"] };
  const CLICK = { share: "Share (opened)", share_whatsapp: "Share → WhatsApp", share_copy: "Share → Copy link", share_more: "Share → More apps", save: "Save", compare_open: "Other shop opened (compare)", request_open: "Request a shop (opened)", saved_open: "Saved list opened", shops_open: "Shops list opened", example: "Example link", search_check: "Search → Check price history", search_open: "Search → Open at shop" };
  const EV = { request_sent: "Shop requests sent", compare_search: "Compare searches", compare_found: "Compare matches found (one per shop row)", shared_link_open: "Shared links opened", product_search: "Product searches (by name)", ask_ai: "Ask AI answers", favourite_add: "Products saved (heart)", return_visit: "Return visits (browser seen on an earlier day)",
    plan_run: "Plans made", route_link: "Box → price check (link)", route_goal: "Box → planner (goal)", route_picks: "Box → Ask AI picks", route_search: "Box → search", route_override: "Route changed by the person", example_chip: "Example tapped", deal_open: "Deal card opened", pick_history: "Pick → Check price history", plan_share: "Plan shared", plan_save: "Plan saved", js_alive: "Page script ran (real browser)" };
  const kpi = (label, v, prev, extra = "") => `<div class="kpi"><div class="kl">${label}</div><div class="kv num">${v}</div><div class="ks">${extra}${prev}</div></div>`;
  const updated = new Date(d.generated + M_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
  const range = [7, 30, 90].map((n) => `<a href="${base}/?days=${n}"${n === d.days ? ' aria-current="page"' : ""}>${n} days</a>`).join("");
  const events = Object.keys(EV).map((k) => ({ key: k, n: d.events[k] || 0 }));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Stats · ${BRAND}</title>
<style>
:root{color-scheme:light dark;--bg:#f6f6f3;--card:#fff;--ink:#16181d;--mute:#666b75;--line:#e4e4df;--acc:#1f6feb;--acc2:#e8590c;--acc3:#2f9e44;--bar:#1f6feb2b;--r:12px}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e9ebef;--mute:#9aa0ab;--line:#262a33;--acc:#5b9dff;--acc2:#ff8f4d;--acc3:#55c46b;--bar:#5b9dff33}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:20px 16px 40px}header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:16px}
h1{font-size:20px;margin:0}.sub{margin:2px 0 0;color:var(--mute);font-size:13px}h2{font-size:15px;margin:0 0 12px}
.range{display:flex;gap:4px;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:3px}.range a{padding:5px 12px;border-radius:999px;color:var(--mute);text-decoration:none;font-weight:600;font-size:13px}.range a[aria-current]{background:var(--ink);color:var(--bg)}
.num{font-variant-numeric:tabular-nums}.grid{display:grid;gap:12px}.kpis{grid-template-columns:repeat(2,1fr)}@media(min-width:760px){.kpis{grid-template-columns:repeat(3,1fr)}.two{grid-template-columns:1fr 1fr}.three{grid-template-columns:repeat(3,1fr)}}@media(min-width:1060px){.kpis{grid-template-columns:repeat(6,1fr)}}
.card,.kpi{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:14px 16px}.kl{color:var(--mute);font-size:13px}.kv{font-size:26px;font-weight:700;letter-spacing:-.01em;margin:2px 0}.ks{font-size:12px;color:var(--mute)}
.d{font-weight:600}.d.up{color:var(--acc3)}.d.down{color:var(--acc2)}section{margin-top:12px}
svg{width:100%;height:auto;display:block}.g{stroke:var(--line)}.ax{fill:var(--mute);font-size:11px}.bv{fill:var(--acc);opacity:.22}.lp{fill:none;stroke:var(--acc);stroke-width:2}.lpp{fill:var(--acc)}.lc{fill:none;stroke:var(--acc2);stroke-width:2}.lcp{fill:var(--acc2)}
.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:var(--mute);margin-top:6px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.bars{list-style:none;margin:0;padding:0;display:grid;gap:8px}.bars li{position:relative}.bl{display:flex;justify-content:space-between;gap:10px;font-size:14px;position:relative;z-index:1;padding:3px 8px}.bk{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bn{font-weight:600;white-space:nowrap}.bn small{color:var(--mute);font-weight:500}.bars i{position:absolute;inset:0 auto 0 0;background:var(--bar);border-radius:6px}
.stack{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--line);margin:4px 0 12px}.stack span{display:block;height:100%}
.o1{background:var(--acc3)}.o2{background:#f59f00}.o3{background:var(--acc2)}.o4{background:#c92a2a}.o5{background:#868e96}.o6{background:#7950f2}
.olist{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:14px}.olist li{display:flex;justify-content:space-between;gap:8px}.olist b{font-weight:600}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:7px}
.empty{color:var(--mute);margin:0;font-size:14px}footer{margin-top:18px;font-size:12px;color:var(--mute)}
</style></head><body><div class="wrap">
<header><div><h1>${BRAND} stats</h1><p class="sub">${mNice(d.from, d.from.slice(0, 4) !== d.to.slice(0, 4))} – ${mNice(d.to, true)} · change vs the ${d.days} days before</p></div><nav class="range" aria-label="Date range">${range}</nav></header>
<div class="grid kpis">
${kpi("Visitors", mFmt(t.visitors), mDelta(t.visitors, d.prev.visitors), `Today ${mFmt(d.today.visitors)} · `)}
${kpi("Page views", mFmt(t.pv), mDelta(t.pv, d.prev.pv), `Today ${mFmt(d.today.pv)} · `)}
${kpi("Price checks", mFmt(t.checks), mDelta(t.checks, d.prev.checks), `Today ${mFmt(d.today.checks)} · `)}
${kpi("Price read", okRate, "", `${mFmt(t.ok)} of ${mFmt(t.checks)} checks`)}
${kpi("Shops checked", mFmt(d.shop_count), "", "Different shop websites")}
${kpi("Shares", mFmt(shares), "", `${mFmt(d.events.shared_link_open || 0)} shared links opened`)}
</div>
<section class="card"><h2>Daily visitors, page views and checks</h2>${mChart(d.series, phone)}<div class="legend"><span><i style="background:var(--bar);outline:1px solid var(--acc)"></i>Visitors</span><span><i style="background:var(--acc)"></i>Page views</span><span><i style="background:var(--acc2)"></i>Checks</span></div></section>
<div class="grid two"><section class="card"><h2>Check outcomes</h2>${outcomeTotal ? `<div class="stack" role="img" aria-label="Check outcomes">${d.outcomes.filter((o) => o.n).map((o) => `<span class="${OUT[o.key][1]}" style="width:${((o.n / outcomeTotal) * 100).toFixed(2)}%" title="${OUT[o.key][0]}: ${o.n}"></span>`).join("")}</div><ul class="olist">${d.outcomes.map((o) => `<li><span><i class="dot ${OUT[o.key][1]}"></i>${OUT[o.key][0]}</span><b class="num">${mFmt(o.n)} <small>(${mPct(o.n, outcomeTotal)}%)</small></b></li>`).join("")}</ul>` : `<p class="empty">No checks yet.</p>`}</section>
<section class="card"><h2>Top shops</h2>${mBars(d.shops, { sub: (x) => `· ${mPct(x.ok, x.n)}% read` })}</section></div>
<div class="grid three"><section class="card"><h2>Countries</h2>${mBars(d.countries, { label: (k) => `${mFlag(k)} ${escHtml(mCountryName(k))}` })}</section>
<section class="card"><h2>Where visitors came from</h2>${mBars(d.referrers, { label: (k) => (k === "direct" ? "Direct, apps or WhatsApp" : escHtml(k)) })}</section>
<section class="card"><h2>Devices</h2>${mBars(d.devices, { label: (k) => ({ phone: "📱 Phone", desktop: "💻 Desktop", tablet: "Tablet" }[k] || escHtml(k)) })}</section></div>
<div class="grid two"><section class="card"><h2>Button clicks</h2>${mBars(d.clicks, { label: (k) => escHtml(CLICK[k] || k), empty: "No clicks yet." })}</section>
<section class="card"><h2>Other events</h2>${mBars(events.filter((e) => e.n).sort((a, b) => b.n - a.n), { label: (k) => escHtml(EV[k] || k), empty: "Nothing yet." })}</section></div>
<footer>Updated ${updated} SAST. Likely-human visitors only: ${mFmt(t.bot)} known-bot hits and ${mFmt(t.suspect || 0)} suspect hits were left out of the visitor total (${mFmt(t.hit || (t.pv + t.bot + (t.suspect || 0)))} raw hits). Days run midnight to midnight SAST. Visitors are counted once per day per device and browser, without cookies, so the range total is a sum of daily visitors. Only daily totals are stored; no IP addresses.</footer>
</div></body></html>`;
}

// ---------- the Privacy page: what we count (PR 3) ----------
// One line for each count the page sends (M_CLICKS and M_EVENTS). tests/unit/home-onebox.test.mjs fails when a name that
// the page can send is missing here (or listed here but not allowed). Counts only: no words, no links, no IDs.
// example is allowed by the Worker but the page does not send it now, so it is not listed.
const M_PRIVACY_SKIP = ["example"];
const M_PRIVACY = [
  ["js_alive", "Your browser runs our page script. We count that the script ran. This helps us tell real browsers from scrapers that only download the HTML. No fingerprint and no cookie."],
  ["route_link", "You send a product link in the box."],
  ["route_goal", "You send a goal in the box, and the box makes a shopping list."],
  ["route_picks", "You send a need with a budget in the box, and the box finds top picks."],
  ["route_search", "You send a product name in the box, and the box searches the shops."],
  ["route_override", "You tap \u201cNot what you meant?\u201d or \u201cAsk AI instead\u201d to run your words another way."],
  ["example_chip", "You tap one of the 3 example buttons under the box."],
  ["deal_open", "You tap a card in the price-drop strip."],
  ["plan_share", "You tap \u201cShare this list\u201d on a shopping list."],
  ["plan_save", "You tap \u201cSave this list\u201d on a shopping list. The list stays on your phone or computer. We do not get it."],
  ["pick_history", "You tap \u201cCheck price history\u201d on a pick in the Ask AI or list answer."],
  ["search_check", "You tap \u201cCheck price history\u201d in the search results."],
  ["search_open", "You open a shop from the search results."],
  ["compare_open", "You open another shop from \u201cOther shops\u201d."],
  ["share", "You tap Share on a result."],
  ["share_whatsapp", "You choose WhatsApp to share."],
  ["share_copy", "You choose Copy link to share."],
  ["share_more", "You choose More apps to share."],
  ["save", "You tap Save on a price check."],
  ["favourite_add", "You save a product with a heart. We do not send the product."],
  ["saved_open", "You open Saved."],
  ["shops_open", "You open \u201cShops we check\u201d."],
  ["request_open", "You open the form \u201cAsk us to add a shop\u201d."],
  ["return_visit", "You come back on another day. We count one visit a day at most. Your browser keeps the date of your first visit. We do not get it."],
];
const M_PRIVACY_SERVER = [
  "A raw page hit. We note if it looked like a real browser, a suspect scraper, or a known bot. We use the user-agent, normal browser headers, and Cloudflare bot signals when Cloudflare sends them. We store only daily totals. We never store the raw headers.",
  "A likely-human page view and visit. For a visit we make a one-way code from your IP address and browser with a secret that changes every day. We delete the code and the secret after one day. We cannot turn the code back into an IP address. We cannot follow you from one day to the next.",
  "Your country (from Cloudflare), and your device type: phone, tablet or desktop.",
  "The website you came from (the domain only).",
  "A price check, and how it ended: price found, no price, blocked, or error. We also count the shop name of the link.",
  "A product search, an Ask AI answer, a shopping list, and a search of other shops. We count each one. We do not save the words.",
  "A shared link that someone opens, and a shop request that someone sends.",
];
function privacyCounts() {
  const e = escHtml;
  return `<h2>What we count</h2>
<p>We count taps and visits as numbers for each day. We do not save the words you type, the links you paste, or who you are. A count has no name and no ID. We keep the daily totals for ${M_KEEP_DAYS} days. We do not set tracking cookies. Cloudflare Turnstile runs on forms only when it is turned on for this site. It is off unless configured.</p>
<h3>Counts the page sends when you tap</h3>
<ul id="countsPage">${M_PRIVACY.map(([n, t]) => `<li data-e="${e(n)}">${e(t)}</li>`).join("")}</ul>
<h3>Counts the server makes</h3>
<ul id="countsServer">${M_PRIVACY_SERVER.map((t) => `<li>${e(t)}</li>`).join("")}</ul>
`;
}
