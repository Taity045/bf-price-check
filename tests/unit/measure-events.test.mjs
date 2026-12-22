// Home audit PR 1 (measure): count-only events through /api/m (M_EVENTS) and m_counts, plan_run counted by the
// server, and the new agg-stats fields (the events and the 12 stored button counts) with "Tracking on since" notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const KEY = "m".repeat(20) + "0123456789abcdef0123";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const HUMAN = { "user-agent": UA, "accept-language": "en-ZA,en;q=0.9" };
const PAGE_EVENTS = ["route_link", "route_goal", "route_picks", "route_search", "route_override", "example_chip", "deal_open", "pick_history", "plan_share", "plan_save"];
function setup(t, extra = {}) {
  const { db, env } = testDb(t);
  Object.assign(env, { AGG_STATS_KEY: KEY }, extra);
  W.memCacheReset(); t.after(() => W.memCacheReset());
  const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
  const call = async (path, { headers = {}, method = "GET", body } = {}) => { const r = await worker.fetch(new Request("https://eish.veldwire.com" + path, { method, body, headers: { ...HUMAN, ...headers } }), env, ctx); await Promise.all(waits.splice(0)); return r; };
  const beacon = (name, headers = {}) => call("/api/m", { method: "POST", body: name, headers: { origin: "https://eish.veldwire.com", ...headers } });
  const n = (metric, key) => (db.prepare("SELECT SUM(n) AS n FROM m_counts WHERE metric = ? AND key = ?").get(metric, key) || {}).n || 0;
  return { db, env, ctx, waits, call, beacon, n };
}

describe("measure: the allowlist", () => {
  test("every new page event is allowed and stored as one daily event count; plan_run is server-only", async (t) => {
    assert.deepEqual(W.M_MEASURE, ["plan_run", ...PAGE_EVENTS, "js_alive"]);
    for (const k of [...PAGE_EVENTS, "js_alive"]) assert.ok(W.M_EVENTS.includes(k) && !W.M_CLICKS.includes(k), k);
    assert.ok(!W.M_EVENTS.includes("plan_run"), "the page cannot send plan_run");
    const { beacon, n } = setup(t);
    for (const k of PAGE_EVENTS) assert.equal((await beacon(k)).status, 204);
    assert.equal((await beacon("js_alive")).status, 204);
    for (const k of PAGE_EVENTS) assert.equal(n("event", k), 1, k);
    assert.equal(n("event", "js_alive"), 1);
    for (const b of ["plan_run", "route_search iphone 16", "route_searchx", "deal_open https://x", "example_chip 2"]) assert.equal((await beacon(b)).status, 204);
    assert.equal(n("event", "plan_run"), 0); assert.equal(n("event", "route_search"), 1); assert.equal(n("event", "deal_open"), 1); assert.equal(n("event", "example_chip"), 1);
    assert.equal((await beacon("route_goal", { "user-agent": "curl/8.0" })).status, 204);
    assert.equal(n("event", "route_goal"), 1, "a bot is not counted");
  });
  test("every count name in the page script is allowed by the worker, and the page sends no words with it", () => {
    const html = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
    const sent = new Set([...html.matchAll(/"((?:route|example|deal|pick|plan|js)_[a-z]+)"/g)].map((m) => m[1]));
    for (const k of ["route_link", "route_override", "example_chip", "deal_open", "pick_history", "js_alive"]) assert.ok(sent.has(k), k);
    assert.ok(/mCount\("route_" \+ routeOf\(v\)\)/.test(html) && ["goal", "picks", "search"].every((r) => html.includes(`"${r}"`)));
    for (const k of sent) if (/^(route|example|deal|pick|js)_/.test(k)) assert.ok(W.M_EVENTS.includes(k), k);
    assert.ok(!/mCount\([^)"]*\+ *(v|q)\b/.test(html) && !/sendBeacon\("\/api\/m", *[^")]*\+/.test(html), "only fixed names go to /api/m");
  });
});

