// Price history end-to-end: day merge across sources, URL key forms, empty/single-point,
// outlier filter without a live price, calendar-day "older" rule, and API history joins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const DAY = 864e5;
const ago = (d) => Date.now() - d * DAY;
const live = (price, was = null, currency = "GBP") => ({ status: "ok", price, was, currency });
const snap = (days, price, currency = "GBP") => ({
  snap_ts: new Date(ago(days)).toISOString().replace(/\D/g, "").slice(0, 14),
  price, was: null, currency, status: "ok",
});
const hist = (o = {}) => ({ checks: [], snaps: [], cc: [], ...o });

describe("historyPoints: one UTC day across check / archive / Common Crawl", () => {
  test("a check and an Internet Archive copy on the same day count once (prefer check)", () => {
    const t = ago(10);
    const h = hist({
      checks: [{ ts: t + 3600e3, price: 85, currency: "GBP" }],
      snaps: [snap(10, 80)],
    });
    // Force snap onto the check's UTC day
    h.snaps[0].snap_ts = new Date(t).toISOString().replace(/\D/g, "").slice(0, 14);
    const { pts } = W.historyPoints(h, "GBP", 85);
    assert.equal(pts.length, 1);
    assert.equal(pts[0].kind, "check");
    assert.equal(pts[0].price, 85);
  });
  test("check + archive same day + one older archive: sparse (n=2), not a false full verdict", () => {
    const t = ago(5);
    const h = hist({
      checks: [{ ts: t, price: 100, currency: "GBP" }],
      snaps: [
        { snap_ts: new Date(t).toISOString().replace(/\D/g, "").slice(0, 14), price: 100, currency: "GBP", status: "ok" },
        snap(40, 100),
      ],
    });
    const j = W.judge(live(100), h);
    assert.equal(j.n, 2);
    assert.equal(j.verdict, "Seen at this price before");
  });
  test("three distinct UTC days still give a full verdict", () => {
    const h = hist({
      checks: [{ ts: ago(5), price: 100, currency: "GBP" }],
      snaps: [snap(20, 100), snap(40, 100)],
    });
    const j = W.judge(live(100), h);
    assert.equal(j.n, 3);
    assert.equal(j.verdict, "Same old price");
  });
  test("empty history and a single older point", () => {
    assert.deepEqual(W.historyPoints(hist(), "GBP", 10).pts, []);
    assert.equal(W.historyPoints(hist({ snaps: [snap(30, 10)] }), "GBP", 10).pts.length, 1);
    assert.equal(W.judge(live(10), hist()).verdict, "Not enough history");
    assert.equal(W.judge(live(10), hist({ snaps: [snap(30, 10)] })).verdict, "Seen at this price before");
  });
  test("another currency on the same day does not wipe the picked currency", () => {
    const t = ago(12);
    const h = hist({
      checks: [{ ts: t, price: 100, currency: "GBP" }, { ts: t + 1, price: 2000, currency: "ZAR" }],
    });
    const { pts, ccy } = W.historyPoints(h, "GBP", 100);
    assert.equal(ccy, "GBP");
    assert.equal(pts.length, 1);
    assert.equal(pts[0].price, 100);
  });
});

