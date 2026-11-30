// AB-49: the same product from the same shop shows once: in today's deals (server, src/home.js) and in the For you
// strip (page, window.DODP). Different products always stay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const T0 = Date.parse("2026-11-27T08:00:00Z"), realNow = Date.now, DAY = 864e5;
const drop = (url, extra = {}) => ({ kind: "drop", cc: "ZA", shop: "Takealot", title: "Apple AirPods 4", price: 1499, currency: "ZAR", saving: 500, checked: T0 - 3600e3, url, ...extra });

describe("AB-49: today's deals: one card per product and shop", () => {
  test("two links for one Takealot product (same PLID) are one card; the bigger saving, then the newer check, stays", () => {
    const a = drop("https://www.takealot.com/apple-airpods-4/PLID95957224", { n: 7, checked: T0 - 1000 });
    const b = drop("https://www.takealot.com/x/PLID95957224?utm_source=wa", { n: 4, checked: T0 - 9000 });
    assert.deepEqual(W.homeDedupe([b, a]).map((x) => x.n), [7], "same saving: the newer check");
    const c = drop("https://www.takealot.com/x/PLID95957224", { saving: 600, n: 2 });
    assert.deepEqual(W.homeDedupe([a, c]).map((x) => x.n), [2], "the bigger real saving");
  });
  test("different products stay: another PLID with the same name, another shop, a variant, another currency, flyer deals", () => {
    const list = [
      drop("https://www.takealot.com/apple-airpods-4/PLID95957224"),
      drop("https://www.takealot.com/apple-airpods-4/PLID95957225"),
      drop("https://www.takealot.com/apple-airpods-4/PLID95957224?variant=2"),
      drop("https://www.istore.co.za/apple-airpods-4", { shop: "iStore" }),
      drop("https://www.amazon.co.za/dp/B0DGHMNQ5Z", { shop: "Amazon" }),
      drop("https://www.amazon.co.za/Apple-AirPods-4/dp/B0DGHMNQ5Z/ref=sr_1_1", { shop: "Amazon", saving: 400 }),
      { kind: "flyer", cc: "ZA", shop: "Pick n Pay", title: "Coke 2L", price: 25, qty: 1, saving: 5 },
      { kind: "flyer", cc: "ZA", shop: "Pick n Pay", title: "Coke  2l", price: 25, qty: 1, saving: 5 },
      { kind: "flyer", cc: "ZA", shop: "Pick n Pay", title: "Coke 2L", price: 45, qty: 2, saving: 9 },
      { kind: "flyer", cc: "ZA", shop: "SPAR", title: "Coke 2L", price: 25, qty: 1, saving: 5 },
    ];
    const out = W.homeDedupe(list);
    assert.equal(out.length, 8, out.map((x) => x.url || x.shop + x.title + x.price).join("\n"));
    assert.equal(out.filter((x) => x.shop === "Amazon").length, 1, "one ASIN"); assert.equal(out.find((x) => x.shop === "Amazon").saving, 500);
    assert.equal(W.homeDedupe([]).length, 0);
  });
  test("the home page and /api/home: the same product twice in D1 (two links) shows once", async (t) => {
    Date.now = () => T0; t.after(() => { Date.now = realNow; }); W.homeMemReset(); t.after(() => W.homeMemReset());
    const { db, env } = testDb(t);
    const add = (u, title, price, med, n, checked) => {
      db.prepare("INSERT INTO verdicts (url, host, title, verdict, price, was, currency, low, med, high, high90, n, gap, archived, low_t, updated_at) VALUES (?, 'takealot.com', ?, 'Real deal', ?, NULL, 'ZAR', ?, ?, ?, ?, ?, NULL, 0, ?, ?)").run(u, title, price, price, med, med * 1.2, med * 1.2, n, T0 - 30 * DAY, T0 - DAY);
      db.prepare("INSERT INTO tracked (url, title, added_at, last_checked, last_status, host) VALUES (?, ?, ?, ?, 'ok', 'x')").run(u, title, T0 - 60 * DAY, checked);
      db.prepare("INSERT INTO checks (url, ts, price, currency) VALUES (?, ?, ?, 'ZAR')").run(u, checked, price);
    };
    add("https://www.takealot.com/apple-airpods-4/PLID95957224", "Apple AirPods 4", 1499, 1999, 7, T0 - 1000);
    add("https://www.takealot.com/x/PLID95957224", "Apple AirPods 4", 1499, 1999, 4, T0 - 9000);
    add("https://www.takealot.com/apple-airpods-pro/PLID90000001", "Apple AirPods 4", 1499, 1999, 5, T0 - 5000);
    const api = await (await worker.fetch(new Request("https://site.test/api/home"), env, { waitUntil() {} })).json();
    const air = api.deals.filter((x) => x.kind === "drop");
    assert.deepEqual(air.map((x) => x.url).sort(), ["https://www.takealot.com/apple-airpods-4/PLID95957224", "https://www.takealot.com/apple-airpods-pro/PLID90000001"]);
    assert.equal(air.find((x) => /95957224/.test(x.url)).n, 7, "the newer check stays");
    W.homeMemReset();
    const html = await (await worker.fetch(new Request("https://site.test/"), env, { waitUntil() {} })).text();
    assert.ok(/apple-airpods-4(\/|%2F)PLID95957224/.test(html), "the kept card is on the page");
    assert.ok(!/(\/|%2F)x(\/|%2F)PLID95957224/.test(html), "the other link for the same product is not");
    assert.ok(/PLID90000001/.test(html), "the other product with the same name stays");
    const flyKeys = W.homeFlyer(T0).map((x) => [x.shop, x.title.toLowerCase(), x.price, x.qty].join("|"));
    assert.equal(new Set(flyKeys).size, flyKeys.length, "no flyer deal twice");
  });
});

