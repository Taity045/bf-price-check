// PR 6: clean-up. The home page strip shows price drops only (PR 3), so the flyer parts of a home card are dead and are
// removed: the flyer meta line, the "for N" price, the " · flyer" shop text and the ".dtag.fly" tag style. The unused
// "For you" kind helpers (homeCat, homeCatRules, #fyCats) are removed too. The flyer server code and data stay:
// /api/home, search, compare, Ask AI and the planner still use src/flyer.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const SRC = readFileSync(new URL("../../src/home.js", import.meta.url), "utf8");
const PAGE = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const drop = (o = {}) => W.homeDropItem({ host: "www.takealot.com", title: "Product 1", price: 800, med: 1000, n: 5, currency: "ZAR", verdict: "Real deal", checked: Date.now() - 36e5, url: "https://www.takealot.com/p/PLID00001", ...o });

describe("PR 6: no flyer parts in the home card", () => {
  test("a card has the price-drop parts only", () => {
    const html = W.homeCard(drop(), Date.now());
    assert.match(html, /^<a class="dcard" href="\/\?u=[^"]+" data-kind="drop"><span class="dshop">[^<]+<\/span><span class="dtag">Lowest price we found<\/span>/);
    assert.match(html, /<span class="dmeta">Usual price R\s?1[\s\u00a0]?000 · <b>Save R\s?200<\/b><br>From 5 older prices · Checked today<\/span><\/a>$/);
    assert.ok(!/ · flyer|dtag fly|<small>|Normal price/.test(html));
  });
  test("the flyer branches, the tag style and the kind helpers are gone", () => {
    assert.ok(!/kind === "flyer"\s*;?\s*\n\s*const meta|" · flyer"|" fly"/.test(SRC), "no flyer branch in homeCard");
    assert.ok(!/homeCat|fyCats/.test(SRC), "no homeCat or homeCatRules");
    assert.equal(W.homeCat, undefined); assert.equal(W.homeCatRules, undefined);
    assert.ok(!/\.dtag\.fly|\.dprice small/.test(PAGE), "no flyer tag style in the page");
  });
  // A small fixture flyer, put in place of the real flyer list for this test only, so new flyer data never breaks it.
  const FIX = { id: "fixflyer", shop: "Test Shop", region: "Test region", fine: null, site: "Test Shop site", home: "https://shop.test/", own: /^test shop\b/,
    label: "Test Shop (Test region flyer, valid 5\u201311 Jan)",
    data: { shop: "Test Shop", region: "Test region", fine_print: null, valid_from: "2026-01-05", valid_to: "2026-01-11",
      deals: [{ id: "fix-1", title: "Test Beans 400 g", brand: "Test", price: 10, regular_price: 15, deal_text: "R10.00 each", qty: 1, unit_price: 10, is_combo: false, section: "food", valid_from: "2026-01-05", valid_to: "2026-01-11" }] } };
  const withFixture = (t) => { const real = W.FLYERS.splice(0, W.FLYERS.length, FIX); t.after(() => { W.FLYERS.splice(0, W.FLYERS.length, ...real); }); };
  test("the flyer server code stays: /api/home has a flyer deal only while its flyer is valid (fixture flyer)", (t) => {
    assert.equal(typeof W.homeFlyer, "function");
    withFixture(t);
    const during = W.homeFlyer(Date.parse("2026-01-08T08:00:00Z"));
    assert.equal(during.length, 1);
    assert.equal(during[0].kind, "flyer"); assert.equal(during[0].title, "Test Beans 400 g"); assert.equal(during[0].saving, 5);
    assert.equal(W.homeFlyer(Date.parse("2026-01-11T22:00:00Z")).length, 0, "00:00 SAST on 12 Jan: the flyer ended");
    assert.equal(W.homeFlyer(Date.parse("2026-01-04T12:00:00Z")).length, 0, "before the flyer starts");
  });
});
