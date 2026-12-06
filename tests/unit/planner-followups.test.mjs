// Follow-ups from the first live planner run (7 Dec 2026):
//   (a) everyday English words are never "fixed" into a product word ("swaddle" stayed "saddle");
//   (b) a bicycle item never gets a motorbike, scooter or car product (a Honda motorbike indicator set was "bike lights");
//   (c) a goal with a budget ("home office setup under R10k") opens the planner; a product with a budget does not;
//   (d) the AI's shop searches are plain words ("swaddle blanket", not "organic cotton muslin swaddle blanket").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const page = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const GOAL_RE = (0, eval)(page.match(/const GOAL_RE = (\/.+\/i);\n/)[1]);

describe("(a) spelling: everyday words stay as typed", () => {
  test("swaddle stays swaddle, start stays start", () => {
    assert.equal(W.srchFixWord("swaddle"), "swaddle");
    assert.equal(W.srchFix("cotton muslin swaddle blanket"), "cotton muslin swaddle blanket");
    assert.equal(W.srchShopQ("swaddle blanket"), "swaddle blanket");
    assert.equal(W.srchFixed("swaddle blanket"), null, "no 'searched for' note");
    assert.equal(W.srchFix("start cycling"), "start cycling");
  });
  test("other common words that were changed before stay too", () => {
    for (const [w, was] of [["right", "light"], ["place", "plate"], ["while", "white"], ["night", "light"], ["better", "butter"], ["change", "charge"], ["trowel", "towel"], ["roaster", "toaster"], ["wedding", "bedding"], ["horse", "house"]]) {
      assert.equal(W.srchFixWord(w), w, `${w} (was ${was})`);
    }
  });
  test("real typos are still fixed", () => {
    for (const [bad, good] of [["samsng", "samsung"], ["frige", "fridge"], ["kettel", "kettle"], ["iphne", "iphone"], ["headphnes", "headphones"], ["phillips", "philips"], ["moisturizer", "moisturiser"]]) assert.equal(W.srchFixWord(bad), good, bad);
    assert.equal(W.srchShopQ("samsng galaxy"), "samsung galaxy");
  });
  test("the list holds only words that are not known product words", () => {
    assert.ok(W.SRCH_COMMON.size > 500);
    for (const w of ["samsung", "fridge", "kettle", "light", "saddle"]) assert.ok(!W.SRCH_COMMON.has(w), w);
  });
});

describe("(b) bicycle items: no motorbike, scooter or car products", () => {
  // the item from the live run ("start cycling", Loot)
  const lights = { item: "front and rear lights", search_query: "bike lights set", match_any: ["lights", "bike light"], avoid: ["car light", "helmet light"], required_attributes: [], price_min: 300, price_max: 800 };
  const row = (title, price = 749) => ({ title, price, url: "https://www.loot.co.za/product/x/" + encodeURIComponent(title).slice(0, 20), shop: "Loot" });
  test("the Honda motorbike indicator set is not a bike light", () => {
    for (const t of ["Generic Bike Tail Lamp Chopper Style Plastic Indicators Light Bulbs Set for Hond",
      "Generic Bike Tail Lamp Chopper Style Plastic Indicators Light Bulbs Set for Honda CB400 CB1000 Motorcycle Rear Light"]) {
      const m = W.plMatch(lights, row(t));
      assert.equal(m.ok, false, t); assert.match(m.why, /^vehicle: /);
    }
    assert.equal(W.plPick(lights, [row("Generic Bike Tail Lamp Chopper Style Plastic Indicators Light Bulbs Set for Hond")]).pick, null);
  });
  test("motorcycle, scooter, car and brand signals are refused for a bicycle item", () => {
    for (const t of ["Motorcycle Bike LED Light Set", "Electric Scooter Front Light", "Yamaha Bike Indicator Lights", "Car Bike Light 12V", "Turn Signal Lights for Motorbike"]) assert.equal(W.plMatch(lights, row(t, 400)).ok, false, t);
  });
  test("real bicycle products still match", () => {
    assert.equal(W.plMatch(lights, row("Rechargeable Bike Lights Set Front and Rear USB", 399)).ok, true);
    const helmet = { item: "helmet", search_query: "cycling helmet", match_any: ["helmet"], avoid: [], required_attributes: [] };
    assert.equal(W.plMatch(helmet, row("Cairbull Venger Elite Road Cycling Helmet", 799)).ok, true);
    const rack = { item: "bike rack", search_query: "bike rack for car", match_any: ["bike rack"], avoid: [], required_attributes: [] };
    assert.equal(W.plMatch(rack, row("2 Bike Rack for Car Tow Bar", 900)).ok, true, "the item itself names the car");
  });
  test("items that are not for a bicycle are not changed", () => {
    const tent = { item: "tent", search_query: "2 person tent", match_any: ["tent"], avoid: [], required_attributes: [] };
    assert.equal(W.plMatch(tent, row("Car Roof Tent 2 Person", 900)).ok, true);
  });
});

describe("(c) the box: a goal with a budget opens the planner", () => {
  test("goals with a budget", () => {
    for (const q of ["home office setup under R10k", "home office under R10k", "home gym under R5000", "nursery for R5000", "camping gear for R2k", "baby stuff under R3000", "cycling gear for R2k", "braai setup for R2000", "office setup"]) assert.ok(GOAL_RE.test(q), q);
  });
  test("one product with a budget is still a normal search", () => {
    for (const q of ["samsung tv under R5000", "gaming pc under R20000", "laptop for coding under R15000", "office chair under R2000", "camping chair for R500", "gym shoes under R1000", "kitchen scale under R300", "home office desk", "baby monitor"]) assert.ok(!GOAL_RE.test(q), q);
  });
});

describe("(d) the AI's shop searches are plain words", () => {
  const ai = (items) => ({ facts: {}, items: items.map(([item, search_query, match_any]) => ({ item, why: "x", search_query, match_any, avoid: [], required_attributes: [], nice_to_have: [], price_min: 100, price_max: 500, qty: 1, priority: 1 })) });
  test("materials and sales words the user did not write are taken out", () => {
    const p = W.plValidate(ai([["cotton muslin swaddle blanket", "cotton muslin swaddle blanket", ["swaddle blanket"]], ["organic cotton onesie bodysuit", "organic cotton onesie bodysuit", ["onesie", "bodysuit"]],
      ["soft hooded towel", "soft hooded towel", ["hooded towel"]], ["portable baby monitor", "portable baby monitor", ["baby monitor"]], ["diaper bag", "travel diaper bag", ["diaper bag"]]]), "baby essentials");
    assert.deepEqual(p.items.map((x) => x.search_query), ["swaddle blanket", "onesie bodysuit", "hooded towel", "baby monitor", "travel diaper bag"]);
    assert.equal(p.items[0].item, "cotton muslin swaddle blanket", "the item name is not changed");
    assert.deepEqual(p.items[0].match_any, ["swaddle blanket"]);
  });
  test("a word the user wrote stays", () => {
    const p = W.plValidate(ai([["onesie", "organic cotton onesie", ["onesie"]]]), "organic cotton baby clothes");
    assert.equal(p.items[0].search_query, "organic cotton onesie");
  });
  test("a search of only such words is kept as it is", () => assert.equal(W.plShortQ("premium cotton", "baby"), "premium cotton"));
  test("other searches are not changed", () => {
    for (const q of ["2 person tent", "sleeping bag 10°C", "bike lights set", "charcoal grill", "office chair"]) assert.equal(W.plShortQ(q, "goal"), q);
  });
});
