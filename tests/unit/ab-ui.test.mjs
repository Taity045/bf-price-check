// A/B look test (look A = the normal look, look B = the light card look). The split is off by default: every normal
// visit gets look A. ?ui=b shows look B in that browser only, ?ui=a goes back to look A. When UI_SPLIT = "on", the page
// gives each browser look A or B at random, once (localStorage, no cookie), and sends daily counts per look with
// fixed names only. The worker drops the look counts while the split is off.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";
import { PAGE } from "../helpers/onebox.mjs";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const KEY = "u".repeat(40);
const PICKER = PAGE.match(/<script data-ui>([\s\S]*?)<\/script>/)[1];
const BUILT = readFileSync(new URL("../../dist/worker.js", import.meta.url), "utf8");

// Runs the page's own look picker (the <script data-ui> in <head>) with a fake browser.
function pick({ search = "", split = "off", store = {}, rnd = 0.3 } = {}) {
  const classes = new Set(), attrs = {}, ls = { ...store };
  const doc = { documentElement: { classList: { add: (c) => classes.add(c) }, setAttribute: (k, v) => { attrs[k] = v; } },
    querySelector: (s) => (s === 'meta[name="ui-split"]' ? { content: split } : null) };
  const localStorage = { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; } };
  const win = { localStorage };
  const math = Object.create(Math); math.random = () => rnd;
  vm.runInNewContext(PICKER, { window: win, document: doc, location: { search }, Math: math });
  return { b: classes.has("ui-b"), ui: attrs["data-ui"], test: win.DOD_UI.test, v: win.DOD_UI.v, ls };
}

