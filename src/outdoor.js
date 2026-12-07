// Outdoor shop index (Outdoor Warehouse, Sportsmans Warehouse): shops whose robots.txt asks tools not to use their
// search. We never call that search. A daily job (scripts/outdoor/index.mjs, .github/workflows/outdoor-index.yml)
// reads each shop's published product sitemap and sends the product links here (D1 table outdoor_index).
// A search finds the links whose words match, then reads the price from the product page (robots.txt allows
// those pages), only for the best few matches, and keeps it 12 hours. A product with no fresh real price is not shown.
// The pure parts (sitemap, product page, robots) are in src/outdoor_sitemap.js.

const OUT_FRESH_MS = 12 * 3600e3;       // a price we read is used for 12 hours
const OUT_TOP = 6;                      // product pages read for one search (best matches only)
const OUT_CAND = 300;                   // links the word match may return
const OUT_PAGE_BYTES = 65536;           // the price block is in the first 15 KB of the page: read no more
const OUT_ADMIN_ROWS = 300;             // links in one admin call
const OUT_DAILY_CAP = 25000;            // rows written per day by the admin call: links plus their words (D1 free plan: 100,000 rows a day for everything)
const OUT_IDS = ["ow", "swh"];

let outEnv = null, outTablesReady = false;

// A shop whose index is empty is "dormant": not searched, not listed, no "none" row (the index is loaded by a job that may
// not run). One cheap check for both shops (1 row read each, no table scan), kept 5 minutes in memory; a missing table
// counts as empty (nothing is created here). Once the index has rows the shop is back, with no code change.
// Before the first check every shop counts as live (unit tests of the plan alone); the Worker checks before each search.
const OUT_LIVE_TTL = 300e3;
let outLive = null, outLivePending = null;
const outIsLive = (id) => !outLive || outLive[id] !== false;
const outLiveReset = () => { outLive = null; outLivePending = null; };
async function outLiveCheck(env) {
  if (outLive && Date.now() - outLive.at < OUT_LIVE_TTL) return;
  if (!outLivePending) {
    outLivePending = (async () => {
      const next = { at: Date.now() };
      try {
        const rs = await env.DB.batch(OUT_IDS.map((id) => env.DB.prepare("SELECT 1 AS n FROM outdoor_index WHERE shop = ? LIMIT 1").bind(id)));
        OUT_IDS.forEach((id, i) => { next[id] = ((rs[i] && rs[i].results) || []).length > 0; });
      } catch { OUT_IDS.forEach((id) => { next[id] = false; }); }
      outLive = next;
    })().finally(() => { outLivePending = null; });
  }
  await outLivePending;
}
// The shop adapters get (shop, q) and no env: the Worker hands over its bindings once per request.
const cmpIdxBind = (env) => { outEnv = env; };

async function ensureOutdoorTables(env) {
  if (outTablesReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS outdoor_index (shop TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, lastmod TEXT, name TEXT, brand TEXT, price REAL, in_stock INTEGER, price_at INTEGER, PRIMARY KEY (shop, slug)) WITHOUT ROWID"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS outdoor_tok (shop TEXT NOT NULL, tok TEXT NOT NULL, slug TEXT NOT NULL, PRIMARY KEY (shop, tok, slug)) WITHOUT ROWID"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS outdoor_load (day TEXT PRIMARY KEY, written INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0)"),
  ]);
  outTablesReady = true;
}

