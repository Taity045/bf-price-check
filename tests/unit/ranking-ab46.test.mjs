// AB-46: books and media after the products, devices before small items for a maker alone, no strays in
// "All matching results", and no top price tier first with no budget and no quality words.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const tk = () => W.cmpShopById("takealot");
const L = (ts) => ts.map((t, i) => ({ title: t, price: 50 + i * 100, url: "https://www.takealot.com/x/PLID" + (i + 1), in_stock: true }));
const order = (q, ts) => W.srchFilter(q, tk(), L(ts)).map((r) => (r.rank === 3 ? "media:" : r.rank ? "after:" : "") + r.title);
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
function fakeAI(replies) {
  const calls = [];
  return { calls, async run(model, input) { calls.push({ model, input }); const r = replies[calls.length - 1]; if (r instanceof Error) throw r; return { response: typeof r === "function" ? r(input) : r }; } };
}

describe("AB-46: books and media after the products (search)", () => {
  test("airfryer: air fryers before air fryer cookbooks (even when the books cost less)", () => {
    assert.deepEqual(order("airfryer", ["The Air Fryer Cookbook (Paperback)", "Air Fryer Recipes for Beginners", "Russell Hobbs Air Fryer 5L", "Philips Airfryer 3000 with recipe book"]),
      ["Russell Hobbs Air Fryer 5L", "Philips Airfryer 3000 with recipe book", "media:The Air Fryer Cookbook (Paperback)", "media:Air Fryer Recipes for Beginners"]);
  });
  test("samsng / samsung: devices first, then small items (memory cards, earbuds), then the book", () => {
    for (const q of ["samsng", "samsung"]) {
      const r = order(q, ["The Samsung Man's Path To Success (Paperback)", "Samsung EVO Plus 128GB microSD Memory Card", "Samsung Galaxy Buds FE", "Samsung Galaxy A16 128GB", "Samsung 55in Crystal UHD TV"]);
      assert.deepEqual(r, ["Samsung Galaxy A16 128GB", "Samsung 55in Crystal UHD TV", "after:Samsung EVO Plus 128GB microSD Memory Card", "after:Samsung Galaxy Buds FE", "media:The Samsung Man's Path To Success (Paperback)"], q);
    }
  });
  test("players, laptops and model codes with media words are products", () => {
    for (const t of ["Samsung Blu-ray Player BD-J5500", "LG DVD Player DP132", "Samsung Galaxy Book4 15.6in Laptop", "Fender CD-60S Acoustic Guitar", "Bookshelf Speakers Pair", "Philips Airfryer with Recipe Book"]) assert.equal(W.srchMedia(t), false, t);
    for (const t of ["The Air Fryer Cookbook (Paperback)", "Harry Potter Box Set Hardcover", "Top Gun Maverick DVD", "Abbey Road CD", "Samsung: The Story (Kindle Edition)", "Air Fryer Recipes for Beginners"]) assert.equal(W.srchMedia(t), true, t);
  });
  test("a search for a book or media is not changed", () => {
    assert.deepEqual(order("air fryer cookbook", ["The Air Fryer Cookbook (Paperback)"]), ["The Air Fryer Cookbook (Paperback)"]);
    assert.deepEqual(order("harry potter book", ["Harry Potter Book Box Set"]), ["Harry Potter Book Box Set"]);
    assert.equal(W.srchMediaAsk("top gun dvd"), true); assert.equal(W.srchMediaAsk("bennett read kettle"), false);
  });
  test("a maker alone only: 'samsung earbuds' keeps earbuds first", () => {
    assert.equal(W.srchBrandOnly("samsung"), true); assert.equal(W.srchBrandOnly("samsung tv"), false);
    assert.deepEqual(order("samsung earbuds", ["Samsung Galaxy Buds FE Earbuds"]), ["Samsung Galaxy Buds FE Earbuds"]);
  });
});

