// AB-48: no-login personal features. Saved products (hearts), recent searches and the "For you" strip live in the
// browser only (localStorage); the server gets counts only (favourite_add, return_visit). The page script
// (window.DODP in public/index.html) runs here in a sandbox with a fake localStorage.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const HTML = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const SRC = HTML.match(/<script data-i>([\s\S]*?)<\/script>/)[1];
const RULES = W.homeCatRules().match(/<script type="application\/json" id="fyCats">([\s\S]*)<\/script>/)[1];

function store(fail = false) {
  const m = new Map();
  return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (fail) throw new Error("QuotaExceededError"); m.set(k, String(v)); }, removeItem: (k) => m.delete(k) };
}
function page({ local = store(), session = store(), rules = true } = {}) {
  const beacons = [];
  const ctx = { URL, localStorage: local, sessionStorage: session, navigator: { sendBeacon: (u, b) => { beacons.push([u, b]); return true; } },
    document: { getElementById: (id) => (id === "fyCats" && rules ? { textContent: RULES } : null), querySelectorAll: () => [] } };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  return { P: ctx.DODP, local, session, beacons };
}
const item = (n, extra = {}) => ({ url: `https://www.takealot.com/p/PLID${String(n).padStart(8, "0")}`, name: "Product " + n, shop: "Takealot", cc: "ZA", p: 1000 + n, cur: "ZAR", ...extra });