// SQL words for a search: the main words (not colours or sizes), each with the other spellings of its group
// ("headlamp" / "headtorch" / "head lamp"), plural cut off. Each word must be in the link words.
function outWordGroups(q, shop) {
  const base0 = typeof srchSplit === "function" ? srchSplit(q).core : cmpNorm(q).split(" ");
  // "head lamp" and "headlamp" are one word group (the links hold the joined form as one word)
  const base = [];
  for (let i = 0; i < base0.length; i++) {
    const a = String(base0[i]).toLowerCase(), b = String(base0[i + 1] || "").toLowerCase().replace(/s$/, "");
    if (/^(head|back|sleeping|cooler|cool|camp|water|hand)$/.test(a) && /^(lamp|torch|pack|bag|box|bottle|light|chair|table|stove)$/.test(b)) { base.push(a + b); i++; }
    else base.push(base0[i]);
  }
  const groups = [];
  for (const raw of base) {
    const w = String(raw).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (w.length < 3 || ["for", "with", "and", "the"].includes(w) || (shop && shop.catWords && shop.catWords.includes(w))) continue;
    const alts = new Set([w, ...((typeof SRCH_SYN_OF !== "undefined" && SRCH_SYN_OF.get(w)) || [])]);
    const g = new Set();
    for (const a of alts) {
      const s = a.length > 3 && a.endsWith("s") ? a.slice(0, -1) : a;
      g.add(s);
      const j = s.match(/^(head|back|sleeping|cooler|cool|camp|water|hand)(lamp|torch|pack|bag|box|bottle|light|chair|table|stove)$/);
      if (j) g.add(j[1] + " " + j[2]);
    }
    groups.push([...g].slice(0, 4));
    if (groups.length >= 4) break;
  }
  return groups;
}

// Read the start of a product page (the price block is in the first KB) and stop.
async function outReadHead(r, max = OUT_PAGE_BYTES) {
  if (!r.body) return "";
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = "", bytes = 0;
  try {
    while (bytes < max) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length; text += dec.decode(value, { stream: true });
      if (/"@type"\s*:\s*"Product"[\s\S]*?<\/script>/.test(text)) break;     // the whole price block is in
    }
  } finally { try { await reader.cancel(); } catch {} }
  return text;
}

// One product page: { name, brand, price, in_stock } or null (no real price). A bot check is an error for the shop.
async function outReadPrice(shop, slug, rules) {
  const url = outProductUrl(shop.base, slug), path = new URL(url).pathname;
  if (rules && !robotsAllows(rules, path)) return { skip: "robots" };
  let r;
  try { r = await cmpFetch(url, { accept: "text/html", timeout: 5000 }); }
  catch (e) { if (e instanceof CmpError && e.kind === "blocked") throw e; if (e instanceof CmpError && /HTTP 40[04]|HTTP 410/.test(e.message)) return { skip: "gone" }; return { skip: "error" }; }
  if (r.status !== 200 || r.headers.get("x-amzn-waf-action")) { await r.body?.cancel(); throw new CmpError("bot check", "blocked"); }
  const p = outProductPage(await outReadHead(r));
  return p || { skip: "no price" };
}

// Remove links and their words (the words are found again from the link, so no scan is needed)
async function outDelete(env, shopId, slugs) {
  const toks = JSON.stringify(slugs.map((sl) => [sl, ...outTokens(sl)]));
  const res = await env.DB.batch([
    env.DB.prepare("DELETE FROM outdoor_tok WHERE (shop, tok, slug) IN (SELECT ?, t.value, json_extract(j.value, '$[0]') FROM json_each(?) j, json_each(j.value) t WHERE t.key > 0)").bind(shopId, toks),
    env.DB.prepare("DELETE FROM outdoor_index WHERE shop = ? AND slug IN (SELECT value FROM json_each(?))").bind(shopId, JSON.stringify(slugs)),
  ]);
  return res.reduce((n, r) => n + Number((r.meta && r.meta.changes) || 0), 0);
}

