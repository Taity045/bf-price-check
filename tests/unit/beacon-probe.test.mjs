// The agg-stats notes say when a count started, and a key-only probe proves the beacon counts work on the live
// database without leaving a false count (POST /api/agg-stats/beacon-probe).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const KEY = "b".repeat(20) + "0123456789abcdef0123";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const auth = { authorization: "Bearer " + KEY };
function setup(t, withKey = true) {
  const { db, env } = testDb(t);
  if (withKey) env.AGG_STATS_KEY = KEY;
  W.memCacheReset(); t.after(() => W.memCacheReset());
  const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
  const call = async (path, headers = {}, method = "GET") => { const r = await worker.fetch(new Request("https://eish.veldwire.com" + path, { method, headers: { "user-agent": UA, ...headers } }), env, ctx); await Promise.all(waits.splice(0)); return r; };
  db.exec("CREATE TABLE IF NOT EXISTS m_counts (day TEXT NOT NULL, metric TEXT NOT NULL, key TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, metric, key))");
  const rows = () => db.prepare("SELECT day, metric, key, n FROM m_counts ORDER BY day, metric, key").all().map((r) => `${r.day}|${r.metric}|${r.key}|${r.n}`);
  return { db, env, call, rows };
}

describe("agg-stats notes: a zero says when tracking started", () => {
  test("no rows: 'Tracking on since <start>. None so far.' with each field's own start day", async (t) => {
    const { call } = setup(t);
    const d = await (await call("/api/agg-stats", auth)).json();
    assert.equal(d.notes.ask_ai_calls, "Tracking on since 2026-11-30. None so far.");
    assert.ok(d.notes.favourite_adds.startsWith("Tracking on since 2026-12-01. None so far. "), d.notes.favourite_adds);
    assert.ok(d.notes.return_visits.startsWith("Tracking on since 2026-12-01. None so far. "), d.notes.return_visits);
    assert.ok(!JSON.stringify(d.notes).includes("Not counted yet"));
  });
  test("with rows: 'Counted since <first day with a count>.'", async (t) => {
    const { db, call } = setup(t);
    const ins = db.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, 'event', ?, 1)");
    ins.run("2026-12-02", "favourite_add"); ins.run("2026-12-03", "return_visit"); ins.run("2026-11-30", "ask_ai");
    const d = await (await call("/api/agg-stats", auth)).json();
    assert.equal(d.notes.ask_ai_calls, "Counted since 2026-11-30.");
    assert.ok(d.notes.favourite_adds.startsWith("Counted since 2026-12-02. "));
    assert.ok(d.notes.return_visits.startsWith("Counted since 2026-12-03. "));
  });
});

describe("POST /api/agg-stats/beacon-probe (agg-stats key only)", () => {
  const P = "/api/agg-stats/beacon-probe";
  test("no key, a wrong key, GET, or no key on the worker: 404 and nothing changes", async (t) => {
    const { db, call, rows } = setup(t);
    db.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, 'event', 'favourite_add', 3)").run(W.mDay());
    const before = rows();
    for (const h of [{}, { authorization: "Bearer wrong" }, { authorization: KEY }, { "x-e2e-key": KEY }]) {
      const r = await call(P, h, "POST");
      assert.equal(r.status, 404); assert.deepEqual(await r.json(), { error: "not found" });
    }
    assert.equal((await call(P, auth, "GET")).status, 404);
    const off = setup(t, false);
    assert.equal((await off.call(P, auth, "POST")).status, 404, "no AGG_STATS_KEY on the worker: off");
    assert.deepEqual(rows(), before); assert.deepEqual(off.rows(), []);
  });
  test("empty day: both events counted through the real beacon, then removed; no row is left", async (t) => {
    const { call, rows } = setup(t);
    const r = await call(P, auth, "POST");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, result: "ok", events: { favourite_add: { counted: true, removed_again: true }, return_visit: { counted: true, removed_again: true } } });
    assert.deepEqual(rows(), [], "no net count remains");
    const d = await (await call("/api/agg-stats", auth)).json();
    assert.equal(d.totals.favourite_adds, 0); assert.equal(d.totals.return_visits, 0);
    assert.match(d.notes.favourite_adds, /^Tracking on since 2026-12-01\. None so far\./, "the probe does not start 'Counted since'");
  });
  test("real counts stay exactly as they were (no net count remains), and other rows are not touched", async (t) => {
    const { db, call, rows } = setup(t);
    const ins = db.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, ?, ?, ?)"), today = W.mDay();
    for (const [m, k, n] of [["event", "favourite_add", 3], ["event", "return_visit", 2], ["pv", "", 9], ["click", "save", 1], ["event", "ask_ai", 4]]) ins.run(today, m, k, n);
    ins.run(W.mDay(Date.now() - 864e5), "event", "favourite_add", 5);
    const before = rows();
    for (let i = 0; i < 2; i++) {
      const d = await (await call(P, auth, "POST")).json();
      assert.equal(d.ok, true); assert.equal(d.result, "ok");
    }
    assert.deepEqual(rows(), before);
    assert.ok(!/"n"|\b[0-9]+\b.*favourite/.test(JSON.stringify(await (await call(P, auth, "POST")).json())), "answers ok or fail only, no counts");
  });
  test("a beacon that does not count: fail (HTTP 500), and still no false count", async (t) => {
    const { db, call, rows } = setup(t);
    db.exec("CREATE TRIGGER no_fav BEFORE INSERT ON m_counts WHEN NEW.key = 'favourite_add' BEGIN SELECT RAISE(IGNORE); END");
    const r = await call(P, auth, "POST");
    assert.equal(r.status, 500);
    const d = await r.json();
    assert.equal(d.ok, false); assert.equal(d.result, "fail");
    assert.deepEqual(d.events.favourite_add, { counted: false, removed_again: true });
    assert.deepEqual(d.events.return_visit, { counted: true, removed_again: true });
    assert.deepEqual(rows(), []);
  });
});

