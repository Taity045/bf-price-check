// LATER (the 4 items after the planner went live): camping found no sleeping bag and no camping pot, "braai for 20"
// had 1 of each and a tabletop grill, "waterproof 2 person tent 3000mm" showed a 2/4 person tent in the top 3, and
// "baby formula" showed a paperback. Recorded live answers: tests/fixtures/planner-later.json (no shop requests here).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const root = new URL("../../", import.meta.url);
const L = JSON.parse(readFileSync(new URL("tests/fixtures/planner-later.json", root), "utf8"));
const { answers } = JSON.parse(readFileSync(new URL("tests/fixtures/search-queries.json", root), "utf8"));
const aiPlan = (items) => ({ facts: {}, items: items.map((it) => ({ why: "x", avoid: [], required_attributes: [], nice_to_have: [], priority: 2, qty: 1, ...it })) });
const shop = (id) => W.cmpShopById(id);

describe("LATER-1: camping finds a sleeping bag and a camping pot", () => {
  const camp = L.camping.items, prod = L.campingProd.items;
  const bagLive = camp.find((x) => x.item === "sleeping bag"), potLive = camp.find((x) => x.item === "cooking pot"), bagProd = prod.find((x) => x.item === "Sleeping Bag");

  test("the recorded runs: the AI put a temperature or a size in the shop words, and no shop gave a product", () => {
    assert.equal(bagLive.search_query, "sleeping bag 10°C"); assert.equal(bagLive.result, "no match");
    assert.equal(bagProd.search_query, "sleeping bag 0°C"); assert.equal(bagProd.result, "no match");
    assert.equal(potLive.search_query, "camping pot 1L"); assert.deepEqual(potLive.shops, { takealot: "none", loot: "none" });
  });

  test("cause: a temperature was a core word, so our filter dropped every sleeping bag the shops sent", () => {
    // the recorded Takealot and Bash answers for sleeping bags (tests/fixtures/search-queries.json)
    for (const q of ["sleeping bag 10°C", "sleeping bag 0°C"]) {
      assert.deepEqual(W.srchSplit(q), { core: ["sleeping", "bag"], soft: [W.srchWords(q)[2]] }, q);
      assert.ok(W.srchFilter(q, shop("takealot"), answers["sleeping bag"].takealot, {}).length >= 3, q);
    }
    // a soft temperature: the nearest rating first (0°C: a 5°C bag before 15°C and 20°C)
    const bash = W.srchFilter("sleeping bag 0°C", shop("bash"), answers["grey sleeping bag"].bash, {});
    assert.deepEqual(bash.map((r) => r.title), ["Decathlon Trekking Sleeping Bag 5°C", "Decathlon Camping Sleeping Bag 15°C", "Decathlon Camping Sleeping Bag 20°C"]);
    assert.ok(bash[0].near < bash[1].near && bash[1].near < bash[2].near);
    // the degree sign only: "iPhone 5c" is still a model
    assert.deepEqual(W.srchSplit("iphone 5c").soft, []);
  });

  test("the planner takes sizes and temperatures the user did not write out of the shop words (kept as nice to have)", () => {
    const goal = L.camping.goal;
    const p = W.plValidate(aiPlan([bagLive, potLive, bagProd, ...prod.filter((x) => /Water Bottle|Backpack|Headlamp/.test(x.item))].map(({ item, search_query, match_any, price_min, price_max }) => ({ item, search_query, match_any, price_min, price_max }))), goal);
    const by = Object.fromEntries(p.items.map((x) => [x.item + "|" + x.search_query, x]));
    assert.deepEqual(p.items.map((x) => x.search_query), ["sleeping bag", "camping pot", "sleeping bag", "water bottle", "headlamp LED", "backpack"]);
    assert.ok(p.items[0].nice_to_have.includes("about 10°C"), JSON.stringify(p.items[0].nice_to_have));
    assert.ok(p.items[1].nice_to_have.includes("about 1L"));
    // match_any: only kinds of product ("0°C", "warm", "LED", "light", "camping", "1L" are out)
    assert.deepEqual(by["Sleeping Bag|sleeping bag"].match_any, ["sleeping bag"]);
    assert.deepEqual(by["Headlamp|headlamp LED"].match_any, ["headlamp"]);
    assert.deepEqual(by["Backpack|backpack"].match_any, ["backpack"]);
    assert.deepEqual(p.items[1].match_any, ["camping pot", "cooking pot", "1L pot"]);
    // a size the user wrote stays
    assert.equal(W.plShortQ("cooler box 30L", W.plNorm("braai for 10 with a 30L cooler box")), "cooler box 30L");
    assert.equal(W.plShortQ("2 person tent", W.plNorm(goal)), "2 person tent");
  });

  test("with the short words, the recorded Takealot sleeping bags give a pick in the band; Loot's are pet beds", () => {
    const [it] = W.plValidate(aiPlan([{ item: bagLive.item, search_query: bagLive.search_query, match_any: bagLive.match_any, avoid: bagLive.avoid, price_min: bagLive.price_min, price_max: bagLive.price_max }]), L.camping.goal).items;
    const rows = W.srchFilter(it.search_query, shop("takealot"), answers["sleeping bag"].takealot, {}).map((r) => ({ ...r, shop: "Takealot" }));
    const res = W.plPick(it, rows);
    assert.ok(res.pick, "a pick");
    assert.match(res.pick.title, /sleeping bag/i);
    assert.ok(res.pick.price >= it.price_min && res.pick.price <= it.price_max);
    // the recorded Loot answers for "sleeping bag" are pet beds: never the pick (the a94d2cf run: 2 candidates, no match)
    const loot = answers["sleeping bag"].loot.map((r, i) => ({ ...r, url: r.url || "https://www.loot.co.za/p/" + i }));
    assert.equal(W.plPick(it, loot).matched, 0);
  });

  test("the plan cache and the search cache have new versions (old answers are not used)", () => {
    assert.match(W.SRCH_VER, /^v8$/);
    assert.match(W.PL_SYSTEM, /no size, amount or temperature unless the user wrote it/);
  });
});