// Indexed prefilter (table outdoor_tok, one row for each whole word of a link): a link must have, for each word group,
// one of its words (or the plural). Only those links are read: no scan of the whole index.
function outCandSql(shop, groups) {
  const wordsOf = (g) => [...new Set(g.flatMap((a) => { const f = a.split(" ")[0]; return [f, f + "s", f + "es"]; }))];
  const parts = groups.map((g) => `SELECT slug FROM outdoor_tok WHERE shop = ? AND tok IN (${wordsOf(g).map(() => "?").join(",")})`);
  const binds = [shop.id, ...groups.flatMap((g) => [shop.id, ...wordsOf(g)]), OUT_CAND];
  return { sql: `SELECT slug, title, name, brand, price, in_stock, price_at FROM outdoor_index WHERE shop = ? AND slug IN (${parts.join(" INTERSECT ")}) ORDER BY length(title), slug LIMIT ?`, binds };
}

async function outSearch(shop, q) {
  const env = outEnv;
  if (!env || !env.DB) throw new CmpError("no shop index", "error");
  await ensureOutdoorTables(env);
  const groups = outWordGroups(q, shop);
  if (!groups.length) return [];
  const { sql, binds } = outCandSql(shop, groups);
  const rs = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  if (!rs.length) return [];
  // Order the best matches with the same rules as the answer (src/search.js). The stand-in price (the name length) only
  // orders equal matches shortest first (the product before its accessories); it is never shown.
  const t = Date.now(), bySlug = new Map(rs.map((x) => [x.slug, x]));
  const probe = rs.map((x) => ({ title: x.name || x.title, price: Math.max(1, (x.name || x.title).length), in_stock: true, url: outProductUrl(shop.base, x.slug) }));
  const best = srchFilter(q, shop, probe, {}).slice(0, OUT_TOP);
  const rb = await cmpRobotsRules(env, shop.base);
  if (rb.retry) throw new CmpError("robots.txt not available", "error");
  const out = [];
  const fresh = (x) => x.price > 0 && x.price_at && t - x.price_at < OUT_FRESH_MS;
  const todo = [];
  for (const b of best) {
    const slug = b.url.slice((shop.base + "/product/").length).replace(/\/$/, "");
    const row = bySlug.get(slug); if (!row) continue;
    if (fresh(row)) out.push({ title: row.name || row.title, brand: row.brand, price: row.price, was: null, url: b.url, in_stock: row.in_stock !== 0, gtins: [] });
    else todo.push({ slug, row, url: b.url });
  }
  // Read the stale ones: 3 at a time, with a short pause between the starts (polite to the shop)
  let blocked = null;
  const one = async (x) => {
    let p; try { p = await outReadPrice(shop, x.slug, rb.rules); } catch (e) { if (e instanceof CmpError && e.kind === "blocked") blocked = e; return; }
    if (p.skip === "gone") { await outDelete(env, shop.id, [x.slug]).catch(() => {}); return; }
    if (p.skip) { await env.DB.prepare("UPDATE outdoor_index SET price = NULL, price_at = NULL WHERE shop = ? AND slug = ?").bind(shop.id, x.slug).run().catch(() => {}); return; }
    await env.DB.prepare("UPDATE outdoor_index SET name = ?, brand = ?, price = ?, in_stock = ?, price_at = ? WHERE shop = ? AND slug = ?").bind(p.name, p.brand, p.price, p.in_stock ? 1 : 0, Date.now(), shop.id, x.slug).run().catch(() => {});
    out.push({ title: p.name, brand: p.brand, price: p.price, was: null, url: x.url, in_stock: p.in_stock, gtins: [] });
  };
  for (let i = 0; i < todo.length && !blocked; i += 3) {
    const grp = todo.slice(i, i + 3);
    await Promise.all(grp.map((x, k) => new Promise((ok) => setTimeout(ok, k * 250)).then(() => one(x))));
  }
  if (blocked && !out.length) throw blocked;
  return out;
}

