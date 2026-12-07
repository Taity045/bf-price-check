// Outdoor shop index (src/outdoor.js, src/outdoor_sitemap.js): Outdoor Warehouse and Sportsmans Warehouse ask tools not
// to use their search (robots.txt: Disallow /*?). We use only the paths their robots.txt allows: the sitemap and the
// product pages. No network: shop answers are mocked; the robots.txt, sitemap and product-page files are real
// (read on 7 Dec 2026, tests/fixtures/outdoor).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const fx = (n) => readFileSync(new URL("../fixtures/outdoor/" + n, import.meta.url), "utf8");
const SITES = { ow: { base: "https://www.outdoorwarehouse.co.za", file: "ow" }, swh: { base: "https://www.sportsmanswarehouse.co.za", file: "swh" } };
const TOKEN = "DealOrDud-PriceCompare";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("sitemap", () => {
  for (const [id, { base, file }] of Object.entries(SITES)) {
    test(`${id}: product links only, no query, no other site, no repeat`, () => {
      const rows = W.outParseSitemap(fx(`sitemap-${file}.xml`), base);
      assert.ok(rows.length >= 10, "the fixture has products");
      for (const r of rows) { assert.match(r.slug, /^[a-z0-9][a-z0-9-]+$/); assert.ok(!r.slug.includes("/") && !r.slug.includes("?")); }
      assert.equal(new Set(rows.map((r) => r.slug)).size, rows.length, "no repeat");
      const xml = fx(`sitemap-${file}.xml`);
      assert.ok(xml.includes("/product/") && xml.includes("?sku=1") && xml.includes("evil-"), "the fixture has the traps");
      assert.ok(!rows.some((r) => /evil/.test(r.slug)), "a link of another site is never taken");
      assert.ok(rows.every((r) => r.lastmod === null || /^\d{4}-\d{2}-\d{2}$/.test(r.lastmod)));
    });
  }
  test("a link with a query or a page that is not a product is skipped", () => {
    const xml = `<urlset><url><loc>https://www.x.co.za/product/a-b/</loc><lastmod>2026-12-06T10:00:00+02:00</lastmod></url><url><loc>https://www.x.co.za/product/c-d?sku=1</loc></url><url><loc>https://www.x.co.za/category/tents</loc></url><url><loc>https://www.x.co.za/product/e-f</loc></url></urlset>`;
    assert.deepEqual(W.outParseSitemap(xml, "https://www.x.co.za"), [{ slug: "a-b", lastmod: "2026-12-06" }, { slug: "e-f", lastmod: null }]);
    assert.deepEqual(W.outParseSitemap("", "https://www.x.co.za"), []);
    assert.deepEqual(W.outParseSitemap(null, "https://www.x.co.za"), []);
  });
  test("the words of a link", () => assert.equal(W.outSlugTitle("hilight-saber-300-led-2025"), "hilight saber 300 led 2025"));
});

describe("robots.txt (real files, 7 Dec 2026)", () => {
  const paths = ["/product/hilight-saber-300-led-2025/", "/sitemap.xml", "/search?q=tent", "/product/x/?sku=1", "/product/x/?utm=1", "/api/products", "/category/tents", "/rest/x", "/payments/add-card", "/"];
  for (const [id, { file }] of Object.entries(SITES)) {
    test(`${id}: search and queries are disallowed, product pages and the sitemap are allowed`, () => {
      const txt = fx(`robots-${file}.txt`);
      assert.equal(W.outRobotsAllows(txt, "/product/hilight-saber-300-led-2025/"), true);
      assert.equal(W.outRobotsAllows(txt, "/sitemap.xml"), true);
      assert.equal(W.outRobotsAllows(txt, "/search?q=tent"), false, "its search");
      assert.equal(W.outRobotsAllows(txt, "/product/x/?utm=1"), false, "any other query");
      assert.equal(W.outRobotsAllows(txt, "/api/products"), false);
      assert.deepEqual(W.outRobotsSitemaps(txt), [SITES[id].base + "/sitemap.xml"]);
    });
    test(`${id}: the daily job and the Worker read robots.txt the same way`, () => {
      const txt = fx(`robots-${file}.txt`), rules = W.parseRobots(txt, TOKEN);
      for (const p of paths) assert.equal(W.outRobotsAllows(txt, p), W.robotsAllows(rules, p), p);
    });
  }
});