describe("LATER-2: quantities for a number of people (braai for 20)", () => {
  const br = L.braai;
  test("the recorded run: 20 people, 1 of each, a tabletop grill", () => {
    assert.equal(br.facts.people, 20);
    assert.ok(br.items.every((x) => x.qty === 1));
    assert.match(br.items[0].product.title, /Tabletop/);
  });
  const scaled = () => W.plScale(W.plValidate(aiPlan(br.items.map(({ item, search_query, match_any, avoid, price_min, price_max }) => ({ item, search_query, match_any, avoid, price_min, price_max }))), br.goal).items, br.facts.people);
  test("per-person items scale; fuel for 8 people a bag; the grill must be big", () => {
    const by = Object.fromEntries(scaled().map((x) => [x.item, x]));
    assert.deepEqual([by["disposable plates"].per, by["disposable plates"].people, by["plastic cups"].per], ["pack", 20, "pack"]);
    assert.equal(by["wood for braai"].qty, 3, "20 people / 8 = 3 bags");
    assert.equal(by["serving tongs"].qty, 1);
    assert.ok(by["charcoal grill"].avoid.includes("tabletop"));
    assert.ok(by["charcoal grill"].nice_to_have.includes("big enough for 20 people"));
    // the recorded tabletop grill is no longer the grill for 20 people
    assert.equal(W.plMatch(by["charcoal grill"], { title: br.items[0].product.title, price: br.items[0].product.price, url: br.items[0].product.url }).why, "avoid: tabletop");
    const chairs = W.plScale([{ item: "camping chair", qty: 1 }, { item: "sleeping bag", qty: 1 }, { item: "cooler box", qty: 1 }, { item: "firelighters", qty: 1 }], 20);
    assert.deepEqual(chairs.map((x) => x.qty), [20, 20, 2, 1]);
    assert.equal(W.plScale([{ item: "camping chair", qty: 1 }], 80)[0].qty, W.PL_QTY_MAX, "at most PL_QTY_MAX");
    assert.equal(W.plScale([{ item: "kettle braai", qty: 1 }], 40)[0].qty, 2, "more than 30 people: 2 grills");
    // the live plan of 2026-12-07 (this branch): the AI said avoid "charcoal" and "gas" for the grill, and the closest
    // product was "Bennett Read Grill Boss 2.0 Non-Stick Griller & Sandwich Press"
    const [g] = W.plScale([{ item: "grill", qty: 1, match_any: ["grill", "braai", "bbq"], avoid: ["charcoal", "gas"], price_min: 2000, price_max: 5000 }], 20);
    assert.deepEqual(g.avoid.filter((w) => /charcoal|gas/.test(w)), []);
    assert.equal(W.plMatch(g, { title: "Bennett Read Grill Boss 2.0 Non-Stick Griller & Sandwich Press", price: 1299, url: "https://www.takealot.com/x/PLID1" }).why, "avoid: sandwich");
    assert.equal(W.plMatch(g, { title: "Weber Original Kettle Charcoal Braai 57cm", price: 3999, url: "https://www.takealot.com/x/PLID2" }).ok, true);
  });
  test("no number: the plan's quantities are not changed; one person: one of each (GAPS-1)", () => {
    assert.deepEqual(W.plScale([{ item: "camping chair", qty: 1 }, { item: "paper plates", qty: 1 }], null), [{ item: "camping chair", qty: 1 }, { item: "paper plates", qty: 1 }]);
    assert.deepEqual(W.plScale([{ item: "camping chair", qty: 2 }, { item: "paper plates", qty: 4 }], 1), [{ item: "camping chair", qty: 1, per: "each", people: 1 }, { item: "paper plates", qty: 1, per: "pack", people: 1 }]);
  });
  test("the pack size in the recorded product names sets how many to buy, and the total is price times that number", () => {
    const by = Object.fromEntries(scaled().map((x) => [x.item, x]));
    const plates = br.items.find((x) => x.item === "disposable plates").product, cups = br.items.find((x) => x.item === "plastic cups").product;
    assert.equal(W.plPackN(plates.title), 50); assert.equal(W.plPackN(cups.title), 100);
    assert.equal(W.plPick(by["disposable plates"], [plates]).qty, 1, "a 50-pack is enough for 20");
    assert.equal(W.plPick(by["disposable plates"], [{ ...plates, title: "Disposable Plates 10-Pack" }]).qty, 2);
    assert.equal(W.plPick(by["disposable plates"], [{ ...plates, title: "Set of 6 Disposable Plates" }]).qty, 4);
    const unclear = W.plPick(by["plastic cups"], [{ ...cups, title: "Plastic Cups Party Disposable" }]);
    assert.deepEqual([unclear.qty, unclear.packUnclear], [1, true], "no pack size in the name: 1, and the page says to check it");
    const rows = [[by["disposable plates"], { ...plates, title: "Disposable Plates 10-Pack", price: 250 }], [W.plScale([{ item: "camping chair", qty: 1, match_any: ["camping chair"], price_min: 100, price_max: 400 }], 20)[0], { title: "Folding Camping Chair", price: 150, url: "https://www.takealot.com/x/PLID1" }]];
    const total = rows.reduce((n, [it, r]) => { const res = W.plPick(it, [r]); return n + res.pick.price * res.qty; }, 0);
    assert.equal(total, 250 * 2 + 150 * 20);
  });
  test("the rules plan (no AI) for 20 people", async () => {
    const plan = await W.plMake({ AI_ASSIST: "off" }, "braai for 20", "ZA");
    const by = Object.fromEntries(plan.items.map((x) => [x.item, x]));
    assert.equal(plan.source, "rules");
    assert.equal(by.charcoal.qty, 3); assert.equal(by["cooler box"].qty, 2); assert.equal(by.firelighters.qty, 1);
    assert.ok(by.braai.avoid.includes("tabletop"));
  });
});

