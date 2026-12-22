// AB-5: GET /api/agg-stats?days=N: read-only daily totals behind a bearer key (404 without it), aggregate only.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const KEY = "k".repeat(20) + "0123456789abcdef0123";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const HUMAN = { "user-agent": UA, "accept-language": "en-ZA,en;q=0.9" };
function setup(t, withKey = true) {
  const { db, env } = testDb(t);
  if (withKey) env.AGG_STATS_KEY = KEY;
  W.memCacheReset(); t.after(() => W.memCacheReset());
  const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
  const call = async (path, headers = {}, method = "GET") => { const r = await worker.fetch(new Request("https://site.test" + path, { method, headers: { ...HUMAN, ...headers } }), env, ctx); await Promise.all(waits.splice(0)); return r; };
  db.exec("CREATE TABLE IF NOT EXISTS m_counts (day TEXT NOT NULL, metric TEXT NOT NULL, key TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, metric, key))");
  return { db, env, call };
}
const auth = { authorization: "Bearer " + KEY };
// home audit PR 1 + bot telemetry: measure events, button counts, bots/suspects/raw_hits (human_clicks is derived)
const NEW = ["bots", "suspects", "raw_hits", ...W.M_MEASURE, ...W.M_CLICKS.map((k) => k + "_clicks")];
const ZERO = Object.fromEntries([...NEW, "human_clicks"].map((f) => [f, 0]));

describe("AB-5: /api/agg-stats", () => {
  test("no key, a wrong key, a short key on the worker or another method: 404 (the same as no page)", async (t) => {
    const { call } = setup(t);
    for (const h of [{}, { authorization: "Bearer wrong" }, { authorization: KEY }, { authorization: "Basic " + KEY }]) {
      const r = await call("/api/agg-stats", h);
      assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: "not found" });
    }
    assert.equal((await call("/api/agg-stats", auth, "POST")).status, 404);
    const off = setup(t, false);
    assert.equal((await off.call("/api/agg-stats", auth)).status, 404, "no AGG_STATS_KEY on the worker: off");
  });
  test("with the key: one row per day (SA time), totals, and nothing personal", async (t) => {
    const { db, call } = setup(t);
    const today = W.mDay(), yday = W.mDay(Date.now() - 864e5), old = W.mDay(Date.now() - 20 * 864e5);
    const ins = db.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, ?, ?, ?)");
    for (const [d, m, k, n] of [[today, "visitors", "", 5], [today, "pv", "", 9], [today, "event", "product_search", 4], [today, "event", "ask_ai", 2], [today, "check", "", 3],
      [yday, "visitors", "", 7], [yday, "pv", "", 11], [yday, "event", "product_search", 1], [today, "ref", "reddit.com", 2], [today, "country", "ZA", 5], [today, "shop", "takealot.com", 3], [old, "pv", "", 100]]) ins.run(d, m, k, n);
    const r = await call("/api/agg-stats", auth);
    assert.equal(r.status, 200); assert.match(r.headers.get("cache-control"), /no-store/);
    const d = await r.json();
    assert.equal(d.days, 7); assert.equal(d.daily.length, 7); assert.equal(d.to, today); assert.equal(d.timezone, "Africa/Johannesburg");
    assert.deepEqual(d.daily[6], { date: today, visitors: 5, page_views: 9, searches: 4, ask_ai_calls: 2, checks: 3, favourite_adds: 0, return_visits: 0 , ...ZERO });
    assert.deepEqual(d.daily[5], { date: yday, visitors: 7, page_views: 11, searches: 1, ask_ai_calls: 0, checks: 0, favourite_adds: 0, return_visits: 0 , ...ZERO });
    assert.deepEqual(d.totals, { visitors: 12, page_views: 20, searches: 5, ask_ai_calls: 2, checks: 3, favourite_adds: 0, return_visits: 0 , ...ZERO }, "the 20-day-old row is not in 7 days");
    assert.ok(!/reddit|"ZA"|takealot|\bip\b|user.?agent|email/i.test(JSON.stringify(d.daily) + JSON.stringify(d.totals)));
    assert.equal(Object.keys(d.daily[0]).slice(0, 8).join(","), "date,visitors,page_views,searches,ask_ai_calls,checks,favourite_adds,return_visits", "the old fields come first, in the same order");
    assert.ok(d.schema && d.schema.visitors === "likely_human");
    assert.ok(d.notes.bots && d.notes.suspects && d.notes.js_alive);
    assert.equal(Object.keys(d.daily[0]).length, 8 + NEW.length + 1); // + human_clicks
    const d30 = await (await call("/api/agg-stats?days=30", auth)).json();
    assert.equal(d30.daily.length, 30); assert.equal(d30.totals.page_views, 120);
  });
  test("days must be 1 to 90", async (t) => {
    const { call } = setup(t);
    for (const q of ["0", "91", "abc", "7.5", "-1"]) assert.equal((await call("/api/agg-stats?days=" + q, auth)).status, 400, q);
    assert.equal((await (await call("/api/agg-stats?days=1", auth)).json()).daily.length, 1);
    assert.equal((await (await call("/api/agg-stats?days=90", auth)).json()).daily.length, 90);
  });
  test("an Ask AI answer adds one ask_ai count (aggregate only), a bot does not", async (t) => {
    const { db, call } = setup(t);
    const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
    const real = globalThis.fetch; globalThis.fetch = async () => new Response("no", { status: 599 }); t.after(() => { globalThis.fetch = real; });
    const r = await call("/api/assist?q=" + encodeURIComponent("good kettle under R1000") + "&c=ZA");
    assert.equal(r.status, 200);
    const n = () => (db.prepare("SELECT n FROM m_counts WHERE metric = 'event' AND key = 'ask_ai'").get() || {}).n || 0;
    assert.equal(n(), 1);
    await worker.fetch(new Request("https://site.test/api/assist?q=good+kettle+under+R900&c=ZA", { headers: { "user-agent": "curl/8.0" } }), {}, { waitUntil() {} }).catch(() => {});
    assert.equal(n(), 1);
  });
});
