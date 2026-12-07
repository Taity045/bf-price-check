// CUTLERY (CBO 10:40, after the live 045fa8e braai for 20): disposable cutlery picked "Regent Disposable Bamboo
// Cutlery Set 2 Pack" R119 x10 = R1190 (38% of the main total). A personal bamboo set is not party cutlery. The rules,
// for party throwaways (cups, plates, serviettes, cutlery) on a party goal (braai, party, picnic, birthday):
//   1. rank by the cost for each person (line total / people), not the price of one pack; a name with a piece count first;
//   2. caps for each person: cutlery R8, plates R5, cups R5, serviettes R2; none inside: the cheapest for each person,
//      marked "Pricey per person";
//   3. disposable cutlery: no reusable, bamboo set, travel or stainless products;
//   4. the cutlery band does not grow past the 1.5x cap to reach a set (rule 2 instead).
// Mocked shops only (no network).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: "https://x.test/" + shopId + "/" + encodeURIComponent(title) + price, shop: shopId, shopId, in_stock: true });
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
const I = (item, q, m, lo, hi, qty = 1, pri = 1) => ({ item, why: "x", search_query: q, match_any: m, avoid: [], required_attributes: [], nice_to_have: [], price_min: lo, price_max: hi, qty, priority: pri });
// each test asks a different goal: plans are kept in memory by goal (plMem)
async function plan(t, goal, items, people = 20) {
  quiet(t);
  const { env } = testDb(t);
  const yes = { limit: async () => ({ success: true }) };
  Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
  const body = { facts: { people, owned: [], budget_level: "mid" }, items };
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(body) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
  t.after(() => { globalThis.fetch = real; });
  W.asAiReset(); W.asOrReset(); W.asRlReset();
  const d = await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent(goal) + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113.81" } }), env, {})).json();
  assert.equal(d.source, "ai");
  return d;
}
const run = async (d, shop) => {
  const xs = d.items.map((it) => ({ it, shops: [], results: {}, rows: [], res: null }));
  await W.plRun(xs, { ask: async (x, s, q) => { const items = shop[s.id + "|" + q] || []; return { status: items.length ? "ok" : "none", items }; }, wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
  return Object.fromEntries(xs.map((x) => [x.it.item, x]));
};
// a party throwaway item as src/planner.js makes it for a braai for 20
const T = (kind, item, match, lo, hi) => ({ item, search_query: item, match_any: match, avoid: [], price_min: lo, price_max: hi, qty: 1, per: "pack", people: 20, throwaway: kind });
const BAMBOO = "Regent Disposable Bamboo Cutlery Set 2 Pack", FORKS = "Party Plastic Forks 50 Pieces";

describe("CUTLERY-1: a braai for 20 picks the 50 piece fork pack, not the 2 pack bamboo set", () => {
  test("end to end (mocked AI and shops): the fork pack, x1, about R1 for each person", async (t) => {
    const items = [I("kettle braai", "kettle braai", ["kettle braai"], 800, 2000), I("paper plates", "paper plates", ["paper plates"], 20, 60)];
    const SHOP = { "takealot|kettle braai": [row("Outdoor Buddy Deluxe Charcoal Kettle Braai - 44cm", 890)], "pnp|paper plates": [row("PnP Paper Plates 230mm 25 Pack", 39.99, "pnp")],
      "pnp|serviettes": [row("PnP Springbok White Serviettes 50 Pack", 19.99, "pnp")],
      "takealot|disposable cutlery": [row(BAMBOO, 119), row(FORKS, 29)] };
    const d = await plan(t, "a braai for 20 guests", items);
    const by = await run(d, SHOP);
    const c = by["disposable cutlery"];
    assert.equal(c.it.throwaway, "cutlery");
    assert.equal(c.res.pick.title, FORKS); assert.equal(c.res.qty, 1);
    assert.equal(c.res.perPerson, 1.45); assert.equal(c.res.priceyPerPerson, false);
    assert.equal(by["paper plates"].it.throwaway, "plates"); assert.equal(by.serviettes.it.throwaway, "napkins");
    assert.equal(!!by["kettle braai"].it.throwaway, false, "not a throwaway");
  });
  test("rank by the cost for each person, not the price of one pack", () => {
    const it = T("cutlery", "disposable cutlery", ["plastic cutlery", "plastic forks"], 20, 80);
    const r = W.plPick(it, [row("Plastic Cutlery Set 2 Pack", 25), row("Plastic Forks 50 Pack", 45)]);
    assert.equal(r.pick.title, "Plastic Forks 50 Pack", "R45 x1 / 20 = R2.25, not R25 x10 / 20 = R12.50");
    assert.equal(r.qty, 1); assert.equal(r.alternatives[0].title, "Plastic Cutlery Set 2 Pack");
  });
  test("inside the cap, a name with a piece count first", () => {
    const it = T("napkins", "serviettes", ["serviettes"], 15, 60);
    const r = W.plPick(it, [row("White Serviettes", 25), row("Serviettes 50 Pack", 35)]);
    assert.equal(r.pick.title, "Serviettes 50 Pack"); assert.equal(r.packUnclear, false);
  });
});

describe("CUTLERY-2: caps for each person", () => {
  test("the caps: cutlery R8, plates R5, cups R5, serviettes R2", () => {
    assert.deepEqual({ ...W.PL_PP_CAP }, { cutlery: 8, plates: 5, cups: 5, napkins: 2 });
  });
  test("over the cap: the next product inside the cap", () => {
    // serviettes: a 2 pack R16 is the cheapest pack, but x10 = R160 / 20 = R8 each (over R2); a 50 pack R30 = R1.50 each
    const s = W.plPick(T("napkins", "serviettes", ["serviettes"], 15, 60), [row("Serviettes 2 Pack", 16), row("Serviettes 50 Pack", 30)]);
    assert.equal(s.pick.title, "Serviettes 50 Pack"); assert.equal(s.perPerson, 1.5); assert.equal(s.priceyPerPerson, false);
  });
  test("cups at exactly R5 each are inside the cap", () => {
    const r = W.plPick(T("cups", "plastic cups", ["plastic cups"], 40, 120), [row("Clear Plastic Cups 10 Pack", 50)]);
    assert.equal(r.qty, 2); assert.equal(r.perPerson, 5); assert.equal(r.priceyPerPerson, false);
  });
  test("cutlery over R8 each with no product inside: the cheapest each, 'Pricey per person'", () => {
    const r = W.plPick(T("cutlery", "disposable cutlery", ["plastic cutlery"], 20, 80), [row("Plastic Cutlery 6 Pack", 30), row("Plastic Cutlery 10 Pack", 45)]);
    // 6 pack: R30 x4 = R120 / 20 = R6; 10 pack: R45 x2 = R90 / 20 = R4.50: both inside, the cheaper each
    assert.equal(r.pick.title, "Plastic Cutlery 10 Pack"); assert.equal(r.perPerson, 4.5); assert.equal(r.priceyPerPerson, false);
    const p = W.plPick(T("cutlery", "disposable cutlery", ["plastic cutlery"], 20, 80), [row("Plastic Cutlery 4 Pack", 40), row("Plastic Cutlery 5 Pack", 45)]);
    // 4 pack: R40 x5 = R200 / 20 = R10; 5 pack: R45 x4 = R180 / 20 = R9: both over R8
    assert.equal(p.pick.title, "Plastic Cutlery 5 Pack"); assert.equal(p.priceyPerPerson, true); assert.equal(p.perPerson, 9); assert.equal(p.perPersonCap, 8);
    assert.deepEqual(W.plCheck(T("cutlery", "disposable cutlery", ["plastic cutlery"], 20, 80), p), { ok: true, why: "" }, "still a pick, in the total");
  });
  test("plates over R5 each: the cheapest each is kept and marked", () => {
    const r = W.plPick(T("plates", "paper plates", ["paper plates"], 40, 120), [row("Paper Plates 10 Pack", 60), row("Paper Plates 50 Pack", 110)]);
    assert.equal(r.pick.title, "Paper Plates 50 Pack"); assert.equal(r.perPerson, 5.5); assert.equal(r.priceyPerPerson, true);
  });
});

describe("CUTLERY-3: disposable cutlery is not a personal set", () => {
  const it = T("cutlery", "disposable cutlery", ["disposable cutlery", "plastic cutlery", "plastic forks", "cutlery set"], 20, 80);
  it.search_query = "disposable cutlery";
  test("reusable, bamboo set, travel and stainless are dropped", () => {
    for (const t of [BAMBOO, "Reusable Plastic Cutlery Set", "Travel Cutlery Set with Case", "Stainless Plastic Cutlery Set", "Bamboo Cutlery Set"])
      assert.match(W.plMatch(it, row(t, 40)).why, /^not party cutlery|^avoid/, t);
    assert.equal(W.plMatch(it, row(FORKS, 29)).ok, true);
    assert.equal(W.plMatch(it, row("Disposable Cutlery Set 24 Piece", 35)).ok, true);
  });
  test("a cutlery item that is not disposable (no throwaway): no change", () => {
    const own = { item: "cutlery set", search_query: "cutlery set", match_any: ["cutlery set"], avoid: [], price_min: 20, price_max: 200, qty: 1 };
    assert.equal(W.plMatch(own, row("Bamboo Cutlery Set", 60)).ok, true);
  });
});

describe("CUTLERY-4: the cutlery band does not grow past the 1.5x cap", () => {
  test("only a R150 set (band R20-80, cap R120): no pick in budget", () => {
    const r = W.plPick(T("cutlery", "disposable cutlery", ["plastic cutlery"], 20, 80), [row("Plastic Cutlery Set 24 Piece", 150)]);
    assert.equal(r.pick, null); assert.equal(r.noPickInBudget, true); assert.equal(r.budgetTop, 120); assert.equal(r.priceyPerPerson, false);
  });
});

describe("CUTLERY: the page and goals that are not parties", () => {
  test("the page says 'Pricey per person' (simple words)", () => {
    const js = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
    assert.ok(js.includes("Pricey per person."));
    assert.ok(js.includes("for each person. We found no cheaper pack."));
  });
  test("no throwaway item: the cheapest pack in the band, as before (no cost for each person)", () => {
    const it = { item: "plates", search_query: "plates", match_any: ["plates"], avoid: [], price_min: 20, price_max: 80, qty: 1, per: "pack", people: 4 };
    const r = W.plPick(it, [row("Plates 2 Pack", 25), row("Plates 50 Pack", 45)]);
    assert.equal(r.pick.title, "Plates 2 Pack"); assert.equal(r.perPerson, null); assert.equal(r.priceyPerPerson, false);
  });
  test("a camping plan's plates and cups are not throwaways", async (t) => {
    const d = await plan(t, "camping for 4 at hogsback", [I("tent", "4 person tent", ["tent"], 700, 2000), I("plates", "camping plate", ["camping plate", "plates"], 50, 200), I("cups", "camping mug", ["camping mug", "cups"], 50, 200)], 4);
    for (const it of d.items) assert.equal(it.throwaway, undefined, it.item);
    assert.equal(d.items.some((it) => /cutlery|serviettes/.test(it.item) && it.why === "Forks and knives for the food"), false);
  });
});