// the page order (public/result.js) for recorded shop answers: kind (rank), close matches, then price
function pageOrder(q, recorded) {
  const rows = [], seen = new Set();
  for (const s of W.srchPlan(q, "ZA").shops) {
    for (const r of W.srchFilter(q, shop(s.id), recorded[s.id] || [], {})) if (!seen.has(r.url)) { seen.add(r.url); rows.push({ ...r, shop: s.id }); }
  }
  const main = rows.filter((x) => !x.rank && !x.near).map((x) => x.price).sort((a, b) => a - b);
  const mid = main.length >= 4 ? (main.length % 2 ? main[(main.length - 1) / 2] : (main[main.length / 2 - 1] + main[main.length / 2]) / 2) : 0;
  for (const it of rows) it.tier = (it.rank || 0) + (!it.rank && mid && it.price < 0.3 * mid ? 1 : 0);
  return rows.sort((a, b) => a.tier - b.tier || (a.near || 0) - (b.near || 0) || a.price - b.price);
}

describe("LATER-3: a stated number of people: exact matches first", () => {
  test("recorded 'waterproof 2 person tent 3000mm': no 2/4 person tent in the top 3", () => {
    const rows = pageOrder(L.tent.query, L.tent.answers);
    const top3 = rows.slice(0, 3).map((r) => r.title);
    assert.ok(!top3.some((t) => /\b2\s*[/-]\s*\d\s*person/i.test(t)), top3.join(" | "));
    assert.ok(top3.every((t) => /\b2[ -]?person\b/i.test(t)), top3.join(" | "));
    // the range tent is still shown, after the exact ones
    const range = rows.findIndex((r) => /2\/4 Person/.test(r.title));
    assert.ok(range >= 3, "shown, lower: " + range);
  });
  test("a range is after an exact tent with a missing feature word; a range is still shown when it is all there is", () => {
    const tk = shop("takealot"), mk = (t, p) => ({ title: t, price: p, url: "https://www.takealot.com/x/PLID" + p, in_stock: true });
    const got = W.srchFilter("waterproof 2 person tent", tk, [mk("Pop Up Tent for 2/4 Person Waterproof", 500), mk("Dome Tent 2 Person", 900), mk("Waterproof 2-Person Dome Tent", 1200), mk("Waterproof 4 Person Tent", 400)], {});
    assert.deepEqual(got.map((r) => r.title), ["Waterproof 2-Person Dome Tent", "Dome Tent 2 Person", "Pop Up Tent for 2/4 Person Waterproof", "Waterproof 4 Person Tent"]);
    assert.deepEqual(W.srchFilter("2 person tent", tk, [mk("2-4 Person Tent", 500)], {}).map((r) => r.title), ["2-4 Person Tent"]);
  });
});