describe("A/B look: the split is off by default", () => {
  test("wrangler.toml keeps UI_SPLIT off, and the page says off", () => {
    assert.match(readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8"), /^UI_SPLIT = "off"/m);
    assert.ok(PAGE.includes('<meta name="ui-split" content="off">'));
    assert.equal(W.uiSplitOn({}), false); assert.equal(W.uiSplitOn({ UI_SPLIT: "off" }), false); assert.equal(W.uiSplitOn({ UI_SPLIT: "yes" }), false);
    assert.equal(W.uiSplitOn({ UI_SPLIT: "on" }), true);
  });
  test("a normal visit gets look A, with no test and nothing stored", () => {
    for (const rnd of [0, 0.3, 0.7, 0.99]) {
      const r = pick({ rnd });
      assert.equal(r.b, false); assert.equal(r.ui, "a"); assert.equal(r.test, false); assert.deepEqual(r.ls, {});
    }
  });
  test("the served home page says the split is off, and ?ui=b gets the same page (the server never changes for a preview)", async (t) => {
    const { env } = testDb(t);
    const get = async (p) => (await worker.fetch(new Request("https://eish.veldwire.com" + p, { headers: { "user-agent": UA } }), env, { waitUntil() {} })).text();
    const strip = (h) => h.replace(/<ul class="dgrid" id="dealList">[\s\S]*?<\/ul>/, "");
    const plain = await get("/"), b = await get("/?ui=b"), a = await get("/?ui=a");
    assert.ok(plain.includes('<meta name="ui-split" content="off">') && !plain.includes('content="on"'));
    assert.ok(!/<html[^>]*ui-b/.test(plain), "no look B class from the server");
    assert.equal(strip(b), strip(plain)); assert.equal(strip(a), strip(plain));
    assert.ok(plain.includes("<script data-ui>"), "the look picker is in the built page");
  });
});

describe("A/B look: the review switch", () => {
  test("?ui=b shows look B and keeps the preview in this browser only", () => {
    const r = pick({ search: "?ui=b" });
    assert.equal(r.b, true); assert.equal(r.ui, "b"); assert.equal(r.test, false, "a preview is never counted");
    assert.deepEqual(r.ls, { "dod:uiv": "b" });
    const next = pick({ store: r.ls });
    assert.equal(next.b, true, "the next page in the same browser stays on look B"); assert.equal(next.test, false);
    assert.equal(pick({ search: "?q=2+person+tent&ui=b&c=ZA" }).b, true);
    assert.equal(pick({ search: "?ui=B" }).b, true);
  });
  test("?ui=a goes back to look A and forgets the preview", () => {
    const r = pick({ search: "?ui=a", store: { "dod:uiv": "b" } });
    assert.equal(r.b, false); assert.equal(r.ui, "a"); assert.deepEqual(r.ls, {});
    assert.equal(pick({ store: r.ls }).b, false);
  });
  test("other ui= values do nothing", () => {
    for (const s of ["?ui=c", "?ui=bb", "?xui=b", "?ui="]) assert.equal(pick({ search: s }).b, false, s);
  });
});

describe("A/B look: when the split is on", () => {
  test("about half of new browsers get each look, and a browser keeps its look", () => {
    const a = pick({ split: "on", rnd: 0.2 }), b = pick({ split: "on", rnd: 0.8 });
    assert.equal(a.ui, "a"); assert.equal(a.b, false); assert.equal(a.test, true); assert.deepEqual(a.ls, { "dod:ab": "a" });
    assert.equal(b.ui, "b"); assert.equal(b.b, true); assert.equal(b.test, true); assert.deepEqual(b.ls, { "dod:ab": "b" });
    assert.equal(pick({ split: "on", rnd: 0.1, store: b.ls }).ui, "b", "the stored look wins over a new random number");
    assert.equal(pick({ split: "on", rnd: 0.9, store: a.ls }).ui, "a");
    assert.match(PICKER, /Math\.random\(\) < 0\.5 \? "a" : "b"/);
  });
  test("a preview wins over the split and is not counted", () => {
    const r = pick({ split: "on", search: "?ui=b", store: { "dod:ab": "a" } });
    assert.equal(r.b, true); assert.equal(r.test, false);
    assert.equal(pick({ split: "on", search: "?ui=a", store: { "dod:ab": "b" } }).b, false);
  });
  test("no cookie, and nothing about the look goes to the server except the fixed count names", () => {
    assert.ok(!/document\.cookie/.test(PAGE));
    assert.ok(!/fetch\([^)]*dod:ab|sendBeacon\([^)]*DOD_UI/.test(PAGE));
  });
  test("the server sets the meta tag to on only when UI_SPLIT is on", async (t) => {
    const { env } = testDb(t); env.UI_SPLIT = "on";
    const h = await (await worker.fetch(new Request("https://eish.veldwire.com/", { headers: { "user-agent": UA } }), env, { waitUntil() {} })).text();
    assert.ok(h.includes('<meta name="ui-split" content="on">'));
  });
});

describe("A/B look: daily counts per look", () => {
  function setup(t, extra = {}) {
    const { db, env } = testDb(t);
    Object.assign(env, { AGG_STATS_KEY: KEY }, extra);
    W.memCacheReset(); t.after(() => W.memCacheReset());
    const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
    const call = async (path, { headers = {}, method = "GET", body } = {}) => { const r = await worker.fetch(new Request("https://eish.veldwire.com" + path, { method, body, headers: { "user-agent": UA, ...headers } }), env, ctx); await Promise.all(waits.splice(0)); return r; };
    const beacon = (name) => call("/api/m", { method: "POST", body: name, headers: { origin: "https://eish.veldwire.com" } });
    const n = (key) => (db.prepare("SELECT SUM(n) AS n FROM m_counts WHERE metric = 'event' AND key = ?").get(key) || {}).n || 0;
    return { db, call, beacon, n };
  }
  test("10 fixed names: page views, starts, example taps, deal card opens and shop opens, for look A and look B", () => {
    assert.deepEqual(W.M_UI, ["ui_a_view", "ui_a_start", "ui_a_chip", "ui_a_deal", "ui_a_shop", "ui_b_view", "ui_b_start", "ui_b_chip", "ui_b_deal", "ui_b_shop"]);
    for (const k of W.M_UI) assert.ok(W.M_EVENTS.includes(k) && PAGE.includes(`"${k}"`), k);
  });
  test("while the split is off, the worker drops every look count", async (t) => {
    const { beacon, n, db } = setup(t);
    for (const k of W.M_UI) assert.equal((await beacon(k)).status, 204);
    for (const k of W.M_UI) assert.equal(n(k), 0, k);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM m_counts WHERE key LIKE 'ui_%'").get().c, 0);
  });
  test("while the split is on, each count is one daily total, with no words and no ID", async (t) => {
    const { beacon, n, db } = setup(t, { UI_SPLIT: "on" });
    for (const k of W.M_UI) assert.equal((await beacon(k)).status, 204);
    await beacon("ui_b_view");
    for (const k of W.M_UI) assert.equal(n(k), k === "ui_b_view" ? 2 : 1, k);
    for (const bad of ["ui_c_view", "ui_b_view 2 person tent", "ui_b_shop https://x", "ui_b"]) await beacon(bad);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM m_counts WHERE key LIKE 'ui_%'").get().c, 10, "only the 10 names, one row each for today");
  });
  test("agg-stats has its own ui_test block: daily totals per look, the split state and a note (the other fields stay the same)", async (t) => {
    const { beacon, call } = setup(t, { UI_SPLIT: "on" });
    const none = await (await call("/api/agg-stats?days=2", { headers: { authorization: "Bearer " + KEY } })).json();
    assert.match(none.ui_test.note, /^None so far\. A\/B look test: daily totals per look/);
    W.memCacheReset();
    await beacon("ui_b_start"); await beacon("ui_b_start"); await beacon("ui_a_start"); await beacon("ui_b_shop");
    const d = await (await call("/api/agg-stats?days=3", { headers: { authorization: "Bearer " + KEY } })).json();
    assert.equal(d.ui_test.split, "on");
    assert.deepEqual(d.ui_test.totals, { a: { views: 0, starts: 1, example_taps: 0, deal_opens: 0, shop_opens: 0 }, b: { views: 0, starts: 2, example_taps: 0, deal_opens: 0, shop_opens: 1 } });
    assert.equal(d.ui_test.daily.length, 3); assert.equal(d.ui_test.daily.at(-1).date, W.mDay()); assert.equal(d.ui_test.daily.at(-1).b.starts, 2);
    assert.match(d.ui_test.note, /^Counted since \d{4}-\d\d-\d\d\./);
    for (const k of W.M_UI) assert.ok(!(k in d.totals) && !(k in d.daily[0]), "not in the old fields: " + k);
    assert.ok(!/tent|http|"id"/.test(JSON.stringify(d.ui_test)));
  });
  test("the page sends each count only through the switch, with fixed names", () => {
    assert.match(PAGE, /if \(u && u\.test && t\[u\.v\] && t\[u\.v\]\[k\]\) mCount\(t\[u\.v\]\[k\]\);/);
    for (const k of ["view", "start", "chip", "deal", "shop"]) assert.ok(PAGE.includes(`uiCount("${k}")`) || PAGE.includes(`ui("${k}")`), k);
  });
});

describe("A/B look: the Privacy page", () => {
  test("a short paragraph and one line per look count, in their own list, and no cookie is claimed", async (t) => {
    const { env } = testDb(t);
    const html = await (await worker.fetch(new Request("https://eish.veldwire.com/privacy", { headers: { "user-agent": UA } }), env, { waitUntil() {} })).text();
    const ui = html.match(/<ul id="countsUi">([\s\S]*?)<\/ul>/)[1];
    assert.deepEqual([...ui.matchAll(/<li data-e="([a-z_]+)">/g)].map((m) => m[1]), W.M_UI);
    assert.ok(ui.includes('<li data-e="ui_b_shop">You open a product at a shop in look B.</li>'));
    assert.ok(!html.match(/<ul id="countsPage">([\s\S]*?)<\/ul>/)[1].includes("ui_"), "not twice");
    assert.match(html, /Your browser picks one look at random and keeps it on your phone or computer\. It is not a cookie\. We do not get an ID\./);
    assert.match(html, /No test runs now\./);
    env.UI_SPLIT = "on";
    assert.match(W.privacyCounts(env), /A test runs now\./);
    assert.ok(html.includes("no tracking cookies"));
  });
});

describe("A/B look B: a restyle only", () => {
  const B = PAGE.slice(PAGE.indexOf("/* ---------- A/B look test: look B"), PAGE.indexOf("</style>"));
  test("every look B rule is scoped to html.ui-b, so look A does not change", () => {
    const rules = B.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]+\{/g, "").split("}").map((x) => x.trim()).filter((x) => x.includes("{"));
    assert.ok(rules.length > 40);
    for (const r of rules) for (const sel of r.slice(0, r.indexOf("{")).split(/,(?![^(]*\))/)) assert.match(sel.trim(), /^\.ui-b\b/, r.slice(0, 80));
  });
  test("look B: no heavy dark borders or hard offset shadows, rounded cards with a soft shadow, and dark mode colours", () => {
    assert.ok(!/solid var\(--ink\)|px 0 var\(--ink\)/.test(B));
    assert.match(B, /\.ui-b \.dcard\{border:0;border-radius:20px;background:var\(--card\);box-shadow:var\(--sh\)/);
    assert.match(B, /@media \(prefers-color-scheme:dark\)\{\.ui-b\{--bg:#0e0f11;--card:#1a1b1f;--ink:#f1f1f3/);
  });
  test("the brand stays, and the built worker has the same words (no new copy in look B)", () => {
    assert.ok(!/content:\s*"[^"]/.test(B.replace(/content:""/g, "")), "look B adds no words with CSS");
    assert.ok(BUILT.includes("ui-split"));
  });
});