describe("AB-48: saved products in this browser only", () => {
  test("a heart saves and removes at once; the saved data is the product, shop, country, price at save, currency and date", () => {
    const { P, local, beacons } = page();
    const r = P.toggle(item(1, { img: "https://media.takealot.com/x.jpg" }));
    assert.equal(r.on, true);
    const l = JSON.parse(local.getItem("dod:saved"));
    assert.equal(l.length, 1);
    const x = l[0];
    assert.deepEqual(Object.keys(x).sort(), ["at", "cc", "cur", "img", "name", "p0", "shop", "url"]);
    assert.equal(x.p0, 1001); assert.equal(x.cur, "ZAR"); assert.equal(x.cc, "ZA"); assert.ok(Math.abs(x.at - Date.now()) < 5000);
    assert.equal(P.isFav(item(1).url + "?utm_source=wa#top"), true, "the same product with tracking words and a #");
    assert.deepEqual(beacons, [["/api/m", "favourite_add"]], "one count, no product data");
    assert.equal(P.toggle(item(1)).on, false);
    assert.equal(P.favs().length, 0);
    assert.equal(beacons.length, 1, "no count for a remove");
  });
  test("100 at most: the oldest saved product goes", () => {
    const { P } = page();
    for (let i = 1; i <= 100; i++) assert.equal(P.toggle(item(i)).on, true);
    const r = P.toggle(item(101));
    assert.equal(r.full, true);
    const l = P.favs();
    assert.equal(l.length, 100); assert.equal(l[0].name, "Product 101"); assert.ok(!l.some((x) => x.name === "Product 1"));
  });
  test("old or broken data never breaks the page: bad rows are left out, old rows are read", () => {
    const local = store();
    local.setItem("dod:saved", JSON.stringify([null, 5, "x", { url: "javascript:alert(1)" }, { url: "ftp://x/y" }, { name: "no url" },
      { url: "https://www.takealot.com/p/PLID1", title: "Old kettle", host: "takealot.com", price: 499, currency: "ZAR", verdict: "Real deal", t: 1764000000000 },
      { url: "https://www.takealot.com/p/PLID1/", title: "Same again" },
      { url: "https://www.example.co.za/a", name: "<img src=x onerror=alert(1)>", p0: "abc", cur: "BTC", at: "yesterday", img: "http://insecure/x.jpg", lp: -5, lt: 1, lc: "ZAR" }]));
    const { P } = page({ local });
    const l = P.favs();
    assert.equal(l.length, 2);
    assert.deepEqual({ ...l[0] }, { url: "https://www.takealot.com/p/PLID1", name: "Old kettle", shop: "takealot.com", cc: "ZA", p0: 499, cur: "ZAR", at: 1764000000000, ver: "Real deal", m: 1 });
    assert.equal(l[1].p0, null); assert.equal(l[1].cur, null); assert.ok(!("img" in l[1]) && !("lp" in l[1]));
    assert.ok(/onerror/.test(l[1].name), "kept as text (the page escapes it)");
    assert.match(P.heart({ url: l[1].url, name: l[1].name }), /data-fn="&lt;img src=x onerror=alert\(1\)&gt;"/);
    for (const bad of ["not json", "{}", "42", "null"]) { const s = store(); s.setItem("dod:saved", bad); assert.deepEqual([...page({ local: s }).P.favs()], [], bad); }
  });
  test("storage off or full: the heart says so and nothing breaks", () => {
    const { P } = page({ local: store(true) });
    assert.deepEqual({ ...P.toggle(item(1)) }, { err: true });
    assert.equal(P.favs().length, 0);
    const none = page({ local: null });
    assert.equal(none.P.favs().length, 0); assert.equal(none.P.toggle(item(1)).err, true); assert.equal(none.P.recent().length, 0);
  });
  test("price flags only from a real checked price in the same currency; nothing when the check failed", () => {
    const { P } = page();
    P.toggle(item(0, { p: 1000 }));
    const u = item(0).url, f = () => P.flag(P.favs()[0]);
    assert.equal(f(), null, "not checked yet");
    P.noteCheck(u, null, null, null, null);
    assert.equal(f(), null, "a failed check shows nothing"); assert.ok(P.favs()[0].la > 0 && !("lp" in P.favs()[0]));
    P.noteCheck(u, null, 899, "ZAR", null);
    assert.deepEqual({ ...f() }, { k: "down", t: "R101 lower than when you saved it".replace("R", "R\u00a0") });
    assert.equal(P.favs()[0].lp, 899);
    P.noteCheck(u, null, 1150, "ZAR", null);
    assert.equal(f().k, "up"); assert.match(f().t, /^Price went up R\s150$/);
    P.noteCheck(u, null, 1002, "ZAR", null);
    assert.equal(f(), null, "the same price (a few rand): no flag");
    P.noteCheck(u, null, 59.99, "GBP", null);
    assert.equal(f(), null, "another currency: no flag");
    // saved during a deal (R1000, usual R1300), now about the usual price again
    P.noteCheck(u, null, 1299, "ZAR", 1300);
    assert.deepEqual({ ...f() }, { k: "back", t: "Back to the usual price" });
  });
  test("a product saved before AB-48: the flag says 'the last price we showed you' (not 'when you saved it')", () => {
    const local = store();
    local.setItem("dod:saved", JSON.stringify([{ url: "https://www.takealot.com/p/PLID9", title: "Old", host: "takealot.com", price: 500, currency: "ZAR", t: 1764000000000 }]));
    const { P } = page({ local });
    P.noteCheck("https://www.takealot.com/p/PLID9", null, 450, "ZAR");
    assert.match(P.flag(P.favs()[0]).t, /lower than the last price we showed you$/);
  });
});

describe("AB-48: recent searches", () => {
  test("the last 8 different searches, newest first, normal and Ask AI; links are not kept", () => {
    const { P } = page();
    for (let i = 1; i <= 10; i++) P.addRecent("search " + i, i % 2 ? "find" : "ai", "ZA");
    P.addRecent("SEARCH 9", "ai", "ZA");
    P.addRecent("https://www.takealot.com/x", "find", "ZA");
    const r = P.recent();
    assert.equal(r.length, 8);
    assert.deepEqual([...r.slice(0, 3).map((x) => x.q + ":" + x.m)], ["SEARCH 9:ai", "search 10:ai", "search 8:ai"]);
    P.rmRecent(0); assert.equal(P.recent()[0].q, "search 10");
    P.clearRecent(); assert.equal(P.recent().length, 0);
  });
});