// ---- admin: GET ?shop=ow lists the links we have; POST { shop, add: [[slug, lastmod]], del: [slug] } changes them.
// Same key as the archive loader (ARCHIVE_LOAD_KEY). 404 without it.
async function apiOutdoorIndex(req, env) {
  if (!env.ARCHIVE_LOAD_KEY || String(env.ARCHIVE_LOAD_KEY).length < 32) return json({ error: "not found" }, 404);
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ") || !timingSafeEq(auth.slice(7), env.ARCHIVE_LOAD_KEY)) return json({ error: "not found" }, 404);
  await ensureOutdoorTables(env);
  const url = new URL(req.url);
  if (req.method === "GET") {
    const shop = url.searchParams.get("shop");
    if (!OUT_IDS.includes(shop)) return json({ error: "unknown shop" }, 400);
    const rows = (await env.DB.prepare("SELECT slug FROM outdoor_index WHERE shop = ?").bind(shop).all()).results || [];
    return json({ shop, count: rows.length, slugs: rows.map((r) => r.slug) }, 200, { "cache-control": "no-store" });
  }
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body;
  try { const t = await req.text(); if (t.length > 120000) return json({ error: "too large" }, 413); body = JSON.parse(t); } catch { return json({ error: "bad json" }, 400); }
  if (!body || !OUT_IDS.includes(body.shop)) return json({ error: "unknown shop" }, 400);
  const add = (Array.isArray(body.add) ? body.add : []).filter((r) => Array.isArray(r) && /^[a-z0-9][a-z0-9-]{1,150}$/.test(r[0])).map((r) => [r[0], /^\d{4}-\d{2}-\d{2}$/.test(r[1] || "") ? r[1] : null]);
  const del = (Array.isArray(body.del) ? body.del : []).filter((s) => typeof s === "string" && /^[a-z0-9][a-z0-9-]{1,150}$/.test(s));
  if (add.length > OUT_ADMIN_ROWS || del.length > OUT_ADMIN_ROWS || (!add.length && !del.length)) return json({ error: `send 1 to ${OUT_ADMIN_ROWS} links` }, 400);
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  const used = (await env.DB.prepare("SELECT written FROM outdoor_load WHERE day = ?").bind(day).first())?.written || 0;
  const cost = add.reduce((n, [sl]) => n + 1 + outTokens(sl).length, 0) + del.reduce((n, sl) => n + 1 + outTokens(sl).length, 0);   // links and their words
  if (used + cost > OUT_DAILY_CAP) return json({ error: "daily load cap reached", day, written_today: used, cap: OUT_DAILY_CAP }, 429);
  let written = 0;
  if (add.length) {
    // one statement for all links (json_each): D1 allows 100 bound values per statement. A link we have keeps its price (the sitemap date changes every day, so it is not written again).
    const arr = JSON.stringify(add.map(([s, l]) => ({ s, l, t: outSlugTitle(s) })));
    const toks = JSON.stringify(add.map(([s]) => [s, ...outTokens(s)]));
    const res = await env.DB.batch([
      env.DB.prepare("INSERT INTO outdoor_index (shop, slug, title, lastmod) SELECT ?, json_extract(value, '$.s'), json_extract(value, '$.t'), json_extract(value, '$.l') FROM json_each(?) WHERE true ON CONFLICT(shop, slug) DO NOTHING").bind(body.shop, arr),
      env.DB.prepare("INSERT INTO outdoor_tok (shop, tok, slug) SELECT ?, t.value, json_extract(j.value, '$[0]') FROM json_each(?) j, json_each(j.value) t WHERE t.key > 0 ON CONFLICT(shop, tok, slug) DO NOTHING").bind(body.shop, toks),
    ]);
    written += res.reduce((n, r) => n + Number((r.meta && r.meta.changes) || 0), 0);
  }
  if (del.length) written += await outDelete(env, body.shop, del);
  outLiveReset();     // the shop may have rows now: check again at the next search
  await env.DB.prepare("INSERT INTO outdoor_load (day, written, requests) VALUES (?, ?, 1) ON CONFLICT(day) DO UPDATE SET written = outdoor_load.written + excluded.written, requests = outdoor_load.requests + 1").bind(day, written).run();
  return json({ shop: body.shop, written, cap_left: Math.max(0, OUT_DAILY_CAP - used - written) });
}