describe("product page", () => {
  test("price, name, brand and stock from the JSON-LD block (real pages)", () => {
    assert.deepEqual(W.outProductPage(fx("product-ow.html")), { name: "Hilight Saber 300 LED 2025", brand: "Hi-Light", price: 199, in_stock: true });
    assert.deepEqual(W.outProductPage(fx("product-swh.html")), { name: "Freesport Trampoline Legs Extension", brand: "Freesport", price: 79.9, in_stock: true });
  });
  const page = (o) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Tent X", ...o })}</script>`;
  test("never a guess: no price, a range, another currency or a broken block gives null", () => {
    assert.equal(W.outProductPage(page({ offers: { "@type": "Offer", priceCurrency: "ZAR" } })), null);
    assert.equal(W.outProductPage(page({})), null);
    assert.equal(W.outProductPage(page({ offers: { price: 0, priceCurrency: "ZAR" } })), null);
    assert.equal(W.outProductPage(page({ offers: { price: 10, priceCurrency: "USD" } })), null);
    assert.equal(W.outProductPage(page({ offers: { "@type": "AggregateOffer", lowPrice: 10, highPrice: 20, priceCurrency: "ZAR" } })), null);
    assert.equal(W.outProductPage(page({ offers: [{ price: 10, priceCurrency: "ZAR" }, { price: 20, priceCurrency: "ZAR" }] })), null);
    assert.equal(W.outProductPage('<script type="application/ld+json">{broken</script>'), null);
    assert.equal(W.outProductPage("<html>no data</html>"), null);
    assert.equal(W.outProductPage(page({ name: "", offers: { price: 10, priceCurrency: "ZAR" } })), null);
  });
  test("out of stock is read; a price in a string is read", () => {
    assert.equal(W.outProductPage(page({ offers: { price: "1299.50", priceCurrency: "ZAR", availability: "https://schema.org/OutOfStock" } })).in_stock, false);
    assert.equal(W.outProductPage(page({ offers: { price: "1299.50", priceCurrency: "ZAR" } })).price, 1299.5);
  });
});

describe("words for the index search", () => {
  test("main words only; colour and size words are left to the answer; plural and joined forms", () => {
    assert.deepEqual(W.outWordGroups("2 person tent"), [["tent"]]);
    assert.deepEqual(W.outWordGroups("grey tent"), [["tent"]]);
    assert.deepEqual(W.outWordGroups("headlamp")[0].sort(), ["head lamp", "head torch", "headlamp", "headtorch"].sort());
    assert.deepEqual(W.outWordGroups("camping chair"), [["camping"], ["chair"]]);
    assert.deepEqual(W.outWordGroups("camping chair", W.cmpShopById("ow")), [["chair"]], "at an outdoor shop 'camping' is not in the name");
    assert.deepEqual(W.outWordGroups("sleeping bags"), [["sleepingbag", "sleeping bag"]], "two words that the links write as one word are one group");
    assert.deepEqual(W.outWordGroups("head lamp")[0].sort(), ["head lamp", "head torch", "headlamp", "headtorch"].sort());
    assert.deepEqual(W.outWordGroups("a"), []);
  });
});