describe("archivePoints: spread without a live price", () => {
  test("outliers far from the median archive price are dropped when today is unknown", () => {
    const rows = [
      { price: 100, currency: "GBP", url: "https://www.dunelm.com/product/x", crawl: "CC-MAIN-2026-25", captured_at: ago(90), last_seen: ago(90), was: null },
      { price: 100, currency: "GBP", url: "https://www.dunelm.com/product/x", crawl: "CC-MAIN-2026-30", captured_at: ago(60), last_seen: ago(60), was: null },
      { price: 100, currency: "GBP", url: "https://www.dunelm.com/product/x", crawl: "CC-MAIN-2026-34", captured_at: ago(30), last_seen: ago(30), was: null },
      { price: 10, currency: "GBP", url: "https://www.dunelm.com/product/x", crawl: "CC-MAIN-2026-40", captured_at: ago(20), last_seen: ago(20), was: null },
    ];
    const pts = W.archivePoints(rows, ago(365), null);
    assert.deepEqual(pts.map((p) => p.price), [100, 100, 100]);
  });
  test("n=2 with [100, 1000] and no live price keeps both (cannot tell which is the outlier)", () => {
    const rows = [
      { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-1", captured_at: ago(90), last_seen: ago(90), was: null },
      { price: 1000, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-2", captured_at: ago(30), last_seen: ago(30), was: null },
    ];
    assert.deepEqual(W.archivePoints(rows, ago(365), null).map((p) => p.price).sort((a, b) => a - b), [100, 1000]);
  });
  test("mixed currencies without a live price do not corrupt each other's median", () => {
    const rows = [
      { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-1", captured_at: ago(90), last_seen: ago(90), was: null },
      { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-2", captured_at: ago(60), last_seen: ago(60), was: null },
      { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-3", captured_at: ago(30), last_seen: ago(30), was: null },
      { price: 2000, currency: "ZAR", url: "u", crawl: "CC-MAIN-2026-4", captured_at: ago(90), last_seen: ago(90), was: null },
      { price: 2000, currency: "ZAR", url: "u", crawl: "CC-MAIN-2026-5", captured_at: ago(60), last_seen: ago(60), was: null },
      { price: 10, currency: "ZAR", url: "u", crawl: "CC-MAIN-2026-6", captured_at: ago(30), last_seen: ago(30), was: null },
    ];
    const pts = W.archivePoints(rows, ago(365), null);
    assert.deepEqual(pts.filter((p) => p.currency === "GBP").map((p) => p.price), [100, 100, 100]);
    assert.deepEqual(pts.filter((p) => p.currency === "ZAR").map((p) => p.price), [2000, 2000], "ZAR outlier 10 dropped against ZAR median only");
  });
  test("with a live price the 3x rule still uses today", () => {
    const rows = [
      { price: 400, currency: "GBP", url: "https://www.dunelm.com/product/x", crawl: "CC-MAIN-2026-25", captured_at: ago(50), last_seen: ago(50), was: null },
    ];
    assert.equal(W.archivePoints(rows, ago(365), 100).length, 0);
    assert.equal(W.archivePoints(rows, ago(365), 300).length, 1);
  });
});

describe("URL keys: www, trailing slash, SKU lookup", () => {
  test("historyUrlKeys covers www and slash forms", () => {
    const k = W.historyUrlKeys("https://www.dunelm.com/product/duvet-1");
    assert.ok(k.includes("https://www.dunelm.com/product/duvet-1"));
    assert.ok(k.includes("https://dunelm.com/product/duvet-1/"));
    assert.ok(k.length <= 8);
  });
  test("storedHistory joins checks saved under a non-www / slash form", async (t) => {
    const { env, db } = testDb(t);
    const canon = "https://www.dunelm.com/product/duvet-join-1";
    const old = "https://dunelm.com/product/duvet-join-1/";
    db.prepare("INSERT INTO checks (url, ts, price, currency, source) VALUES (?, ?, 85, 'GBP', 'json-ld')").run(old, ago(10));
    db.prepare("INSERT INTO checks (url, ts, price, currency, source) VALUES (?, ?, 90, 'GBP', 'json-ld')").run(old, ago(20));
    db.prepare("INSERT INTO checks (url, ts, price, currency, source) VALUES (?, ?, 95, 'GBP', 'json-ld')").run(old, ago(30));
    const h = await W.storedHistory(env, canon);
    assert.equal(h.checks.length, 3);
    const j = W.judge(live(90), h);
    assert.equal(j.n, 3);
    assert.equal(j.verdict, "Same old price");
  });
  test("storedHistory joins Wayback snaps under a slash form", async (t) => {
    const { env, db } = testDb(t);
    const canon = "https://www.dunelm.com/product/duvet-snap-1";
    const old = "https://www.dunelm.com/product/duvet-snap-1/";
    const ts = (d) => new Date(ago(d)).toISOString().replace(/\D/g, "").slice(0, 14);
    db.prepare("INSERT INTO product_snaps (url, snap_ts, orig, price, currency, status) VALUES (?, ?, ?, 80, 'GBP', 'ok')").run(old, ts(15), old);
    db.prepare("INSERT INTO product_snaps (url, snap_ts, orig, price, currency, status) VALUES (?, ?, ?, 80, 'GBP', 'ok')").run(old, ts(45), old);
    db.prepare("INSERT INTO product_snaps (url, snap_ts, orig, price, currency, status) VALUES (?, ?, ?, 80, 'GBP', 'ok')").run(old, ts(75), old);
    const h = await W.storedHistory(env, canon);
    assert.equal(h.snaps.filter((s) => s.status === "ok").length, 3);
    assert.equal(W.judge(live(80), h).verdict, "Same old price");
  });
  test("canonicalize lowercases the host and drops a trailing slash", () => {
    assert.equal(W.canonicalize(new URL("https://WWW.Dunelm.com/product/X/")).canon, "https://www.dunelm.com/product/X");
  });
  test("historyUrlKeys keeps an http:// canonical URL so storedHistory finds the row", async (t) => {
    const { env } = testDb(t);
    const httpCanon = "http://shop.co.za/product/http-legacy-1";
    assert.ok(W.historyUrlKeys(httpCanon).includes(httpCanon));
    assert.equal(await W.recordCheck(env, httpCanon, { status: "ok", checked_at: ago(5), price: 99, was: null, currency: "ZAR", source: "json-ld", title: "X" }), true);
    const h = await W.storedHistory(env, httpCanon);
    assert.equal(h.checks.length, 1);
    assert.equal(h.checks[0].price, 99);
  });
  test("archiveLookupKeys does not look up the shop homepage for ?p= on /", () => {
    const k = W.archiveLookupKeys("https://shop.co.za/?p=12345");
    assert.ok(!k.includes("https://shop.co.za/"));
    assert.ok(!k.includes("https://www.shop.co.za/"));
    assert.ok(!k.includes("https://shop.co.za"));
  });
});

describe("archived fallback without live price: outliers do not skew", () => {
  test("a wild Common Crawl misread is filtered before the archived current is picked", () => {
    const h = hist({
      cc: [
        { price: 10, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-1", captured_at: ago(120), last_seen: ago(120), was: null },
        { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-2", captured_at: ago(90), last_seen: ago(90), was: null },
        { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-3", captured_at: ago(60), last_seen: ago(60), was: null },
        { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-4", captured_at: ago(30), last_seen: ago(30), was: null },
        { price: 100, currency: "GBP", url: "u", crawl: "CC-MAIN-2026-5", captured_at: ago(10), last_seen: ago(10), was: null },
      ],
    });
    // No live price: judge may use the latest archive point as current when there are 4+ older ones.
    const j = W.judge({ status: "blocked" }, h);
    assert.ok(j.verdict);
    assert.ok(j.low >= 50, `low should not be the outlier 10, got ${j.low}`);
  });
});

describe("deal score inherits day-deduped history", () => {
  test("same-day check+archive does not inflate the deal score sample", () => {
    const t = ago(8);
    const h = hist({
      checks: [{ ts: t, price: 100, currency: "GBP" }],
      snaps: [
        { snap_ts: new Date(t).toISOString().replace(/\D/g, "").slice(0, 14), price: 100, currency: "GBP", status: "ok" },
        snap(20, 100),
        snap(40, 100),
      ],
    });
    const j = W.judge(live(100), h);
    assert.equal(j.n, 3);
    const d = W.publicDeal(j);
    assert.ok(d);
    assert.equal(typeof d.score, "number");
  });
});

describe("chartSeries: live check already in history.checks does not double-count", () => {
  const src = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
  const m = src.match(/function chartSeries\([\s\S]*?\n\}/);
  assert.ok(m, "chartSeries found in public/result.js");
  const chartSeries = new Function(m[0] + "; return chartSeries;")();
  test("when cur is shown, today's history point is omitted from the series count", () => {
    const nowMs = Date.UTC(2026, 2, 20, 15, 0, 0);
    const todayMorning = Date.UTC(2026, 2, 20, 0, 1, 0);
    const older = Date.UTC(2026, 2, 10, 12, 0, 0);
    const pts = [
      { t: older, price: 100, kind: "check" },
      { t: todayMorning, price: 90, kind: "check" }, // already saved by apiCheck before render
    ];
    const all = chartSeries(pts, { price: 90, was: null }, nowMs);
    assert.equal(all.length, 2, "older + now only (not older + today-check + now)");
    assert.equal(all.filter((p) => p.kind === "now").length, 1);
    assert.ok(!all.some((p) => p.kind === "check" && p.t === todayMorning));
    assert.equal(`${all.length} price${all.length === 1 ? "" : "s"}`, "2 prices");
  });
  test("without cur, today's history point stays", () => {
    const nowMs = Date.UTC(2026, 2, 20, 15, 0, 0);
    const todayMorning = Date.UTC(2026, 2, 20, 0, 1, 0);
    const all = chartSeries([{ t: todayMorning, price: 90, kind: "check" }], null, nowMs);
    assert.equal(all.length, 1);
  });
});

describe("apiCheck: UTC-day cache staleness and bad checked_at", () => {
  const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  const DOH = new Set(["1.1.1.1", "dns.google", "cloudflare-dns.com"]);
  function fakeCaches(t) {
    const store = new Map();
    const url = (k) => (typeof k === "string" ? k : k.url);
    const real = globalThis.caches;
    globalThis.caches = { default: {
      match: async (k) => { const e = store.get(url(k)); return e ? new Response(e.body, { headers: e.headers }) : undefined; },
      put: async (k, r) => { store.set(url(k), { body: await r.text(), headers: Object.fromEntries(r.headers) }); },
      delete: async (k) => store.delete(url(k)),
    } };
    t.after(() => { if (real === undefined) delete globalThis.caches; else globalThis.caches = real; });
    return store;
  }
  function net(t, price = 499) {
    t.mock.method(globalThis, "fetch", async (raw) => {
      const u = new URL(typeof raw === "string" ? raw : raw.url);
      if (DOH.has(u.hostname)) return Response.json({ Status: 0, Answer: u.searchParams.get("type") === "A" ? [{ type: 1, data: "1.1.1.1" }] : [] });
      if (u.hostname === "shop.co.za") {
        return new Response(`<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Kettle", offers: { "@type": "Offer", price, priceCurrency: "ZAR" } })}</script></head><body>Kettle</body></html>`, { headers: { "content-type": "text/html" } });
      }
      return new Response("", { status: 404 });
    });
  }
  const check = (env, waits, url = "https://shop.co.za/p-day") =>
    worker.fetch(new Request("https://site.test/api/check?url=" + encodeURIComponent(url), { headers: { "user-agent": UA, "cf-connecting-ip": "203.0.113.77" } }), env, { waitUntil: (p) => waits.push(p) });

  test("a 6h cache entry from yesterday UTC (23:55) is treated as stale after midnight", async (t) => {
    const { env } = testDb(t);
    fakeCaches(t);
    net(t, 555);
    W.memCacheReset();
    const y = new Date(); y.setUTCHours(0, 0, 0, 0);
    const yesterday2355 = y.getTime() - 5 * 60e3; // 23:55 previous UTC day
    const canon = "https://shop.co.za/p-day";
    await W.cachePut(env, W.LIVE_CACHE_PREFIX + canon, {
      status: "ok", checked_at: yesterday2355, price: 111, was: null, currency: "ZAR", source: "json-ld", title: "Old",
    }, 6 * 3600e3);
    const waits = [];
    const j = await (await check(env, waits, canon)).json();
    await Promise.all(waits);
    assert.equal(j.cached, false, "yesterday's cache must be ignored after UTC midnight");
    assert.equal(j.current.price, 555);
  });
  test("malformed checked_at does not throw and is treated as stale", async (t) => {
    const { env } = testDb(t);
    fakeCaches(t);
    net(t, 777);
    W.memCacheReset();
    const canon = "https://shop.co.za/p-bad-ts";
    await W.cachePut(env, W.LIVE_CACHE_PREFIX + canon, {
      status: "ok", checked_at: "not-a-number", price: 1, was: null, currency: "ZAR", source: "json-ld", title: "Bad",
    }, 6 * 3600e3);
    const waits = [];
    const r = await check(env, waits, canon);
    const j = await r.json();
    await Promise.all(waits);
    assert.equal(r.status, 200);
    assert.equal(j.cached, false);
    assert.equal(j.current.price, 777);
  });
});

// A link that picks a size, colour or SKU finds the main page's Common Crawl prices. They may be another
// variant's, so they are labelled for the chart and never drive a verdict.
describe("size / colour / SKU links: the main page's archive prices are never evidence", () => {
  const CLEAN = "https://www.dunelm.com/product/teddy-bear-throw-1000162540", SKU = CLEAN + "?defaultSkuId=30808982";
  async function seeded(t) {
    const { env, db } = testDb(t);
    await W.ensureArchiveTables(env);
    const add = (a, b, price) => db.prepare("INSERT INTO archive_prices (product_key, captured_at, last_seen, n, price, currency, url, crawl, last_crawl) VALUES (?, ?, ?, 2, ?, 'GBP', ?, 'CC-MAIN-2026-40', 'CC-MAIN-2026-45')").run(CLEAN, ago(a), ago(b), price, CLEAN);
    add(90, 60, 20); add(50, 30, 21);
    return { env, db };
  }
  for (const [price, was] of [[40, 50], [40, null], [12, null], [20, 30]]) {
    test(`price ${price}, was ${was}: no verdict from another variant's prices`, async (t) => {
      const { env } = await seeded(t);
      const h = await W.storedHistory(env, SKU);
      assert.equal(h.cc.length, 2, "still found for the chart");
      const j = W.judge(live(price, was), h);
      assert.equal(j.verdict, "Not enough history");
      assert.equal(j.n, 0); assert.equal(j.pts.length, 0); assert.equal(j.med, undefined);
    });
  }
  test("one other-variant price gives no 1-2 price evidence either", () => {
    const row = { price: 20, currency: "GBP", captured_at: ago(40), last_seen: ago(40), url: CLEAN, other: true };
    assert.equal(W.judge(live(40, 50), hist({ cc: [row] })).verdict, "Not enough history");
    assert.equal(W.judge(live(40, 50), hist({ cc: [{ ...row, other: undefined }] })).verdict, "Likely inflated was price");
  });
  test("no live price: the main page's price is not used as this variant's price", async (t) => {
    const { env } = await seeded(t);
    assert.equal(W.judge({ status: "blocked" }, await W.storedHistory(env, SKU)).verdict, null);
  });
  test("the variant's own saved checks still give a verdict, with its own usual price", async (t) => {
    const { env, db } = await seeded(t);
    for (const d of [4, 3, 2]) db.prepare("INSERT INTO checks (url, ts, price, currency, source) VALUES (?, ?, 40, 'GBP', 'json-ld')").run(SKU, ago(d));
    const j = W.judge(live(40), await W.storedHistory(env, SKU));
    assert.equal(j.verdict, "Same old price"); assert.equal(j.med, 40); assert.equal(j.n, 3);
  });
  test("the clean link still uses them, and so does a link with only tracking words", async (t) => {
    const { env } = await seeded(t);
    for (const u of [CLEAN, W.canonicalize(new URL(CLEAN + "?rctxt=default")).canon]) {
      const j = W.judge(live(20.5), await W.storedHistory(env, u));
      assert.equal(j.verdict, "Same old price", u); assert.equal(j.n, 4);
    }
  });
  test("daily batch: rows shared by the clean link and a SKU link are marked for the SKU link only", async (t) => {
    const { env } = await seeded(t);
    await W.archiveRows(env, W.archiveLookupKeys(CLEAN), 0);
    const [res] = await env.DB.batch(W.archiveBatchStmt(env, [CLEAN, SKU], 0));
    assert.ok(W.archiveRowsFor(SKU, res.results).every((r) => r.other === true));
    assert.ok(W.archiveRowsFor(CLEAN, res.results).every((r) => !r.other));
  });
  test("archivePoints keeps the label for the chart", () => {
    const pts = W.archivePoints([{ price: 20, currency: "GBP", captured_at: ago(40), last_seen: ago(20), url: CLEAN, other: true }], ago(365), 40);
    assert.equal(pts.length, 2); assert.ok(pts.every((p) => p.other === true));
  });
});
