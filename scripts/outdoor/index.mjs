#!/usr/bin/env node
// Daily job for the outdoor shop index (src/outdoor.js). For Outdoor Warehouse and Sportsmans Warehouse:
//   1. read robots.txt (one GET). Stop for that shop when it is not plain text, shows a bot check, or disallows the sitemap
//      or the product pages. No bypass.
//   2. read the sitemap that robots.txt names (one GET) and take the product links.
//   3. ask the Worker which links it has (GET /api/admin/outdoor-index?shop=), and send only the new links and the
//      removed ones (POST, 300 at a time, a pause between calls). A normal day is a few dozen links.
// It never opens a search page and never reads a product page (the Worker reads a price only when a search needs it).
// Key: ARCHIVE_LOAD_KEY (the same key as the archive loader), never printed.
//   node scripts/outdoor/index.mjs sync --endpoint https://eish.veldwire.com/api/admin/outdoor-index [--shops ow,swh] [--dry]
import { pathToFileURL } from "node:url";
import { OUT_SITES, outParseSitemap, outRobotsAllows, outRobotsSitemaps } from "../../src/outdoor_sitemap.js";

// The same name as the Worker's other shop readers (src/compare.js CMP_UA).
export const UA = "DealOrDud-PriceCompare/1.0 (+https://eish.veldwire.com; compares one product's price when a shopper asks)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What to send: new links, and links to remove. Removal only when the sitemap looks complete (at least 80% of
// what we have), so a half-empty sitemap never empties the index.
export function planSync(parsed, current) {
  const have = new Set(current), want = new Set(parsed.map((r) => r.slug));
  const add = parsed.filter((r) => !have.has(r.slug)).map((r) => [r.slug, r.lastmod]);
  const gone = current.filter((s) => !want.has(s));
  const complete = !current.length || want.size >= 0.8 * current.length;
  return { add, del: complete ? gone : [], skippedDel: complete ? 0 : gone.length };
}

// Read robots.txt and the sitemap of one shop. Returns { ok: true, rows } or { ok: false, why }.
export async function readSite(site, fetchFn = fetch, log = () => {}) {
  const get = async (url, accept) => {
    const r = await fetchFn(url, { headers: { "user-agent": UA, accept }, redirect: "follow", signal: AbortSignal.timeout(60000) });
    const body = await r.text();
    return { status: r.status, type: r.headers.get("content-type") || "", waf: r.headers.get("x-amzn-waf-action") || "", body };
  };
  const bad = (r, kind) => r.waf || r.status !== 200 || (kind === "text" && !/text\/plain/i.test(r.type)) || (kind === "xml" && !/xml/i.test(r.type)) || /captcha|are you a robot|access denied|challenge/i.test(r.body.slice(0, 2000));
  const rb = await get(site.base + "/robots.txt", "text/plain");
  if (bad(rb, "text")) return { ok: false, why: `robots.txt is not readable (HTTP ${rb.status}${rb.waf ? ", bot check " + rb.waf : ""}); stopped, no bypass` };
  const maps = outRobotsSitemaps(rb.body).filter((u) => { try { return new URL(u).hostname.replace(/^www\./, "") === site.host; } catch { return false; } });
  const url = maps[0] || site.base + "/sitemap.xml";
  const path = new URL(url).pathname + new URL(url).search;
  if (!outRobotsAllows(rb.body, path)) return { ok: false, why: `robots.txt disallows the sitemap ${path}; stopped` };
  if (!outRobotsAllows(rb.body, "/product/x/")) return { ok: false, why: "robots.txt disallows the product pages; stopped" };
  await sleep(site.delay ?? 3000);
  const sm = await get(url, "*/*") /* the shop answers 404 to Accept: application/xml */;
  if (bad(sm, "xml")) return { ok: false, why: `the sitemap is not readable (HTTP ${sm.status}${sm.waf ? ", bot check" : ""}); stopped` };
  const rows = outParseSitemap(sm.body, site.base);
  log(`${site.id}: sitemap ${url} -> ${rows.length} product links`);
  if (rows.length < 100) return { ok: false, why: `only ${rows.length} product links in the sitemap; stopped (nothing sent)` };
  return { ok: true, rows };
}

async function worker(fetchFn, endpoint, key, method, body, qs = "") {
  const r = await fetchFn(endpoint + qs, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json", "user-agent": UA }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}

export async function sync({ endpoint, key, shops, dry = false, fetchFn = fetch, pause = 400, delay = 3000, log = console.log }) {
  const report = [];
  for (const site of OUT_SITES.filter((s) => !shops || shops.includes(s.id))) {
    const read = await readSite({ ...site, delay }, fetchFn, log);
    if (!read.ok) { log(`${site.id}: ${read.why}`); report.push({ shop: site.id, stopped: read.why }); continue; }
    const cur = dry && !key ? { status: 200, d: { slugs: [] } } : await worker(fetchFn, endpoint, key, "GET", null, "?shop=" + site.id);
    if (cur.status !== 200) { log(`${site.id}: the Worker answered HTTP ${cur.status} for the list`); report.push({ shop: site.id, stopped: "worker HTTP " + cur.status }); continue; }
    const plan = planSync(read.rows, cur.d.slugs || []);
    log(`${site.id}: have ${(cur.d.slugs || []).length}, sitemap ${read.rows.length}: add ${plan.add.length}, remove ${plan.del.length}${plan.skippedDel ? ` (not removed: sitemap looks incomplete, ${plan.skippedDel} links)` : ""}`);
    const sent = { add: 0, del: 0 };
    if (!dry) {
      for (let i = 0; i < plan.add.length; i += 300) {
        const r = await worker(fetchFn, endpoint, key, "POST", { shop: site.id, add: plan.add.slice(i, i + 300) });
        if (r.status === 429) { log(`${site.id}: the daily cap is reached; the rest follows tomorrow`); break; }
        if (r.status !== 200) throw new Error(`${site.id}: the Worker answered HTTP ${r.status}`);
        sent.add += Math.min(300, plan.add.length - i); await sleep(pause);
      }
      for (let i = 0; i < plan.del.length; i += 300) {
        const r = await worker(fetchFn, endpoint, key, "POST", { shop: site.id, del: plan.del.slice(i, i + 300) });
        if (r.status === 429) { log(`${site.id}: the daily cap is reached; the rest follows tomorrow`); break; }
        if (r.status !== 200) throw new Error(`${site.id}: the Worker answered HTTP ${r.status}`);
        sent.del += Math.min(300, plan.del.length - i); await sleep(pause);
      }
    }
    report.push({ shop: site.id, sitemap: read.rows.length, had: (cur.d.slugs || []).length, add: plan.add.length, del: plan.del.length, sent, dry });
    await sleep(delay);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), arg = (k) => { const i = a.indexOf("--" + k); return i >= 0 ? a[i + 1] : undefined; };
  if (a[0] !== "sync") { console.error("usage: node scripts/outdoor/index.mjs sync --endpoint URL [--shops ow,swh] [--dry]"); process.exit(2); }
  const key = process.env.ARCHIVE_LOAD_KEY || "";
  if (!key && !a.includes("--dry")) { console.error("ARCHIVE_LOAD_KEY is not set"); process.exit(2); }
  const report = await sync({ endpoint: arg("endpoint"), key, shops: arg("shops") ? arg("shops").split(",") : null, dry: a.includes("--dry") });
  console.log(JSON.stringify(report));
}