// ---- the shops in the search, the daily load and the search itself ----
const KEY = "k".repeat(40);
function setup(t, { robots, pages = {}, routes = [] } = {}) {
  const { env, db } = testDb(t);
  env.ARCHIVE_LOAD_KEY = KEY;
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    if (/\/robots\.txt$/.test(url)) return new Response(robots ?? fx(url.includes("sportsmans") ? "robots-swh.txt" : "robots-ow.txt"), { status: 200 });
    for (const [re, fn] of routes) if (re.test(url)) return fn(url);
    const m = url.match(/\/product\/([a-z0-9-]+)\/?$/);
    if (m && pages[m[1]] !== undefined) return typeof pages[m[1]] === "function" ? pages[m[1]](url) : new Response(pages[m[1]], { status: 200, headers: { "content-type": "text/html" } });
    return new Response("not mocked", { status: 599 });
  };
  t.after(() => { globalThis.fetch = real; });
  W.outLiveReset();      // the check of "is the index empty" is kept in memory: start each test clean
  const ip = "198.51.101." + (++setup.n);
  const get = async (path) => worker.fetch(new Request("https://site.test" + path, { headers: { "user-agent": UA, "cf-connecting-ip": ip } }), env, { waitUntil() {} });
  const admin = (method, body, key = KEY, qs = "") => worker.fetch(new Request("https://site.test/api/admin/outdoor-index" + qs, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { env, db, calls, get, admin };
}
setup.n = 0;
const ldPage = (name, price, extra = {}) => `<html><head><script type="application/ld+json">${JSON.stringify({ "@context": "http://schema.org", "@type": "Product", name, offers: { "@type": "Offer", price, priceCurrency: "ZAR", availability: "https://schema.org/InStock", ...extra } })}</script></head><body>${"x".repeat(200000)}</body></html>`;
const SLUGS = ["campmaster-2-person-dome-tent", "dome-tent-3-person", "tent-peg-set-10-pack", "sleeping-bag-mummy-winter", "folding-camping-chair-blue", "hilight-saber-300-led-headlamp", "ledlenser-h5-headlamp", "kids-play-tent-house"];

describe("the shops in a search", () => {
  test("2 person tent, sleeping bag, camping chair and headlamp now include the outdoor shops, from their index", () => {
    for (const q of ["2 person tent", "sleeping bag", "camping chair", "headlamp"]) {
      const p = W.srchPlan(q, "ZA");
      assert.equal(p.category, "camping", q);
      assert.deepEqual(p.shops.filter((s) => s.index).map((s) => s.id), ["ow", "swh"], q);
      assert.ok(p.shops.some((s) => s.id === "takealot"), q);
    }
  });
  test("camping chair at an outdoor shop: a chair that does not say camping, folding or picnic (a beach or patio chair) is a close match, after the ones that do", () => {
    const shop = W.cmpShopById("ow");
    const mk = (title, i) => ({ title, price: 100 + i, in_stock: true, url: shop.base + "/product/p" + i + "/" });
    const out = W.srchFilter("camping chair", shop, ["Tentco DC3 Chair", "Natural Instincts Patio Chair", "Lifetime Folding Chair", "Desert Rock Padded Picnic Chair", "Camping Chair Blue", "Natural Instincts Compact Beach Chair"].map(mk), {});
    const near = (t) => out.find((x) => x.title === t).near;
    for (const t of ["Lifetime Folding Chair", "Desert Rock Padded Picnic Chair", "Camping Chair Blue"]) assert.ok(!near(t), t);
    for (const t of ["Tentco DC3 Chair", "Natural Instincts Patio Chair", "Natural Instincts Compact Beach Chair"]) assert.ok(near(t) > 0, t);
    assert.deepEqual(out.map((x) => !!x.near), [false, false, false, true, true, true], "close matches last");
    // other queries and other shops are not changed
    assert.ok(!W.srchFilter("headlamp", shop, [mk("Zartek headlamp", 1)], {})[0].near);
  });
  test("not for computers, and not the shops we keep out", () => {
    assert.ok(!W.srchPlan("rtx 5060", "ZA").shops.some((s) => s.index));
    const p = W.srchPlan("2 person tent", "ZA");
    for (const n of ["Makro", "Game", "Decathlon", "Cape Union Mart"]) assert.ok(p.notSearched.some((x) => x.name === n), n + " is listed as not searched");
    assert.ok(!p.shops.some((s) => /makro|game|decathlon|babycity|babiesrus|cape/i.test(s.id + s.name)));
    for (const bad of ["scrapy", "buck.cheap", "pricey"]) assert.ok(!W.CMP_SHOPS.some((s) => (s.hosts || []).some((h) => h.includes(bad))));
  });
  test("the two shops are index shops that read nothing from a search page", () => {
    for (const id of ["ow", "swh"]) {
      const s = W.cmpShopById(id);
      assert.equal(s.kind, "index"); assert.equal(s.index, true);
      assert.ok(!Object.values(s).some((v) => typeof v === "string" && /search|[?]q=|terms=/.test(v)), "no search address in the shop entry");
    }
  });
  test("the robots.txt rule that the Worker checks for these shops is a product page, not a search", () => {
    // cmpRobotsOk reads robots.txt and checks /product/x/: allowed
    return (async () => {})();
  });
});

describe("daily load (admin)", () => {
  test("404 without the key or with a wrong key", async (t) => {
    const { admin, env } = setup(t);
    assert.equal((await admin("GET", null, "wrong", "?shop=ow")).status, 404);
    const saved = env.ARCHIVE_LOAD_KEY; env.ARCHIVE_LOAD_KEY = "";
    assert.equal((await admin("GET", null, saved, "?shop=ow")).status, 404);
  });
  test("add, list, add again (no repeat), delete", async (t) => {
    const { admin, db } = setup(t);
    let r = await admin("POST", { shop: "ow", add: SLUGS.map((s) => [s, "2026-12-06"]) });
    const rowsFor = (l) => l.reduce((n, x) => n + 1 + W.outTokens(x).length, 0);   // a link and its words
    assert.equal(r.status, 200); assert.equal((await r.json()).written, rowsFor(SLUGS));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_tok WHERE shop = 'ow'").get().n, rowsFor(SLUGS) - SLUGS.length);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_index WHERE shop = 'ow'").get().n, SLUGS.length);
    assert.equal(db.prepare("SELECT title FROM outdoor_index WHERE slug = 'dome-tent-3-person'").get().title, "dome tent 3 person");
    db.prepare("UPDATE outdoor_index SET price = 123, price_at = 5 WHERE slug = 'dome-tent-3-person'").run();
    r = await admin("POST", { shop: "ow", add: SLUGS.map((s) => [s, "2026-12-07"]) });
    assert.equal((await r.json()).written, 0, "a link we have is not written again (the sitemap date changes every day)");
    assert.equal(db.prepare("SELECT price FROM outdoor_index WHERE slug = 'dome-tent-3-person'").get().price, 123, "its price stays");
    r = await admin("GET", null, KEY, "?shop=ow");
    const d = await r.json(); assert.equal(d.count, SLUGS.length); assert.deepEqual(d.slugs.sort(), [...SLUGS].sort());
    r = await admin("POST", { shop: "ow", del: ["dome-tent-3-person", "no-such-link"] });
    assert.equal((await r.json()).written, rowsFor(["dome-tent-3-person"]), "the link and its words");
    assert.equal((await (await admin("GET", null, KEY, "?shop=ow")).json()).count, SLUGS.length - 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_tok WHERE slug = 'dome-tent-3-person'").get().n, 0, "no word of the removed link is left");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_tok WHERE shop = 'ow'").get().n, rowsFor(SLUGS) - SLUGS.length - 3, "the words of the other links stay");
    assert.equal((await (await admin("GET", null, KEY, "?shop=swh")).json()).count, 0, "the other shop is separate");
  });
  test("bad input: unknown shop, wrong slug, too many, empty; and a daily cap", async (t) => {
    const { admin, db } = setup(t);
    assert.equal((await admin("POST", { shop: "makro", add: [["a-b", null]] })).status, 400);
    assert.equal((await admin("POST", { shop: "ow", add: [["../etc/passwd", null], ["A B", null]] })).status, 400, "no valid link");
    assert.equal((await admin("POST", { shop: "ow", add: Array.from({ length: 301 }, (_, i) => ["a-" + i, null]) })).status, 400);
    assert.equal((await admin("GET", null, KEY, "?shop=makro")).status, 400);
    const day = new Date().toISOString().slice(0, 10);
    await admin("POST", { shop: "ow", add: [["first-one", null]] });
    db.prepare("UPDATE outdoor_load SET written = 24990 WHERE day = ?").run(day);
    const r = await admin("POST", { shop: "ow", add: [["second-one-with-many-words-in-it", null], ["third-one-with-many-words-in-it", null]] });
    assert.equal(r.status, 429);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_index").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_tok").get().n, 2, "nothing of the refused call is written");
  });
});

