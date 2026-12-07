// Post-deploy smoke test against the live site. Exits non-zero on any failure.
// Usage: node tests/smoke.mjs [BASE]   (default: the workers.dev address)
const BASE = (process.argv[2] || process.env.BASE || "https://bf-price-check.tm-deal-lab.workers.dev").replace(/\/$/, "");
const UA = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 bf-smoke" };
// Stable examples from shops that passed live tests; one ok answer is enough.
const EXAMPLES = [
  "https://www.evetech.co.za/amd-ryzen-5-5500-intel-arc-b580-budget-gaming-pc-16gb-512gb-nvme/best-pc-deal/22997",
  "https://www.mediamarkt.de/de/product/_samsung-galaxy-a57-256-gb-awesome-gray-dual-sim-3039261.html",
];
import { HOME_BUDGET, homeWeight } from "./helpers/home-weight.mjs";
import { BRAND_HTML } from "./helpers/brand.mjs";   // the name comes from src/brand.js, never a fixed string
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, pass, info = "") => { console.log(`${pass ? "PASS" : "FAIL"} ${name}${info ? " — " + info : ""}`); if (!pass) failures.push(name); };
const get = (path, init = {}) => fetch(BASE + path, { ...init, headers: { ...UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(45000) });

// 1. home page (allow a short time for the new version to reach every location)
let home = { status: "no answer" }, html = "";
for (let i = 0; i < 6; i++) {
  try { home = await get("/"); html = await home.text(); if (home.status === 200 && html.includes(BRAND_HTML)) break; } catch (e) { home = { status: String(e) }; }
  await sleep(5000);
}
check("home page answers 200", home.status === 200, `HTTP ${home.status}`);
check("home page is the app", html.includes(BRAND_HTML) && /<script src="\/app\.[0-9a-f]{10}\.js"/.test(html));
const js = html.match(/\/app\.[0-9a-f]{10}\.js/);
if (js) { const r = await get(js[0]); check("app script loads", r.ok && /javascript/.test(r.headers.get("content-type") || ""), `HTTP ${r.status}`); }

// 1a. PR2: the first-view weight of the home page, measured like the CI e2e test. A WARNING only for now: the live page is
// already over the limit (the CI page has no deal cards, the live page has 10), so a failure here would block every
// deploy. To make it fail later (when the home page is smaller): set HOME_WEIGHT_FAIL=1. HOME_BUDGET (bytes) changes the limit.
try {
  const budget = Number(process.env.HOME_BUDGET || HOME_BUDGET);
  const sizeOf = async (path) => { try { const r = await get(path, { headers: { "accept-encoding": "identity" } }); return r.ok ? (await r.arrayBuffer()).byteLength : null; } catch { return null; } };
  const htmlBytes = (await sizeOf("/")) ;
  const w = await homeWeight(htmlBytes, html, sizeOf);
  console.log("  home page first view: " + w.parts.map((x) => `${x.path} ${x.bytes}`).join(", ") + ` = ${w.total} bytes (${(w.total / 1024).toFixed(1)} KB), limit ${(budget / 1024).toFixed(0)} KB`);
  if (w.missing.length) console.log(`::warning title=Home page weight::Could not measure: ${w.missing.join(", ")}.`);
  else if (w.total > budget) {
    const msg = `The home page first view is ${(w.total / 1024).toFixed(1)} KB. The CI limit is ${(budget / 1024).toFixed(0)} KB (CI has no deal cards, so it does not see this).`;
    console.log(`::warning title=Home page weight::${msg}`);
    if (process.env.HOME_WEIGHT_FAIL === "1") check("home page weight is within the limit", false, msg);
  } else console.log("  home page weight is within the limit");
} catch (e) { console.log(`::warning title=Home page weight::The weight check could not run: ${e}`); }

// 1b. AI Shopping Assistant endpoint is there (an empty request: a plain 400, no shop search, no AI call)
try { const r = await get("/api/assist?q=&c=ZA"); const d = await r.json().catch(() => ({})); check("assistant endpoint answers", r.status === 400 && /what you need/.test(d.error || ""), `HTTP ${r.status}`); } catch (e) { check("assistant endpoint answers", false, String(e)); }
try { const r = await get("/api/assist?q=" + encodeURIComponent("write a python script to sort a list") + "&c=ZA"); const d = await r.json().catch(() => ({})); check("assistant blocks off-topic requests before any AI call", r.status === 400 && d.blocked === "off-topic" && d.error === "Ask about a product to buy, like a laptop, phone, or running watch.", `HTTP ${r.status} ${JSON.stringify(d).slice(0, 120)}`); } catch (e) { check("assistant blocks off-topic requests before any AI call", false, String(e)); }

// 2. a live price check
let checked = null;
for (const url of EXAMPLES) {
  try {
    const r = await get("/api/check?url=" + encodeURIComponent(url));
    const d = await r.json();
    console.log(`  ${new URL(url).hostname}: HTTP ${r.status}, status ${d.current && d.current.status}, price ${d.current && d.current.price} ${d.current && d.current.currency}${d.cached ? " (cached)" : ""}`);
    if (r.status === 200 && d.current && d.current.status === "ok" && d.current.price > 0) { checked = d; break; }
  } catch (e) { console.log(`  ${url}: ${e}`); }
}
check("/api/check returns a price for a known product", !!checked);

// 3. input validation
const priv = await get("/api/check?url=" + encodeURIComponent("http://127.0.0.1/admin"));
check("/api/check refuses a private address (400)", priv.status === 400, `HTTP ${priv.status}`);
const form = await get("/api/request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ shop: "" }) });
check("/api/request refuses bad input (400)", form.status === 400, `HTTP ${form.status}`);
const badJson = await get("/api/request", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
check("/api/request refuses broken JSON (400)", badJson.status === 400, `HTTP ${badJson.status}`);

// 4. archive prices: the load endpoint is hidden without its key; the stats answer
const load = await get("/api/admin/archive-load", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer wrong-key-for-smoke-test-0000000000000" }, body: JSON.stringify({ rows: [] }) });
check("/api/admin/archive-load is hidden without the key (404)", load.status === 404, `HTTP ${load.status}`);
const ast = await get("/api/archive-stats");
const astJ = await ast.json().catch(() => null);
check("/api/archive-stats answers", ast.status === 200 && astJ && typeof astJ.rows === "number", `HTTP ${ast.status}${astJ ? `, ${astJ.rows} rows` : ""}`);
// 5. AB-5: the aggregate stats route is hidden without its key
for (const h of [{}, { authorization: "Bearer wrong-key-for-smoke-test-0000000000000" }]) { const a = await get("/api/agg-stats", { headers: h }); check("/api/agg-stats is hidden without the key (404)", a.status === 404, `HTTP ${a.status}`); }
if (checked) check("/api/check has the Common Crawl history list", Array.isArray(checked.history && checked.history.cc));

if (failures.length) { console.error(`\nSMOKE TEST FAILED on ${BASE}: ${failures.join("; ")}`); process.exit(1); }
console.log(`\nSmoke test passed on ${BASE}`);
