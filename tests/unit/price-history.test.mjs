// Price history end-to-end: day merge across sources, URL key forms, empty/single-point,
// outlier filter without a live price, calendar-day "older" rule, and API history joins.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";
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