describe("AB-48: For you (kind of product and budget from your searches)", () => {
  test("the page finds the kind of product with the same rules as the worker (cmpCatOf)", () => {
    const { P } = page();
    for (const q of ["laptop under R15000", "good coffee machine under R3000", "where can i buy a bike", "exercise bike", "Apple AirPods 4", "coke 2l",
      "Gin 750ml", "Champagne Matte kettle", "running shoes for my son", "CeraVe cleanser", "lego set", "noblechairs gaming chair", "nothing here"])
      assert.equal(P.catOf(q), W.cmpCatOf(q), q);
    assert.equal(page({ rules: false }).P.catOf("laptop"), null, "no rules (not the home page): no strip");
  });
  test("budgets from the words; none when there is no amount", () => {
    const { P } = page();
    for (const [q, b] of [["laptop under R15000", 15000], ["I have R10,000. I need a laptop", 10000], ["tv under R 8 000", 8000], ["phone R5k", 5000], ["kettle 600 rand", 600],
      ["laptop under 9000", 9000], ["laptop", null], ["iPhone 16", null], ["PS5 Slim", null]]) assert.equal(P.budgetOf(q), b, q);
  });
  test("interests: the newest search for a kind wins, saved product names add kinds with no budget", () => {
    const { P } = page();
    P.addRecent("laptop", "find", "ZA"); P.addRecent("laptop under R15000", "ai", "ZA");
    P.toggle(item(1, { name: "Apple AirPods 4" }));
    assert.deepEqual(JSON.parse(JSON.stringify(P.interests())), [["computer", 15000], ["electronics", null]]);
  });
  test("Clear my data removes every eish key (local and session) and nothing else", () => {
    const local = store(), session = store();
    local.setItem("other-site", "1"); session.setItem("dod:rc:s:ZA:tv", "{}");
    const { P } = page({ local, session });
    P.toggle(item(1)); P.addRecent("tv", "find", "ZA"); P.set("first", "2026-11-01"); P.set("stats", { checks: 3 });
    P.clearAll();
    assert.deepEqual([...local.m.keys()], ["other-site"]); assert.equal(session.m.size, 0);
  });
});

