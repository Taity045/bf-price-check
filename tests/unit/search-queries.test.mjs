// Search review: a regression set of real searches (camping, home office, baby, braai, groceries, electronics,
// cycling). The shops' answers were recorded from the live shops (scripts/search/record.mjs ->
// tests/fixtures/search-queries.json), so this runs offline on real product names.
// For each search: the shops we would ask (srchPlan), each shop's answer through our filter (srchFilter), all shops
// together in the order the page shows them (src/search.js rank, then price), and then:
//   1. right kind first: the first k products are of the right kind (k = 3, or fewer when fewer of the right kind
//      are shown at all);
//   2. nothing lost: when a shop sent a product of the right kind, we show at least one;
//   3. routing: a search that is not for a computer or a gadget never goes to a computer shop.
// Searches we don't pass yet are marked todo with the reason (see REVIEW.md); they run, but don't fail the suite.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const root = new URL("../../", import.meta.url);
const { queries } = JSON.parse(readFileSync(new URL("scripts/search/queries.json", root), "utf8"));
const { answers } = JSON.parse(readFileSync(new URL("tests/fixtures/search-queries.json", root), "utf8"));
const COMPUTER_SHOPS = ["evetech", "computermania", "matrix", "firstshop"];
const NOT_GADGETS = ["camping", "baby", "braai", "groceries", "cycling"];

// Known gaps after this review (REVIEW.md): the reason is shown as the todo text.
// (AB-49 fixed the two known gaps, "cooler box 30l" and "camping gas stove": they are normal tests now.)
const TODO = {};

function run(q) {
  const plan = W.srchPlan(q, "ZA");
  const rows = [], seen = new Set();
  let rightSent = 0;
  const { want, not } = queries.find((x) => x.q === q);
  const right = (t) => new RegExp(want).test(t.toLowerCase()) && !(not && new RegExp(not).test(t.toLowerCase()));
  for (const s of plan.shops) {
    const list = (answers[q] || {})[s.id];
    if (!Array.isArray(list)) continue;
    const shop = W.cmpShopById(s.id);
    rightSent += list.filter((c) => c.price > 0 && c.in_stock !== false && right(c.title)).length;
    // as the worker does (AB-49): few full matches -> a second, looser search; the recording has the first answer
    // only, so the first answer is read again with the main word alone (the live runs test the real second search)
    const info = {};
    let kept = W.srchFilter(q, shop, list, info);
    const more = W.srchMoreQ(q, kept);
    if (more) kept = W.srchFilter(q, shop, list, Object.assign(info, { loose: more.loose }));
    for (const r of kept) if (!seen.has(r.url)) { seen.add(r.url); rows.push({ ...r, shop: s.id }); }
  }
  // the page's order (public/result.js): kind (rank), close matches after full matches, a price far under the middle
  // price one step down (AB-49), then price
  const main = rows.filter((x) => !x.rank && !x.near).map((x) => x.price).sort((a, b) => a - b);
  const mid = main.length >= 4 ? (main.length % 2 ? main[(main.length - 1) / 2] : (main[main.length / 2 - 1] + main[main.length / 2]) / 2) : 0;
  for (const it of rows) it.tier = (it.rank || 0) + (!it.rank && mid && it.price < 0.3 * mid ? 1 : 0);
  rows.sort((a, b) => a.tier - b.tier || (a.near || 0) - (b.near || 0) || a.price - b.price);
  return { plan, rows, right, rightSent };
}

describe("search review: real searches put the right kind of product first", () => {
  for (const { q, group } of queries) {
    test(`${group}: "${q}"`, { todo: TODO[q] || false }, () => {
      const { plan, rows, right, rightSent } = run(q);
      const show = (xs) => xs.map((r) => `[${r.rank || 0}] ${r.title.slice(0, 70)} R${r.price} (${r.shop})`).join("\n  ");
      if (NOT_GADGETS.includes(group)) assert.ok(!plan.shops.some((s) => COMPUTER_SHOPS.includes(s.id)), `computer shops asked: ${plan.shops.map((s) => s.id)}`);
      if (rightSent) assert.ok(rows.length > 0, `the shops sent ${rightSent} products of the right kind, we show none`);
      const k = Math.min(3, rows.filter((r) => right(r.title)).length);
      const top = rows.slice(0, k);
      assert.ok(top.every((r) => right(r.title)), `top ${k}:\n  ${show(rows.slice(0, 5))}`);
    });
  }
});

describe("search review: words written another way match", () => {
  const has = (q, title) => W.srchHas(W.srchWords(q), title);
  test("people: 2P, 2-Person, 2 People, 2-Man, 2 man tent, a 2-3 person range; not 3-4 person", () => {
    for (const t of ["OZtrail Tasman 2P Dome Tent", "2-Person Dome Tent", "Tent for 2 People", "Campmaster 2-Man Tent", "2 man tent", "2-3 Person Easy Setup Dome Tent"]) assert.ok(has("2 person tent", t), t);
    for (const t of ["3-4 Person Tent", "Portable 3-Person Camping Dome Tent"]) assert.ok(!has("2 person tent", t), t);
  });
  test("men's shoes stay men's shoes (not a number of people)", () => {
    assert.ok(has("air max 90 men", "Nike Air Max 90 Men Shoe"));
    assert.ok(!has("air max 90 women", "Nike Air Max 90 Men Shoe"));
  });
  test("litres: 30L = 30 Litre = 30lt = 30-Ltr; 30L is not 300L", () => {
    for (const t of ["Cooler Box 30L", "Cooler Box - 30 Litre", "Cooler Box 30lt", "Cooler Box 30-Ltr", "Cooler Box (30 Liters)"]) assert.ok(has("cooler box 30l", t), t);
    assert.ok(!has("cooler box 30l", "Cooler Box 300L"));
  });
  test("one word or two (both ways), plurals of short words, grey = gray, 4-slice = 4 slice", () => {
    assert.ok(has("cooler box", "Campmaster Coolerbox 25L"));
    assert.ok(has("coolerbox", "Campmaster Cooler Box 25L"));
    assert.ok(has("sleeping bag", "Sleeping Bags Mummy 2 Pack"));
    assert.ok(has("batteries", "Energizer AA Battery"));
    assert.ok(has("grey hoodie", "Gray Fleece Hoodie"));
    assert.ok(has("4 slice toaster", "Defy 4-Slice Toaster"));
    assert.ok(!has("cable", "Coffee Table"), "known words still need to match");
  });
});