// the page script in a sandbox (the same way as personal-ab48.test.mjs)
const HTML = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const SRC = HTML.match(/<script data-i>([\s\S]*?)<\/script>/)[1];
function page() {
  const m = new Map(), st = { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const ctx = { URL, localStorage: st, sessionStorage: st, location: { href: "https://eish.veldwire.com/" }, navigator: {}, document: { getElementById: () => null, querySelectorAll: () => [] } };
  ctx.window = ctx; vm.runInNewContext(SRC, ctx); return ctx.DODP;
}
// a small stand-in for a deal card <li>
const li = ({ fu, href, title, shop }) => ({ querySelector: (sel) => sel === "button.fav" ? (fu ? { getAttribute: () => fu } : null) : sel === "a.dcard" ? { getAttribute: () => href } : sel === ".dtitle" ? { textContent: title } : sel === ".dshop" ? { textContent: shop } : null });

describe("AB-49: For you: one card per product and shop", () => {
  test("the product key: tracking words, slugs (Takealot PLID, Amazon ASIN), www and the last / do not matter", () => {
    const P = page();
    const same = [["https://www.takealot.com/apple-airpods-4/PLID95957224", "https://takealot.com/x/PLID95957224/?utm_source=wa&gclid=1#top"],
      ["https://www.amazon.co.za/dp/B0DGHMNQ5Z", "https://www.amazon.co.za/Apple-AirPods-4/dp/b0dghmnq5z/ref=sr_1_1?tag=x"],
      ["https://www.istore.co.za/a?colour=black&utm_medium=x", "https://istore.co.za/a/?colour=black"]];
    for (const [a, b] of same) assert.equal(P.key(a), P.key(b), a);
    const diff = [["https://www.takealot.com/a/PLID1", "https://www.takealot.com/a/PLID2"], ["https://www.takealot.com/a/PLID1", "https://www.takealot.com/a/PLID1?variant=2"],
      ["https://www.istore.co.za/a?colour=black", "https://www.istore.co.za/a?colour=white"], ["https://www.takealot.com/a/PLID1", "https://www.amazon.co.za/a/PLID1"]];
    for (const [a, b] of diff) assert.notEqual(P.key(a), P.key(b), a + " vs " + b);
  });
  test("a card's key: its product link (heart or ?u= link); with no link (flyer deal), its name and shop", () => {
    const P = page();
    const a = li({ fu: "https://www.takealot.com/apple-airpods-4/PLID95957224", href: "/?u=x", title: "Apple AirPods 4", shop: "Takealot" });
    const b = li({ href: "/?u=" + encodeURIComponent("https://www.takealot.com/x/PLID95957224"), title: "Apple AirPods 4 (white)", shop: "Takealot" });
    assert.equal(P.cardKey(a), P.cardKey(b));
    const f1 = li({ href: "/?q=Coke+2L&c=ZA", title: "Coke 2L", shop: "Pick n Pay · flyer" }), f2 = li({ href: "/?q=coke+2l&c=ZA", title: "COKE  2L!", shop: "Pick n Pay · flyer" });
    assert.equal(P.cardKey(f1), P.cardKey(f2));
    assert.notEqual(P.cardKey(f1), P.cardKey(li({ href: "/?q=Coke+2L&c=ZA", title: "Coke 2L", shop: "SPAR · flyer" })), "another shop");
    assert.notEqual(P.cardKey(a), P.cardKey(li({ fu: "https://www.takealot.com/apple-airpods-4/PLID95957225", title: "Apple AirPods 4", shop: "Takealot" })), "same name, another product");
  });
  test("saved products: two links for one product are one saved product", () => {
    const P = page();
    P.toggle({ url: "https://www.takealot.com/apple-airpods-4/PLID95957224", name: "Apple AirPods 4", shop: "Takealot", p: 1499, cur: "ZAR" });
    assert.equal(P.isFav("https://www.takealot.com/x/PLID95957224"), true);
  });
});