describe("AB-48: the home page and the server", () => {
  const T0 = Date.parse("2026-11-27T08:00:00Z"), realNow = Date.now;
  test("price-drop cards have a heart with the product data; flyer cards have none; each card has its kind and price", async (t) => {
    Date.now = () => T0; t.after(() => { Date.now = realNow; }); W.homeMemReset(); t.after(() => W.homeMemReset());
    const { db, env } = testDb(t);
    const u = "https://www.takealot.com/p/PLID00000031";
    db.prepare("INSERT INTO verdicts (url, host, title, verdict, price, was, currency, low, med, high, high90, n, gap, archived, low_t, updated_at) VALUES (?, 'takealot.com', 'Kettle 1.7L', 'Real deal', 799, NULL, 'ZAR', 799, 999, 1200, 1200, 9, NULL, 0, ?, ?)").run(u, T0 - 30 * 864e5, T0 - 864e5);
    db.prepare("INSERT INTO tracked (url, title, added_at, last_checked, last_status, host) VALUES (?, 'Kettle 1.7L', ?, ?, 'ok', 'x')").run(u, T0 - 60 * 864e5, T0 - 3600e3);
    db.prepare("INSERT INTO checks (url, ts, price, currency) VALUES (?, ?, 799, 'ZAR')").run(u, T0 - 3600e3);
    const html = await (await worker.fetch(new Request("https://site.test/"), env, { waitUntil() {} })).text();
    const drop = html.match(/<li class="hf" data-cc="ZA" data-kind="drop" data-cat="appliances" data-p="799">[\s\S]*?<\/li>/);
    assert.ok(drop, "the drop card");
    assert.match(drop[0], /<button type="button" class="fav fi" aria-pressed="false" aria-label="Save" data-fu="https:\/\/www\.takealot\.com\/p\/PLID00000031" data-fn="Kettle 1\.7L" data-fs="Takealot" data-fp="799" data-fc="ZAR" data-fcc="ZA">/);
    const fly = [...html.matchAll(/<li data-cc="ZA" data-kind="flyer"[^>]*>[\s\S]*?<\/li>/g)];
    assert.ok(fly.length > 0 && fly.every((m) => !/class="fav/.test(m[0])), "no heart on a flyer deal");
    const rules = html.match(/<script type="application\/json" id="fyCats">([\s\S]*?)<\/script>/);
    assert.ok(rules, "the kind rules are in the home page");
    const j = JSON.parse(rules[1]);
    assert.ok(j.cats.length >= 10 && j.cats.every(([c, s]) => typeof c === "string" && new RegExp(s)));
    assert.ok(!/<\//.test(rules[1]), "no closing tag inside the JSON");
  });
  test("the Saved page (/?saved) starts in its own layout, with no deal cards and no rules", async (t) => {
    Date.now = () => T0; t.after(() => { Date.now = realNow; }); W.homeMemReset(); t.after(() => W.homeMemReset());
    const html = await (await worker.fetch(new Request("https://site.test/?saved"), {}, { waitUntil() {} })).text();
    assert.match(html, /<html lang="en" class="sv">/);
    assert.ok(!/<li[^>]* data-cc=/.test(html) && !/id="fyCats"/.test(html));
    assert.ok(html.includes('id="savedView"') && html.includes("Saved on this phone or computer only. We do not send it to our server."));
  });
  test("beacon: favourite_add and return_visit are daily events (counts only); /api/agg-stats shows them", async (t) => {
    const { db, env } = testDb(t);
    env.AGG_STATS_KEY = "k".repeat(40); W.memCacheReset(); t.after(() => W.memCacheReset());
    const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
    const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const beacon = async (body, ua = UA) => { const r = await worker.fetch(new Request("https://eish.veldwire.com/api/m", { method: "POST", body, headers: { "user-agent": ua, origin: "https://eish.veldwire.com" } }), env, ctx); await Promise.all(waits.splice(0)); return r.status; };
    for (const b of ["favourite_add", "favourite_add", "return_visit", "favourite_add https://x", "return_visits"]) assert.equal(await beacon(b), 204);
    assert.equal(await beacon("favourite_add", "curl/8"), 204);
    const rows = db.prepare("SELECT metric, key, n FROM m_counts ORDER BY key").all().map((r) => `${r.metric}:${r.key}:${r.n}`);
    assert.deepEqual(rows, ["event:favourite_add:2", "event:return_visit:1"]);
    const r = await worker.fetch(new Request("https://eish.veldwire.com/api/agg-stats?days=1", { headers: { authorization: "Bearer " + "k".repeat(40) } }), env, ctx);
    const d = await r.json();
    assert.equal(d.daily[0].favourite_adds, 2); assert.equal(d.daily[0].return_visits, 1);
    assert.equal(d.totals.favourite_adds, 2); assert.equal(d.totals.return_visits, 1);
    assert.match(d.notes.favourite_adds, /No product data/);
    assert.ok(W.M_EVENTS.every((n) => !W.M_CLICKS.includes(n)));
  });
  test("a background check of a saved product (bg=1) is not counted as a person's check", async (t) => {
    const { db, env } = testDb(t);
    const waits = [], ctx = { waitUntil: (p) => waits.push(p) };
    const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const res = () => new Response(JSON.stringify({ host: "takealot.com", current: { status: "ok", price: 1 } }), { status: 200 });
    W.statsTap(new Request("https://eish.veldwire.com/api/check?bg=1&url=x", { headers: { "user-agent": UA } }), env, ctx, "check", res());
    await Promise.all(waits.splice(0));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM m_counts WHERE metric = 'check'").get().n, 0);
    W.statsTap(new Request("https://eish.veldwire.com/api/check?url=x", { headers: { "user-agent": UA } }), env, ctx, "check", res());
    await Promise.all(waits.splice(0));
    assert.equal(db.prepare("SELECT n FROM m_counts WHERE metric = 'check'").get().n, 1);
  });
  test("the page script: no cookies, nothing personal sent (only the two count names)", () => {
    assert.ok(!/document\.cookie/.test(HTML));
    const sends = [...HTML.matchAll(/sendBeacon\("\/api\/m", "([a-z_]+)"\)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(sends)].sort(), ["favourite_add", "return_visit"]);
  });
});