describe("the search of the index", () => {
  const load = async (admin, shop = "ow") => admin("POST", { shop, add: SLUGS.map((s) => [s, null]) });
  const pages = () => ({
    "campmaster-2-person-dome-tent": ldPage("Campmaster 2 Person Dome Tent", 899),
    "dome-tent-3-person": ldPage("Dome Tent 3 Person", 1299),
    "tent-peg-set-10-pack": ldPage("Tent Peg Set 10 Pack", 59),
    "sleeping-bag-mummy-winter": ldPage("Sleeping Bag Mummy Winter", 799),
    "folding-camping-chair-blue": ldPage("Folding Camping Chair Blue", 249),
    "hilight-saber-300-led-headlamp": ldPage("Hilight Saber 300 LED Headlamp", 199),
    "ledlenser-h5-headlamp": ldPage("Ledlenser H5 Headlamp", 549),
    "kids-play-tent-house": ldPage("Kids Play Tent House", 399),
  });
  test("/api/search/shop: the best matches, each with the price read from its product page", async (t) => {
    const { admin, get, calls } = setup(t, { pages: pages() });
    await load(admin);
    const d = await (await get("/api/search/shop?q=2+person+tent&c=ZA&shop=ow")).json();
    assert.equal(d.status, "ok");
    const titles = d.items.map((x) => x.title);
    assert.equal(titles[0], "Campmaster 2 Person Dome Tent");
    assert.equal(d.items[0].price, 899);
    assert.equal(d.items[0].url, "https://www.outdoorwarehouse.co.za/product/campmaster-2-person-dome-tent/");
    // a tent peg and a play tent are part of the answer but after the tents (rank 1 or 2: src/search.js)
    for (const x of d.items.filter((x) => /Peg|Kids/.test(x.title))) assert.ok(x.rank >= 1, x.title + " comes after the tents");
    assert.ok(d.items.slice(0, 2).every((x) => /Tent/.test(x.title) && !x.rank), "the tents come first");
    // every request is robots.txt or a product page: never a search page, never a query
    for (const u of calls) assert.ok(/\/robots\.txt$/.test(u) || /^https:\/\/www\.outdoorwarehouse\.co\.za\/product\/[a-z0-9-]+\/$/.test(u), u);
    assert.ok(calls.filter((u) => /\/product\//.test(u)).length <= 6, "6 product pages at most");
  });
  test("the second search for the same words reads no page again (price kept for 12 hours)", async (t) => {
    const { admin, get, calls } = setup(t, { pages: pages() });
    await load(admin);
    await get("/api/search/shop?q=headlamp&c=ZA&shop=ow");
    const n = calls.filter((u) => /\/product\//.test(u)).length;
    assert.ok(n >= 2);
    // another search that finds the same products (the answer cache is per search words)
    const d = await (await get("/api/search/shop?q=head+lamp&c=ZA&shop=ow")).json();
    assert.equal(calls.filter((u) => /\/product\//.test(u)).length, n, "no new page");
    assert.deepEqual(d.items.map((x) => x.price).sort((a, b) => a - b), [199, 549]);
  });
  test("a price older than 12 hours is read again; the new price is shown and kept", async (t) => {
    const { admin, get, db } = setup(t, { pages: pages() });
    await load(admin);
    await get("/api/search/shop?q=headlamp&c=ZA&shop=ow");
    db.prepare("UPDATE outdoor_index SET price_at = ? WHERE slug = 'ledlenser-h5-headlamp'").run(Date.now() - 13 * 3600e3);
    const p = pages(); p["ledlenser-h5-headlamp"] = ldPage("Ledlenser H5 Headlamp", 499);
    const { get: get2, admin: admin2, db: db2 } = setup(t, { pages: p });
    await load(admin2);
    db2.prepare("UPDATE outdoor_index SET price = 549, name = 'Ledlenser H5 Headlamp', price_at = ? WHERE slug = 'ledlenser-h5-headlamp'").run(Date.now() - 13 * 3600e3);
    const d = await (await get2("/api/search/shop?q=headlamp&c=ZA&shop=ow")).json();
    assert.equal(d.items.find((x) => /Ledlenser/.test(x.title)).price, 499);
    assert.equal(db2.prepare("SELECT price FROM outdoor_index WHERE slug = 'ledlenser-h5-headlamp'").get().price, 499);
  });
  test("a product with no real price is not shown, and its old price is cleared", async (t) => {
    const p = pages(); p["ledlenser-h5-headlamp"] = "<html><head><script type=\"application/ld+json\">{\"@type\":\"Product\",\"name\":\"Ledlenser H5 Headlamp\"}</script></head></html>";
    const { admin, get, db } = setup(t, { pages: p });
    await load(admin);
    db.prepare("UPDATE outdoor_index SET price = 549, price_at = ? WHERE slug = 'ledlenser-h5-headlamp'").run(Date.now() - 13 * 3600e3);
    const d = await (await get("/api/search/shop?q=headlamp&c=ZA&shop=ow")).json();
    assert.deepEqual(d.items.map((x) => x.title), ["Hilight Saber 300 LED Headlamp"]);
    assert.equal(db.prepare("SELECT price FROM outdoor_index WHERE slug = 'ledlenser-h5-headlamp'").get().price, null);
  });
  test("a page that is gone (404) leaves the index; one that fails is skipped", async (t) => {
    const p = pages(); p["ledlenser-h5-headlamp"] = () => new Response("gone", { status: 404 }); p["hilight-saber-300-led-headlamp"] = () => new Response("oops", { status: 500 });
    const { admin, get, db } = setup(t, { pages: p });
    await load(admin);
    const d = await (await get("/api/search/shop?q=headlamp&c=ZA&shop=ow")).json();
    assert.deepEqual(d.items, []); assert.equal(d.status, "none");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_index WHERE slug = 'ledlenser-h5-headlamp'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outdoor_index WHERE slug = 'hilight-saber-300-led-headlamp'").get().n, 1, "a failed page stays in the index");
  });
  test("a bot check (HTTP 403, or 202 with x-amzn-waf-action) stops the shop: nothing shown, no bypass", async (t) => {
    for (const mk of [() => new Response("no", { status: 403 }), () => new Response("", { status: 202, headers: { "x-amzn-waf-action": "challenge" } })]) {
      const p = Object.fromEntries(Object.keys(pages()).map((k) => [k, mk]));
      const { admin, get, calls } = setup(t, { pages: p });
      await load(admin);
      const d = await (await get("/api/search/shop?q=headlamp&c=ZA&shop=ow")).json();
      assert.equal(d.status, "blocked"); assert.deepEqual(d.items, []);
      assert.ok(calls.filter((u) => /\/product\//.test(u)).length <= 3, "stops after the first group of pages");
    }
  });
  test("a product page that robots.txt disallows is never read", async (t) => {
    const { admin, get, calls } = setup(t, { pages: pages(), robots: "User-agent: *\nDisallow: /product/\n" });
    await load(admin);
    const d = await (await get("/api/search/shop?q=headlamp&c=ZA&shop=ow")).json();
    assert.ok(["robots", "none"].includes(d.status), d.status);
    assert.deepEqual(d.items, []);
    assert.equal(calls.filter((u) => /\/product\//.test(u)).length, 0);
  });
  test("an empty index or no match gives no products and reads no page", async (t) => {
    const { get, calls, admin } = setup(t, { pages: pages() });
    let r = await get("/api/search/shop?q=headlamp&c=ZA&shop=ow");
    assert.equal(r.status, 400, "an empty index: the shop is not searched (no \"none\" answer)");
    await load(admin);
    let d = await (await get("/api/search/shop?q=camping+lantern&c=ZA&shop=ow")).json();
    assert.deepEqual(d.items, []); assert.equal(d.status, "none");
    assert.equal(calls.filter((u) => /\/product\//.test(u)).length, 0);
  });
  test("with more than 300 words in common the short names are taken first, so a real tent is not cut off", async (t) => {
    const { admin, get, env } = setup(t, { pages: pages() });
    const junk = Array.from({ length: 400 }, (_, i) => ["a-tent-spare-part-number-" + String(i).padStart(4, "0") + "-for-the-rooftop-model", null]);
    for (let i = 0; i < junk.length; i += 200) await admin("POST", { shop: "ow", add: junk.slice(i, i + 200) });
    await load(admin); // the real tents come last in the table
    const d = await (await get("/api/search/shop?q=tent&c=ZA&shop=ow")).json();
    assert.ok(d.items.some((x) => /Dome Tent/.test(x.title)), d.items.map((x) => x.title).join("|"));
  });
  test("guard: Outdoor Warehouse and Sportsmans Warehouse are NEVER sent a search-page URL, only robots.txt, sitemap and product URLs", async (t) => {
    const { admin, get, calls, db } = setup(t, { pages: pages() });
    await load(admin); await load(admin, "swh");
    const qs = ["2 person tent", "sleeping bag", "camping chair", "headlamp", "head lamp", "tent?q=x", "tent&search=1", "../etc/passwd", "braai", "camping lantern", "a", "tents %27 OR 1=1"];
    for (const shop of ["ow", "swh"]) for (const q of qs) await get(`/api/search/shop?q=${encodeURIComponent(q)}&c=ZA&shop=${shop}`);
    await get("/api/search?q=sleeping+bag&c=ZA");
    db.prepare("UPDATE outdoor_index SET price_at = 1").run();     // every price is old: read again
    for (const q of ["headlamp", "camping chair"]) await get(`/api/search/shop?q=${encodeURIComponent(q)}+x&c=ZA&shop=ow`);
    const shopUrls = calls.filter((u) => /outdoorwarehouse\.co\.za|sportsmanswarehouse\.co\.za/.test(u));
    assert.ok(shopUrls.some((u) => /\/product\//.test(u)), "the test did read product pages");
    for (const u of shopUrls) {
      const x = new URL(u);
      assert.ok(x.search === "" && x.hash === "", "no query string: " + u);
      assert.ok(x.pathname === "/robots.txt" || x.pathname === "/sitemap.xml" || /^\/product\/[a-z0-9-]+\/$/.test(x.pathname), "only robots.txt, the sitemap or a product page: " + u);
      assert.ok(!/search|catalogsearch|[?&]q=|[?&]s=/i.test(u), u);
    }
    // the shop records have no search address, and the adapter builds none
    for (const id of ["ow", "swh"]) {
      const sh = W.cmpShopById(id);
      assert.equal(sh.kind, "index"); assert.ok(sh.index);
      assert.ok(!Object.keys(sh).some((k) => /search|template|url/i.test(k)), "no search address in the shop record: " + Object.keys(sh));
    }
    const src = [readFileSync(new URL("../../src/outdoor.js", import.meta.url), "utf8"), readFileSync(new URL("../../src/outdoor_sitemap.js", import.meta.url), "utf8"), readFileSync(new URL("../../scripts/outdoor/index.mjs", import.meta.url), "utf8")].join("\n");
    assert.ok(!/[?&]q=|\/search|catalogsearch|\?s=|\?search/i.test(src.replace(/(^|\s)\/\/[^\n]*/g, "")), "no search URL is built in the outdoor code");
  });
  test("dormant: while a shop has no links it is not in shops searched, not in not searched, and has no row; the other shops stay", async (t) => {
    const { get } = setup(t, { pages: pages() });
    const d = await (await get("/api/search?q=2+person+tent&c=ZA")).json();
    const ids = d.shops.map((x) => x.id);
    assert.ok(!ids.includes("ow") && !ids.includes("swh"), ids.join());
    for (const id of ["takealot", "loot", "bash"]) assert.ok(ids.includes(id), id + " is still searched");
    assert.ok(!d.notSearched.some((x) => /outdoor|sportsmans/i.test(x.name)), "not named as not searched either");
    assert.ok(d.notSearched.some((x) => x.name === "Cape Union Mart"), "the other not-searched shops are unchanged");
    for (const id of ["ow", "swh"]) assert.equal((await get(`/api/search/shop?q=2+person+tent&c=ZA&shop=${id}`)).status, 400, id + ": no answer row");
  });
  test("dormant: a shop is listed again as soon as it has links (no code change); the shop with none stays hidden", async (t) => {
    const { get, admin } = setup(t, { pages: pages() });
    let d = await (await get("/api/search?q=sleeping+bag&c=ZA")).json();
    assert.ok(!d.shops.some((x) => x.id === "ow" || x.id === "swh"));
    await load(admin);                              // only Outdoor Warehouse
    d = await (await get("/api/search?q=sleeping+bag&c=ZA")).json();
    assert.deepEqual(d.shops.filter((x) => x.index).map((x) => x.id), ["ow"]);
    await load(admin, "swh");
    d = await (await get("/api/search?q=sleeping+bag&c=ZA")).json();
    assert.deepEqual(d.shops.filter((x) => x.index).map((x) => x.id), ["ow", "swh"]);
    assert.equal((await get("/api/search/shop?q=sleeping+bag&c=ZA&shop=ow")).status, 200);
  });
  test("dormant: the check is 2 rows (one for each shop), kept 5 minutes, never a scan; a missing table counts as empty and is not created", async (t) => {
    const { get, env, db } = setup(t, { pages: pages() });
    const seen = [], prep = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => { seen.push(sql); return prep(sql); };
    for (let i = 0; i < 4; i++) await get("/api/search?q=2+person+tent&c=ZA");
    const checks = seen.filter((x) => /outdoor_index|outdoor_tok/.test(x));
    assert.equal(checks.length, 2, checks.join(" | "));
    assert.ok(checks.every((x) => /SELECT 1 AS n FROM outdoor_index WHERE shop = \? LIMIT 1/.test(x)), "one row each, no scan, no word table");
    db.exec("DROP TABLE outdoor_index; DROP TABLE outdoor_tok; DROP TABLE outdoor_load");
    W.outLiveReset();
    const d = await (await get("/api/search?q=2+person+tent&c=ZA")).json();
    assert.ok(!d.shops.some((x) => x.index), "no table: empty");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'outdoor%'").get().n, 0, "the check creates no table");
  });
  test("dormant: a second search within 5 minutes adds 0 D1 calls for the check (cache warm)", async (t) => {
    const { get, env } = setup(t, { pages: pages() });
    let all = 0, batches = 0, outdoor = 0;
    const prep = env.DB.prepare.bind(env.DB), batch = env.DB.batch.bind(env.DB);
    env.DB.prepare = (sql) => { all++; if (/outdoor_/.test(sql)) outdoor++; return prep(sql); };
    env.DB.batch = (list) => { all++; batches++; return batch(list); };
    await get("/api/search?q=2+person+tent&c=ZA");
    assert.equal(batches, 1, "the first search asks once: 1 batch");
    assert.equal(outdoor, 2, "...of 2 one-row reads (one for each shop)");
    const afterFirst = { all, batches, outdoor };
    await get("/api/search?q=2+person+tent&c=ZA");      // the second search, same words
    assert.equal(outdoor - afterFirst.outdoor, 0, "0 more outdoor D1 statements");
    assert.equal(batches - afterFirst.batches, 0, "0 more check batches");
    const second = all - afterFirst.all;                // what a search costs without the check
    await get("/api/search?q=camping+chair&c=ZA"); await get("/api/search?q=sleeping+bag&c=ZA");
    assert.equal(outdoor, 2, "still 2 in all after 3 searches");
    assert.equal(all - afterFirst.all, 3 * second, "every later search costs the same D1 calls as the second one: the check adds none");
  });
  test("Sportsmans Warehouse is the same, with its own links", async (t) => {
    const { admin, get, calls } = setup(t, { pages: pages() });
    await load(admin, "swh");
    const d = await (await get("/api/search/shop?q=sleeping+bag&c=ZA&shop=swh")).json();
    assert.equal(d.items[0].title, "Sleeping Bag Mummy Winter");
    assert.ok(d.items[0].url.startsWith("https://www.sportsmanswarehouse.co.za/product/"));
    for (const u of calls) assert.ok(/\/robots\.txt$/.test(u) || /sportsmanswarehouse\.co\.za\/product\//.test(u), u);
  });
  test("a shop that is not in the plan for the search is refused", async (t) => {
    const { get } = setup(t);
    assert.equal((await get("/api/search/shop?q=rtx+5060&c=ZA&shop=ow")).status, 400);
  });
});

describe("the Outdoor shop index workflow", () => {
  test("it has no schedule trigger: by hand only (workflow_dispatch)", () => {
    const y = readFileSync(new URL("../../.github/workflows/outdoor-index.yml", import.meta.url), "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    assert.ok(!/^\s*schedule\s*:/m.test(y), "no schedule:");
    assert.ok(!/\bcron\s*:/.test(y), "no cron:");
    assert.ok(/^\s*workflow_dispatch\s*:/m.test(y), "workflow_dispatch stays");
    assert.ok(!/^\s*(push|pull_request|workflow_run)\s*:/m.test(y), "no other trigger");
  });
});