describe("LATER-4: no books for a search that is not for a book", () => {
  test("recorded 'baby formula': the paperback is left out, the formula stays", () => {
    const rows = pageOrder(L.formula.query, L.formula.answers);
    assert.deepEqual(rows.map((r) => r.title), ["Alula Promil Gold 2 Baby 6-12 Follow-On Formula 1.8kg"]);
  });
  test("cause: the book had the book rank (3), but with few products a rank-3 row is still in the top 3; now it is left out", () => {
    const loot = shop("loot"), book = L.formula.answers.loot[0];
    assert.equal(W.srchMedia(book.title), true);
    assert.equal(W.srchFilter("baby formula", loot, [book, { ...book, title: "Formula Feeding Made Easy", isBook: true, url: book.url + "2" }], {}).length, 0, "Loot's own Book type too");
    // a search for a book, or one we can't place, keeps books (last)
    const hp = W.srchFilter("harry potter", loot, [{ title: "Harry Potter and the Philosopher's Stone (Paperback)", price: 200, url: "https://www.loot.co.za/product/hp" }], {});
    assert.equal(hp[0]?.rank, 3);
  });
});

describe("LATER-5: 'samsung galaxy s24' when the shop sells only the S24 FE", () => {
  const tk = () => shop("takealot"), mk = (t, p) => ({ title: t, price: p, url: "https://www.takealot.com/x/PLID" + p, in_stock: true });
  test("only S24 FE phones: the FE shows as a labelled close match (not an empty page)", () => {
    const got = W.srchFilter("samsung galaxy s24", tk(), [mk("Samsung Galaxy S24 FE 128GB Dual Sim - Mint", 9999), mk("Samsung Galaxy S24 FE 256GB Graphite", 11999)], {});
    assert.deepEqual(got.map((r) => [r.title, r.other, r.rank || 0]), [["Samsung Galaxy S24 FE 128GB Dual Sim - Mint", "Samsung Galaxy S24 FE: other model", 0], ["Samsung Galaxy S24 FE 256GB Graphite", "Samsung Galaxy S24 FE: other model", 0]]);
    assert.ok(got.every((r) => r.near >= 5), "after any exact or close match of the right model");
  });
  test("an S24 FE screen film, case or charger stays out, even as a close match", () => {
    const got = W.srchFilter("samsung galaxy s24", tk(), [mk("Samsung Galaxy S24 FE Screen Film", 99), mk("Samsung Galaxy S24 FE Tempered Glass Screen Protector", 129), mk("Samsung Galaxy S24 FE Clear Case", 199), mk("Samsung Galaxy S24 FE 128GB", 9999)], {});
    assert.deepEqual(got.map((r) => r.title), ["Samsung Galaxy S24 FE 128GB"]);
    assert.deepEqual(W.srchFilter("samsung galaxy s24", tk(), [mk("Samsung Galaxy S24 FE Screen Film", 99)], {}), []);
  });
  test("when an exact S24 exists, the FE stays hidden", () => {
    const got = W.srchFilter("samsung galaxy s24", tk(), [mk("Samsung Galaxy S24 FE 128GB", 9999), mk("Samsung Galaxy S24 256GB Onyx Black", 14999)], {});
    assert.deepEqual(got.map((r) => r.title), ["Samsung Galaxy S24 256GB Onyx Black"]);
    assert.equal(W.srchOtherModel(["galaxy", "s24"], W.cmpWords("Samsung Galaxy S24 Ultra")), true);
    assert.equal(W.srchOtherName(["samsung", "galaxy", "s24"], W.cmpWords("samsung galaxy s24 fe 128gb")), "Samsung Galaxy S24 FE");
  });
});