describe("stats smoke: the beacon probe step (tests/helpers/beacon-probe-smoke.mjs)", async () => {
  const { beaconProbeSmoke } = await import("../helpers/beacon-probe-smoke.mjs");
  const OK = { ok: true, result: "ok", events: {} }, FAIL = { ok: false, result: "fail", events: { favourite_add: { counted: false, removed_again: false } } };
  const run = (answers, key = "k".repeat(64)) => {
    const calls = [], sleeps = [], logs = [];
    const fetchFn = async (url, init) => { calls.push([url, init.headers.authorization]); const a = answers.shift(); if (a instanceof Error) throw a; return new Response(JSON.stringify(a), { status: a.ok ? 200 : 500 }); };
    return beaconProbeSmoke({ site: "https://site.test", key, fetchFn, sleep: async (ms) => { sleeps.push(ms); }, log: (s) => logs.push(s) }).then((r) => ({ r, calls, sleeps, logs }));
  };
  test("no key: a clear 'probe skipped: no key' line, no request", async () => {
    const { r, calls, logs } = await run([], "");
    assert.equal(r.status, "skipped"); assert.equal(calls.length, 0);
    assert.equal(logs.length, 1); assert.match(logs[0], /probe skipped: no key/);
  });
  test("ok at once: one request, no wait", async () => {
    const { r, calls, sleeps } = await run([OK]);
    assert.equal(r.status, "ok"); assert.equal(r.tries, 1); assert.equal(calls.length, 1); assert.deepEqual(sleeps, []);
    assert.equal(calls[0][0], "https://site.test/api/agg-stats/beacon-probe");
  });
  test("fail, then ok: one retry after 5 s, ok", async () => {
    const { r, calls, sleeps, logs } = await run([FAIL, OK]);
    assert.equal(r.status, "ok"); assert.equal(r.tries, 2); assert.equal(calls.length, 2); assert.deepEqual(sleeps, [5000]);
    assert.ok(logs.some((l) => /^RETRY/.test(l)) && logs.some((l) => /on the retry/.test(l)));
  });
  test("fail twice (or a network error): a WARNING line, status warn, never a thrown error or a third try", async () => {
    for (const answers of [[FAIL, FAIL], [new Error("boom"), FAIL], [FAIL, new Error("boom")]]) {
      const { r, calls, sleeps, logs } = await run(answers);
      assert.equal(r.status, "warn"); assert.equal(calls.length, 2); assert.deepEqual(sleeps, [5000]);
      assert.ok(logs.some((l) => l.includes("::warning") && l.includes("WARNING:")), logs.join("\n"));
      assert.ok(!logs.some((l) => /^FAIL/.test(l)));
    }
  });
  test("stats_smoke.mjs uses this step, so a failed probe never adds to its failures", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../stats_smoke.mjs", import.meta.url), "utf8");
    assert.match(src, /await beaconProbeSmoke\(\{ site: SITE, key: process\.env\.AGG_STATS_KEY \|\| ""/);
    assert.ok(!/check\([^)]*beacon-probe[^)]*counted/.test(src));
  });
});