describe("search review: everyday words are not spelling mistakes", () => {
  test("'start cycling' stays 'start cycling' (was 'smart cycling'); 'samsng' is still fixed", () => {
    assert.equal(W.srchFix("start cycling to work"), "start cycling to work");
    assert.equal(W.srchFix("samsng"), "samsung");
  });
});

// Shopping by a goal (REVIEW.md 0): the request names what the shopper wants to do, not one product. Today the
// assistant reads one product type (max 2 searches) and the rules (no AI) keep the first words. These are todo:
// they show the gap and pass when goal requests are split into the products they need.
describe("search review: a goal is split into the products it needs (todo)", () => {
  const GOALS = [
    ["everything I need for a weekend camping trip for two", [/tent/, /sleeping bag/, /cool(er|box)|cooler box/]],
    ["setting up a home office under R10000", [/desk/, /chair/, /monitor|webcam|keyboard/]],
    ["we have a baby on the way, what do we need", [/pram|stroller/, /car seat/, /napp|cot|monitor/]],
    ["braai for 20 people this saturday", [/charcoal|briquettes|wood/, /braai|grill|tongs/, /meat|boerewors|chops|rolls|cool/]],
  ];
  for (const [q, want] of GOALS) test(q, { todo: "goal requests are read as one product (REVIEW.md 0)" }, () => {
    assert.ok(W.asIsAssist(q), "the assistant takes it");
    const sq = W.asRules(q, "ZA").searchQueries.join(" | ").toLowerCase();
    for (const re of want) assert.match(sq, re);
  });
});

describe("search review: routing for a kind we can't tell", () => {
  test("a kind we can't tell goes to the general shops, never to computer shops; Makro and Game are named", () => {
    for (const q of ["2 person tent", "acoustic guitar", "yoga mat", "zorbix 3000"]) {
      const p = W.srchPlan(q, "ZA");
      assert.ok(p.shops.some((s) => s.id === "takealot"), q);
      assert.ok(!p.shops.some((s) => COMPUTER_SHOPS.includes(s.id)), `${q}: ${p.shops.map((s) => s.id)}`);
      assert.ok(["Makro", "Game"].every((n) => p.notSearched.some((x) => x.name === n)), q);
    }
  });
  test("a maker of devices with no kind ('samsung', 'russell hobbs') still goes to the electronics shops", () => {
    for (const q of ["samsung", "russell hobbs"]) assert.ok(W.srchPlan(q, "ZA").shops.some((s) => COMPUTER_SHOPS.includes(s.id) || s.id === "hirschs"), q);
  });
});

describe("search review: things for pets and things made for the product come after it", () => {
  const shop = W.cmpShopById("loot");
  const item = (title, price) => ({ title, price, url: "https://www.loot.co.za/product/" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), in_stock: true });
  test("sleeping bag: the pet sleeping bag comes after the sleeping bags", () => {
    const out = W.srchFilter("sleeping bag", shop, [item("Pet Sleeping Bag Dog Bed", 300), item("First Ascent Mummy Sleeping Bag", 900)], {});
    assert.equal(out[0].title, "First Ascent Mummy Sleeping Bag");
  });
  test("a search for a pet item keeps it first", () => {
    const out = W.srchFilter("dog bed", shop, [item("Dog Bed Large", 300), item("Orthopaedic Dog Bed", 900)], {});
    assert.ok(out.every((r) => !r.rank));
  });
  test("a search for a bag, holder, lens, filter or remote keeps '… for …' names (they were dropped as accessories)", () => {
    for (const [q, t] of [["laptop bag", "Targus Laptop Bag for 15.6 inch"], ["sleeping bag", "Sleeping Bag for Kids"], ["phone holder", "Phone Holder for Car Dashboard"],
      ["camera lens", "Camera Lens for Canon EOS 50mm"], ["water filter", "Filter for Water Jug 3 Pack"], ["tv remote", "Remote for Samsung TV"]]) assert.equal(W.srchFilter(q, shop, [item(t, 100)], {}).length, 1, q);
    assert.equal(W.srchFilter("canon camera", shop, [item("Bag for Canon Camera", 100)], {}).length, 0, "a camera search still leaves out a bag for it");
  });
  test("pram: a rain cover for a pram comes after the prams; 'tent for 2 people' is a tent", () => {
    const out = W.srchFilter("pram", shop, [item("Rain Cover for Pram", 199), item("Chelino Pram Travel System", 3999)], {});
    assert.equal(out[0].title, "Chelino Pram Travel System");
    assert.equal(W.srchFilter("tent", shop, [item("Tent for 2 People", 699)], {})[0].rank || 0, 0);
  });
});
