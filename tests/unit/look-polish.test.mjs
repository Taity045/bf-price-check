// Look fix (8 Dec): presentation only. The home card gets a bar of today's price against the usual price (both from the
// verdicts row), a plan says the shops and the "no history yet" line once (not under each item), and the heart of a
// search, plan or pick row sits in the top corner so the 2 row buttons fit on one line on a phone.
import assert from "node:assert/strict";
import vm from "node:vm";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";
import { PAGE, RESULT_JS } from "../helpers/onebox.mjs";

const line = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf("\n", i)); };
const fn = (src, name) => { const i = src.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return src.slice(i, src.indexOf("\n}\n", i) + 2); };
const fns = vm.runInNewContext(`${line(RESULT_JS, "const realVerdict = ")}\n${line(RESULT_JS, "const verdictLine = ")}\n${fn(RESULT_JS, "plShopsLine")}\n${fn(RESULT_JS, "plVerdictNote")}\n({ plShopsLine, plVerdictNote })`);
const drop = (o = {}) => W.homeDropItem({ host: "www.takealot.com", title: "Product 1", price: 800, med: 1000, n: 5, currency: "ZAR", verdict: "Real deal", checked: Date.now() - 36e5, url: "https://www.takealot.com/p/PLID00001", ...o });

describe("look fix: the home card bar", () => {
  test("the bar uses only the card's own prices: 800 against a usual 1000 is 20% less, the fill is 80%", () => {
    const html = W.homeCard(drop(), Date.now());
    assert.match(html, /<span class="dbar"><span class="dbt" aria-hidden="true"><i style="width:80%"><\/i><\/span><span class="dbl">20% less than usual<\/span><\/span>/);
    assert.ok(html.indexOf('class="dbar"') > html.indexOf('class="dtitle"') && html.indexOf('class="dbar"') < html.indexOf('class="dprice'), "in the markup between the name and the price; CSS shows it under the price");
  });
  test("no bar when the usual price is not above today's price, or when the saving rounds to 0%", () => {
    assert.equal(W.homeBar({ price: 100, usual: 100 }), "");
    assert.equal(W.homeBar({ price: 100, usual: 90 }), "");
    assert.equal(W.homeBar({ price: 0, usual: 90 }), "");
    assert.equal(W.homeBar({ price: 999, usual: 1000 }), "");
  });
  test("the card has no image (the saved deal data has none) and no made-up words", () => {
    const html = W.homeCard(drop(), Date.now());
    assert.ok(!/<img|score|badge/i.test(html), html);
  });
  test("the tag is in sentence case (no lone word on a new line on a phone)", () => {
    assert.match(PAGE, /\.dtag\{font:700 12px\/1\.3 var\(--sans\);text-transform:none;[^}]*text-wrap:balance\}/);
  });
});

describe("look fix: a plan says the shops once", () => {
  const item = (shops) => ({ planned: true, shops: shops.map(([id, name]) => ({ id, name })), results: Object.fromEntries(shops.map(([id, , status]) => [id, { status }])) });
  const shopLine = (x) => "Searched: " + x.shops.filter((s) => ["ok", "none"].includes(x.results[s.id].status)).map((s) => s.name).join(", ") + ".";
  test("the same shops for every item: the item line, once", () => {
    const a = item([["takealot", "Takealot", "ok"], ["loot", "Loot", "none"]]);
    assert.equal(fns.plShopsLine([a, item([["takealot", "Takealot", "ok"], ["loot", "Loot", "ok"]])], shopLine), "Searched: Takealot, Loot.");
  });
  test("different shops: each shop once, and the reason", () => {
    const a = item([["takealot", "Takealot", "ok"], ["loot", "Loot", "ok"]]), b = item([["takealot", "Takealot", "ok"], ["loot", "Loot", "none"], ["pnp", "Pick n Pay", "ok"]]);
    assert.equal(fns.plShopsLine([a, b], shopLine), "Searched: Takealot, Loot, Pick n Pay. Each item was searched at the shops that sell it.");
  });
  test("a problem on some items says \"for some items\"; on every item it does not", () => {
    const a = item([["takealot", "Takealot", "ok"], ["matrix", "Matrix Warehouse", "error"], ["hirschs", "Hirsch's", "robots"]]), b = item([["takealot", "Takealot", "ok"], ["hirschs", "Hirsch's", "robots"]]);
    const fullLine = (x) => shopLine(x) + (x.shops.some((s) => x.results[s.id].status === "error") ? " x" : "");
    assert.equal(fns.plShopsLine([a, b], fullLine), "Searched: Takealot. Couldn't search now for some items: Matrix Warehouse. Not searched: Hirsch's (the shop asks tools not to).");
  });
  test("items that are not done yet are not counted; none done: no line", () => {
    assert.equal(fns.plShopsLine([{ planned: false, shops: [], results: {} }], shopLine), "");
  });
});

describe("look fix: the no-history line once for the plan", () => {
  const v = (verdict) => ({ verdict });
  test("a real verdict stays on its row; the others are counted in one line with the one plan wording", () => {
    assert.equal(fns.plVerdictNote([v({ verdict: "Seen cheaper before" }), v(null), v({ verdict: " not enough history " })]), "Price history: not enough history yet for the other 2 picks.");
    assert.equal(fns.plVerdictNote([v({ verdict: "Seen cheaper before" }), v(null)]), "Price history: not enough history yet for the other 1 pick.");
  });
  test("no real verdict at all: one line for all the picks", () => {
    assert.equal(fns.plVerdictNote([v(null), v({})]), "Price history: not enough history yet for these 2 picks.");
    assert.equal(fns.plVerdictNote([v(null)]), "Price history: not enough history yet for this pick.");
  });
  test("every pick has a real verdict, or the verdicts were not asked yet: no line", () => {
    assert.equal(fns.plVerdictNote([v({ verdict: "Real deal" })]), "");
    assert.equal(fns.plVerdictNote([v(undefined), v(undefined)]), "");
  });
  test("the plan row shows the verdict line only for a real verdict, and no shop line under each item", () => {
    assert.match(RESULT_JS, /\$\{realVerdict\(x\.verdict\) \? `<span class="vd">\$\{esc\(verdictTxt\(x\)\)\}<\/span>` : ""\}/);
    assert.ok(!/<p class="small sshops">\$\{esc\(shopLine\(x\)\)\}<\/p>/.test(RESULT_JS));
    assert.match(PAGE, /id="plVd"/); assert.match(PAGE, /id="plShops"/);
  });
});

describe("look fix: row buttons on a phone", () => {
  test("the heart of a search, plan or pick row is in the top corner, 44 px, with its Save / Saved words for screen readers", () => {
    assert.match(PAGE, /\.slist \.sa \.fav,\.asp \.sa \.fav\{position:absolute;top:4px;right:4px;width:44px;/);
    assert.match(PAGE, /\.slist \.sa \.fav span,\.asp \.sa \.fav span\{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect\(0 0 0 0\)/);
  });
});
