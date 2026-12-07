// GAPS: the 3 planner gaps of the live 2404c44 check (07 Dec 2026): a solo camping plan had plates x4 and cups x4,
// "10 Paper Plates" for 20 people was x1 with a "check the pack" note, and camping "cups" and "plates" found 100 ml
// tea cups and ceramic side plates. No network: OpenRouter is mocked.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: "https://x.test/" + encodeURIComponent(title) + price, shop: shopId, shopId });
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
const answer = (content) => new Response(JSON.stringify({ id: "g", model: "m:free", choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });
const aiPlan = (items, facts) => JSON.stringify({ facts: { owned: [], budget_level: "mid", ...facts }, items: items.map((it) => ({ why: "x", avoid: [], required_attributes: [], nice_to_have: [], priority: 2, price_min: 20, price_max: 50, ...it })) });
function setup(t, replies) {
  const { env } = testDb(t);
  const yes = { limit: async () => ({ success: true }) };
  Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
  const real = globalThis.fetch; let n = 0;
  globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return replies[n++] || answer("not json"); return new Response("not mocked", { status: 599 }); };
  t.after(() => { globalThis.fetch = real; });
  W.asAiReset(); W.asOrReset(); W.asRlReset();
  return { env };
}
let ip = 0;
const plan = (env, q) => worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent(q) + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113." + (++ip % 250) } }), env, {});
// the AI answer of the live 2404c44 solo camping plan (Workers AI): plates, cups and utensils x4 for one person
const SOLO = [{ item: "plates", search_query: "plates", match_any: ["plates"], qty: 4 }, { item: "cups", search_query: "cups", match_any: ["cups"], qty: 4 }, { item: "utensils", search_query: "utensils", match_any: ["utensils"], qty: 4 }];

describe("GAPS-1: one person: one of each thing for each person", () => {
  test("plScale: plates, cups, utensils and a chair are x1 for 1 person (the AI said x4)", () => {
    const items = [...SOLO, { item: "camping chair", qty: 3 }, { item: "tent", qty: 1 }].map((x) => ({ ...x }));
    W.plScale(items, 1);
    assert.deepEqual(items.map((x) => x.qty), [1, 1, 1, 1, 1]);
    assert.equal(items[0].per, "pack"); assert.equal(items[3].per, "each");
  });
  test("the live solo plan through /api/plan: x1 each, and the pick is x1", async (t) => {
    quiet(t);
    const { env } = setup(t, [answer(aiPlan(SOLO, { people: 1 }))]);
    const d = await (await plan(env, "solo camping near Hermanus")).json();
    const by = Object.fromEntries(d.items.map((x) => [x.item, x]));
    for (const n of ["plates", "cups", "utensils"]) assert.equal(by[n].qty, 1, n);
    assert.equal(W.plPick(by.cups, [row("Enamel Camping Mug 350ml", 99)]).qty, 1);
  });
  test("a group still scales: 20 people", () => {
    const items = [{ item: "camping chair", qty: 1 }, { item: "plates", qty: 1 }];
    W.plScale(items, 20);
    assert.equal(items[0].qty, 20); assert.equal(items[1].per, "pack"); assert.equal(items[1].people, 20);
  });
});

describe("GAPS-2: the pack count in the name sets how many to buy", () => {
  const plates = { item: "paper plates", match_any: ["plates"], per: "pack", people: 20, qty: 1, price_min: 0, price_max: 999 };
  test("'10 Paper Plates' for 20 people is x2 (it was x1 with a note); 6-pack x4; 12 pcs x2", () => {
    assert.equal(W.plPackN("10 Paper Paper Plates"), 10);
    assert.equal(W.plQty(plates, row("10 Paper Paper Plates", 40)), 2);
    assert.equal(W.plQty(plates, row("Plastic Plates 6-pack", 40)), 4);
    assert.equal(W.plQty(plates, row("Party Plates 12 pcs", 40)), 2);
    assert.equal(W.plQty(plates, row("Pack of 25 Paper Plates", 40)), 1);
    assert.equal(W.plPick(plates, [row("10 Paper Paper Plates", 40)]).packUnclear, false);
  });
  for (const t of ["4 Plate Burner Stove", "Cup Holder for 2 Cups", "6 Piece Cutlery Organiser"]) {
    test(`'${t}' is not a pack: no pack division, the quantity stays from the people count`, () => {
      assert.equal(W.plPackN(t), 0);
      const it = { ...plates, qty: 3 };
      assert.equal(W.plQty(it, row(t, 100)), 3, "the plan's own number, not 20 / " + t.match(/\d+/)[0]);
    });
  }
  test("no pack count in the name: the note stays; a size or a person count is not a pack", () => {
    assert.equal(W.plPick(plates, [row("Blue and White Paper Plate", 39)]).packUnclear, true);
    assert.equal(W.plPackN("23cm Dinner Plates White"), 0);
    assert.equal(W.plPackN("2 Person Camping Plate Set"), 0);
  });
});

describe("GAPS-3: camping cups, plates and cutlery", () => {
  test("one-word items become camping words, with the china, ceramic and tea-cup guard", async (t) => {
    quiet(t);
    const { env } = setup(t, [answer(aiPlan([...SOLO, { item: "mug", search_query: "mug", match_any: ["mug"] }, { item: "cutlery", search_query: "cutlery", match_any: ["cutlery"] }].map((x) => ({ ...x, priority: 1 })), { people: 1 }))]);
    const d = await (await plan(env, "solo camping 2 nights")).json();
    const by = Object.fromEntries(d.items.map((x) => [x.item, x]));
    assert.equal(by.cups.search_query, "camping mug"); assert.equal(by.mug.search_query, "camping mug");
    assert.equal(by.plates.search_query, "camping plate");
    assert.equal(by.utensils.search_query, "camping cutlery set"); assert.equal(by.cutlery.search_query, "camping cutlery set");
    assert.ok(by.cups.match_any.includes("mug") && by.utensils.match_any.includes("cutlery") && !by.utensils.match_any.includes("set"));
    // the live 2404c44 picks are not camping cups and plates
    assert.ok(!W.plMatch(by.cups, row("Maxwell & Williams White Basics Chinese Tea Cup (100ml) (Set of 12)", 239, "loot")).ok);
    assert.ok(!W.plMatch(by.plates, row("George & Mason - Misty Side Plate 4pk - White", 199)).ok);
    assert.ok(!W.plMatch(by.plates, row("Ceramic Dinner Plate Set", 299)).ok);
    assert.ok(W.plMatch(by.cups, row("Enamel Camping Mug 350ml", 99)).ok);
    assert.ok(W.plMatch(by.plates, row("Campmaster Enamel Camping Plate", 79)).ok);
    assert.ok(W.plMatch(by.utensils, row("Stainless Steel Camping Cutlery Set with Case", 149)).ok);
  });
  test("a braai keeps plastic cups and paper plates (not camping words)", () => {
    const items = [{ item: "cups", search_query: "cups", match_any: ["cups"] }, { item: "plates", search_query: "plates", match_any: ["plates"] }];
    W.plContext(items, { people: 20 }, "braai", "ZA", "braai for 20");
    assert.deepEqual(items.map((x) => x.search_query), ["plastic cups", "paper plates"]);
    assert.ok(!items[0].avoid || !items[0].avoid.includes("ceramic"));
  });
});