describe("measure: plan_run (server count)", () => {
  test("one count per plan answer (200, made or cached); not for errors, bots or test runs", async (t) => {
    const { db, env, ctx, waits, n } = setup(t);
    const tap = async (res, ua = UA, h = {}) => { W.statsTap(new Request("https://eish.veldwire.com/api/plan?q=x", { headers: { "user-agent": ua, "accept-language": "en-ZA", ...h } }), env, ctx, "plan", res); await Promise.all(waits.splice(0)); };
    await tap(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    await tap(new Response(JSON.stringify({ items: [], cached: true }), { status: 200 }));
    await tap(new Response("{}", { status: 400 })); await tap(new Response("{}", { status: 429 }));
    await tap(new Response("{}", { status: 200 }), "curl/8.0");
    env.E2E_KEY = "e".repeat(20); await tap(new Response("{}", { status: 200 }), UA, { "x-e2e-key": "e".repeat(20) });
    assert.equal(n("event", "plan_run"), 2);
    assert.deepEqual(db.prepare("SELECT key FROM m_counts").all().map((r) => r.key), ["plan_run"], "a count only, no other row");
  });
  test("the /api/plan route is wired to the count (shops mocked: no network)", async (t) => {
    const { call, n } = setup(t);
    const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
    const real = globalThis.fetch; globalThis.fetch = async () => new Response("no", { status: 599 }); t.after(() => { globalThis.fetch = real; });
    const r1 = await call("/api/plan?q=" + encodeURIComponent("braai for 20") + "&c=ZA");
    assert.equal(r1.status, 200);
    const r2 = await call("/api/plan?q=" + encodeURIComponent("braai for 20") + "&c=ZA");
    assert.equal(r2.status, 200); assert.equal((await r2.json()).cached, true);
    assert.equal(n("event", "plan_run"), 2, "fresh and cached: one count each");
    assert.equal((await call("/api/plan?q=&c=ZA")).status, 400);
    assert.equal(n("event", "plan_run"), 2);
    assert.match(readFileSync(new URL("../../src/worker.js", import.meta.url), "utf8"), /statsTap\(req, env, ctx, "plan", await apiPlan\(req, env, ctx\)\)/);
  });
});

describe("measure: agg-stats fields", () => {
  const auth = { authorization: "Bearer " + KEY };
  test("each new event and each of the 12 button counts has a per-day field and a total", async (t) => {
    const { db, call } = setup(t);
    const ins = db.prepare("INSERT INTO m_counts (day, metric, key, n) VALUES (?, ?, ?, ?)"), today = W.mDay(), yday = W.mDay(Date.now() - 864e5);
    W.M_MEASURE.forEach((k, i) => { ins.run(today, "event", k, i + 1); ins.run(yday, "event", k, 1); });
    W.M_CLICKS.forEach((k, i) => ins.run(today, "click", k, 10 + i));
    ins.run(today, "click", "not_a_button", 99); ins.run(today, "event", "compare_search", 5);
    const d = await (await call("/api/agg-stats?days=2", { headers: auth })).json();
    assert.equal(W.M_CLICKS.length, 12);
    W.M_MEASURE.forEach((k, i) => { assert.equal(d.daily[1][k], i + 1, k); assert.equal(d.daily[0][k], 1, k); assert.equal(d.totals[k], i + 2, k); });
    W.M_CLICKS.forEach((k, i) => { assert.equal(d.daily[1][k + "_clicks"], 10 + i, k); assert.equal(d.totals[k + "_clicks"], 10 + i, k); });
    assert.ok(!JSON.stringify(d).includes("not_a_button") && !("compare_search" in d.totals));
    for (const k of W.M_MEASURE) assert.match(d.notes[k], new RegExp("^Counted since " + yday + "\\."), k);
    assert.match(d.notes.share_clicks, new RegExp("^Counted since " + today + "\\."));
    // 8 legacy fields + bots/suspects/raw_hits + M_MEASURE + 12 clicks + human_clicks
    assert.equal(Object.keys(d.daily[0]).length, 8 + 3 + W.M_MEASURE.length + 12 + 1);
  });
  test("no rows: 'Tracking on since <start>. None so far.' (new events: the merge day; buttons: 25 or 26 Nov)", async (t) => {
    const { call } = setup(t);
    const d = await (await call("/api/agg-stats", { headers: auth })).json();
    assert.equal(W.AGG_MEASURE_START, "2026-12-07");
    assert.equal(W.AGG_BOT_START, "2026-12-22");
    for (const k of W.M_MEASURE.filter((n) => n !== "js_alive")) { assert.ok(d.notes[k].startsWith("Tracking on since 2026-12-07. None so far. "), k); assert.equal(d.totals[k], 0); }
    assert.ok(d.notes.js_alive.startsWith("Tracking on since 2026-12-22. None so far."));
    // PR 4: the page sends both now (Share this list, Save this list), so the notes no longer say "not sent yet"
    assert.match(d.notes.plan_share, /One count each time someone taps .Share this list. on a plan\./); assert.match(d.notes.plan_save, /One count each time someone saves a plan with .Save this list./);
    for (const k of ["plan_share", "plan_save"]) assert.ok(!/not send this yet|starts when/.test(d.notes[k]), k);
    assert.ok(d.notes.share_clicks.startsWith("Tracking on since 2026-11-25. None so far."));
    assert.ok(d.notes.search_check_clicks.startsWith("Tracking on since 2026-11-26. None so far."));
    assert.equal(d.notes.ask_ai_calls, "Tracking on since 2026-11-30. None so far.");
  });
  test("the beacon probe still works and leaves no count", async (t) => {
    const { db, call } = setup(t);
    const r = await call("/api/agg-stats/beacon-probe", { method: "POST", headers: auth });
    assert.equal((await r.json()).ok, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM m_counts").get().n, 0);
  });
});