describe("AB-46: Ask AI: no books, no strays in All matching results, no top price tier first", () => {
  test("a book is junk unless the request asks for one", () => {
    const i = W.asRules("air fryer", "ZA");
    assert.equal(W.asJunkName(i, "The Air Fryer Cookbook (Paperback)", "air fryer"), true);
    assert.equal(W.asJunkName(i, "Russell Hobbs Air Fryer 5L", "air fryer"), false);
    const b = W.asRules("air fryer cookbook", "ZA");
    assert.equal(W.asJunkName(b, "The Air Fryer Cookbook (Paperback)", "air fryer cookbook"), false);
  });
  test("the main product word: coffee machine -> machine (maker), running shoes -> shoe", () => {
    const h = W.asHeadNouns({ searchQueries: ["coffee machine"] });
    assert.ok(h.includes("machine") && h.includes("maker"));
    assert.equal(W.asHasNoun(h, "Kenwood Espresso Coffee Maker"), true);
    assert.equal(W.asHasNoun(h, "Bennett Read Coffee Grinder"), false);
    assert.equal(W.asHasNoun(W.asHeadNouns({ searchQueries: ["running shoes"] }), "Nike Revolution 7 Running Shoe"), true);
    assert.equal(W.asHasNoun(W.asHeadNouns({ searchQueries: ["air fryer"] }), "Philips Airfryer 3000"), true);
  });
  test("good coffee machine under R3000: a grinder the AI keeps is not in All matching results", async (t) => {
    quiet(t);
    const intent = W.asRules("good coffee machine under R3000", "ZA");
    const list = [["Kenwood Espresso Coffee Machine", 2399], ["Bennett Read 20 Bar Coffee Machine", 1999], ["Mellerware Coffee Maker", 899], ["Bennett Read Electric Coffee Grinder", 499], ["Coffee Machine Descaler", 99]]
      .map(([title, price], i) => ({ title, price, currency: "ZAR", shop: "Takealot", url: "https://www.takealot.com/x/PLID" + i, fit: W.asFits(intent, title, intent.searchQueries[0]), rel: 1 }));
    const env = { AI: fakeAI([JSON.stringify({ picks: [{ i: 1 }, { i: 2 }], keep: [1, 2, 3, 4] })]) };
    W.asAiReset(); W.asOrReset();
    const r = await W.asAiPick(env, "good coffee machine under R3000", intent, list, false);
    assert.equal(r.ok, true);
    const all = r.top.concat(r.rest).map((p) => p.title);
    assert.ok(!all.some((x) => /Grinder|Descaler/.test(x)), all.join(" / "));
    assert.ok(all.includes("Mellerware Coffee Maker"));
  });
  test("where can i buy a bike (no budget, no quality words): the R35k+ bikes do not lead", async (t) => {
    quiet(t);
    const q = "where can i buy a bike", intent = W.asRules(q, "ZA");
    assert.equal(W.asPlainAsk(intent, q), true);
    const bikes = [["Merida Scultura Road Bike Carbon", 38999], ["Trek Domane AL Road Bike", 35999], ["Cannondale CAAD Optimo Road Bike", 41999], ["Raleigh MTB Bike 29er", 6999], ["Titan Mountain Bike 27.5", 4999], ["Avalanche Kids Bike 20in", 2499], ["Momsen Hybrid Bike", 9999], ["Silverback Urban Bike", 7999]];
    const list = bikes.map(([title, price], i) => ({ title, price, currency: "ZAR", shop: "Cyclelab", url: "https://www.cyclelab.com/x/" + i, fit: true, rel: 1 }));
    const env = { AI: fakeAI([JSON.stringify({ picks: [{ i: 1 }, { i: 2 }, { i: 3 }], keep: [1, 2, 3, 4, 5, 6, 7, 8] })]) };
    W.asAiReset(); W.asOrReset();
    const r = await W.asAiPick(env, q, intent, list, false);
    assert.equal(r.top.length, 3);
    assert.ok(r.top.every((p) => p.price < 35000), r.top.map((p) => p.title + " " + p.price).join(" / "));
    assert.ok(r.rest.some((p) => p.price >= 35000), "the dear bikes still show in All matching results");
  });
  test("'best bike' and 'good bike' keep the AI's order", () => {
    for (const q of ["best bike", "good bike", "pro road bike"]) assert.equal(W.asPlainAsk(W.asRules(q, "ZA"), q), false, q);
    const list = [100, 200, 300, 400, 5000].map((price, i) => ({ title: "Bike " + i, price }));
    const picks = [{ i: 4 }, { i: 0 }];
    assert.deepEqual(W.asNoTopTier(W.asRules("best bike", "ZA"), "best bike", list, picks, new Set([0, 1, 2, 3, 4])), picks);
  });
  test("AB-47: picks but no keep list (missing or empty): All matching results come from the rules, without strays, books or picks", async (t) => {
    quiet(t);
    const q = "good coffee machine under R3000", intent = W.asRules(q, "ZA");
    const list = [["Kenwood Espresso Coffee Machine", 2399], ["Bennett Read 20 Bar Coffee Machine", 1999], ["Mellerware Coffee Maker", 899], ["Bennett Read Electric Coffee Grinder", 499], ["Coffee Machine Descaler", 99], ["The Coffee Machine Cookbook (Paperback)", 299], ["Russell Hobbs Coffee Machine", 3499]]
      .map(([title, price], i) => ({ title, price, currency: "ZAR", shop: "Takealot", url: "https://www.takealot.com/x/PLID" + i, fit: W.asFits(intent, title, intent.searchQueries[0]), rel: 1 }));
    for (const reply of [{ picks: [{ i: 1 }, { i: 2 }] }, { picks: [{ i: 1 }, { i: 2 }], keep: [] }]) {
      const env = { AI: fakeAI([JSON.stringify(reply)]) };
      W.asAiReset(); W.asOrReset();
      const r = await W.asAiPick(env, q, intent, list, false);
      assert.equal(r.ok, true);
      const more = r.rest.map((p) => p.title);
      assert.deepEqual(r.top.map((p) => p.title), ["Kenwood Espresso Coffee Machine", "Bennett Read 20 Bar Coffee Machine"]);
      assert.deepEqual(more, ["Mellerware Coffee Maker"], JSON.stringify(reply) + " -> " + more.join(" / "));
      assert.equal(r.total, 3);
    }
    // a keep list from the AI is used as it is (no rule fill)
    const env = { AI: fakeAI([JSON.stringify({ picks: [{ i: 1 }], keep: [1] })]) };
    W.asAiReset(); W.asOrReset();
    assert.deepEqual((await W.asAiPick(env, q, intent, list, false)).rest, []);
  });
});

