// OPTIONAL (CBO 09:39, after the live d20ad59 braai for 20): chairs x20 at R329 were R6580 of a R7975 total, after the
// band grew from R100-300 to R1457; no serviettes and no disposable cutlery. The fixes:
//   1. the band grows to 1.5 times its top at most; past that: "No pick in budget" (the closest is shown, not counted);
//   2. seating for a party is optional: shown, not in the total; "Total with optional items" has it; unless asked for;
//   3. serviettes and disposable cutlery are added to a party plan that has none (Takealot, Loot, Pick n Pay).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: "https://x.test/" + shopId + "/" + encodeURIComponent(title) + price, shop: shopId, shopId, in_stock: true });
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
const I = (item, q, m, lo, hi, qty = 1, pri = 1) => ({ item, why: "x", search_query: q, match_any: m, avoid: [], required_attributes: [], nice_to_have: [], price_min: lo, price_max: hi, qty, priority: pri });
// each test asks a different goal: plans are kept in memory by goal (plMem)
async function plan(t, goal, items) {
  quiet(t);
  const { env } = testDb(t);
  const yes = { limit: async () => ({ success: true }) };
  Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
  const body = { facts: { people: 20, owned: [], budget_level: "mid" }, items };
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(body) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
  t.after(() => { globalThis.fetch = real; });
  W.asAiReset(); W.asOrReset(); W.asRlReset();
  const d = await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent(goal) + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113.80" } }), env, {})).json();
  assert.equal(d.source, "ai");
  return d;
}
const run = async (d, shop) => {
  const xs = d.items.map((it) => ({ it, shops: [], results: {}, rows: [], res: null }));
  await W.plRun(xs, { ask: async (x, s, q) => { const items = shop[s.id + "|" + q] || []; return { status: items.length ? "ok" : "none", items }; }, wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
  return Object.fromEntries(xs.map((x) => [x.it.item, x]));
};

describe("OPTIONAL-1: the band grows to 1.5 times its top at most", () => {
  const chairs = { item: "chairs", match_any: ["chair"], price_min: 100, price_max: 300 };
  test("R100-300: a chair at R420 is a pick (band up to R450); the live R1457 band is not", () => {
    const r = W.plPick(chairs, [row("Folding Chair", 420), row("Stacking Chair", 600), row("Garden Chair", 900), row("Lounge Chair", 1457)]);
    assert.equal(r.pick.title, "Folding Chair"); assert.deepEqual(r.bandFixed, [100, 450]);
  });
  test("nothing up to R450: no pick in budget; the closest is shown and not counted", () => {
    const r = W.plPick(chairs, [row("Stacking Chair", 600), row("Garden Chair", 900), row("Lounge Chair", 1457)]);
    assert.equal(r.pick, null); assert.equal(r.noPickInBudget, true); assert.equal(r.budgetTop, 450);
    assert.equal(r.closest.title, "Stacking Chair");
    assert.deepEqual(W.plCheck(chairs, r), { ok: false, why: "outside the price band" });
    assert.equal(W.plTotal([{ it: chairs, res: r }], 0).total, 0);
    const one = W.plPick(chairs, [row("Garden Chair", 500)]);
    assert.equal(one.pick, null, "1 or 2 products: also at most 1.5 times (not 2 times)"); assert.equal(one.noPickInBudget, true);
  });
  test("the page says 'No pick in budget' (simple words) for an item with only a closest product", () => {
    const js = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
    assert.ok(js.includes("No pick in budget"));
    assert.ok(js.includes("It is not in the total."));
  });
});

describe("OPTIONAL-2: seating for a party is optional", () => {
  const items = [I("kettle braai", "kettle braai", ["kettle braai"], 800, 2000), I("chairs", "outdoor chairs", ["chairs", "chair"], 100, 300), I("paper plates", "paper plates", ["paper plates"], 20, 60)];
  const SHOP = { "takealot|kettle braai": [row("Outdoor Buddy Deluxe Charcoal Kettle Braai - 44cm", 890)], "takealot|outdoor chairs": [row("Addis - Stella Chair", 329)], "pnp|paper plates": [row("PnP Paper Plates 230mm 25 Pack", 39.99, "pnp")],
    "takealot|disposable cutlery": [row("Mock Disposable Cutlery Set 50 Pieces", 45)], "pnp|serviettes": [row("PnP Springbok White Serviettes 50 Pack", 19.99, "pnp")] };
  test("braai for 20: chairs are shown, out of the total, in the total with optional items", async (t) => {
    const d = await plan(t, "braai for 20 people", items.map((x) => ({ ...x })));
    const by = await run(d, SHOP);
    assert.equal(by.chairs.it.optional, true);
    assert.equal(by.chairs.res.pick.title, "Addis - Stella Chair"); assert.equal(by.chairs.res.qty, 20);
    const tt = W.plTotal(Object.values(by), 0);
    const main = 890 + 39.99 * 1 + 45 * 1 + 19.99 * 1;
    assert.equal(Math.round(tt.total * 100), Math.round(main * 100), "no chairs in the total");
    assert.equal(Math.round(tt.optional * 100), 329 * 20 * 100);
    assert.equal(Math.round(tt.withOptional * 100), Math.round((main + 329 * 20) * 100));
  });
  test("'braai for 20 with chairs' and 'seating': chairs are in the total", async (t) => {
    for (const goal of ["braai for 20 with chairs", "braai for 20 with seating"]) {
      const d = await plan(t, goal, items.map((x) => ({ ...x })));
      const by = await run(d, SHOP);
      assert.equal(!!by.chairs.it.optional, false, goal);
      const tt = W.plTotal(Object.values(by), 0);
      assert.equal(tt.optional, 0, goal); assert.ok(tt.total > 329 * 20, goal);
    }
  });
  test("tables and gazebos at a party are optional too; a camping chair on a camping trip is not", () => {
    const xs = [I("folding table", "folding table", ["table"], 300, 900), I("gazebo", "gazebo", ["gazebo"], 800, 2500)];
    W.plContext(xs, { people: 20 }, null, "ZA", "birthday party for 20");
    assert.ok(xs.every((x) => x.optional === true));
    const c = [I("camping chair", "camping chair", ["camping chair"], 200, 700)];
    W.plContext(c, { people: 2 }, "camping", "camping for 2");
    assert.equal(!!c[0].optional, false);
  });
});

describe("OPTIONAL-3: party essentials: serviettes and disposable cutlery", () => {
  test("a braai plan with neither: both are added, with the #87 shops and a R20-80 cutlery band", async (t) => {
    const d = await plan(t, "a braai for 20", [I("kettle braai", "kettle braai", ["kettle braai"], 800, 2000), I("charcoal", "charcoal 4kg", ["charcoal"], 80, 150)]);
    assert.deepEqual(d.goal_fit.added.filter((x) => /serviettes|cutlery/.test(x)), ["serviettes", "disposable cutlery"]);
    const s = d.items.find((x) => x.item === "serviettes"), c = d.items.find((x) => x.item === "disposable cutlery");
    assert.equal(s.search_query, "serviettes"); assert.equal(s.fix_query, "paper napkins"); assert.equal(s.per, "pack"); assert.equal(s.people, 20);
    assert.equal(c.search_query, "disposable cutlery"); assert.equal(c.fix_query, "plastic forks"); assert.deepEqual([c.price_min, c.price_max], [20, 80]); assert.equal(c.per, "pack");
    for (const x of [s, c]) assert.deepEqual(x.shops.general.map((g) => g.id), ["takealot", "loot", "pnp"], x.item);
    const by = await run(d, { "takealot|disposable cutlery": [row("Mock Disposable Cutlery Set 50 Pieces", 45)], "pnp|serviettes": [row("PnP Springbok White Serviettes 50 Pack", 19.99, "pnp")] });
    assert.equal(by.serviettes.res.pick.title, "PnP Springbok White Serviettes 50 Pack");
    assert.equal(by["disposable cutlery"].res.pick.title, "Mock Disposable Cutlery Set 50 Pieces"); assert.equal(by["disposable cutlery"].res.qty, 1);
  });
  test("not added twice: the AI's napkins and utensils count; the AI's 'utensils' get the cutlery words", async (t) => {
    const d = await plan(t, "braai for 20 friends", [I("paper napkins", "paper napkins", ["paper napkins"], 15, 40), I("utensils", "forks knives spoons", ["forks", "knives", "spoons"], 20, 50, 10)]);
    assert.equal(d.items.filter((x) => /serviettes|napkins/.test(x.item)).length, 1);
    assert.ok(!d.items.some((x) => x.item === "disposable cutlery"), JSON.stringify(d.items.map((x) => [x.item, x.search_query])));
    const u = d.items.find((x) => x.item === "utensils");
    assert.equal(u.search_query, "disposable cutlery"); assert.deepEqual([u.price_min, u.price_max], [20, 80]); assert.equal(u.per, "pack"); assert.equal(u.qty, 1);
  });
  test("party goals: braai, party, picnic, birthday; not camping or a home office", () => {
    for (const q of ["braai for 20", "a party for 10", "picnic for 6", "birthday for my son"]) {
      const xs = []; assert.deepEqual(W.plEssentials(xs, null, q), ["serviettes", "disposable cutlery"], q);
    }
    for (const q of ["camping for 2", "home office setup"]) assert.deepEqual(W.plEssentials([], null, q), [], q);
  });
  test("cutlery words: the right products, not steel cutlery or an organiser", () => {
    const [c] = [I("disposable cutlery", "disposable cutlery", ["disposable cutlery"], 20, 80)];
    W.plContext([c], { people: 20 }, "braai", "ZA", "braai for 20");
    const ok = (t) => W.plMatch(c, row(t, 40)).ok;
    for (const t of ["Disposable Cutlery Set with Forks, Knives and Spoons for Serving", "Plastic Forks 50 Pack", "Party Cutlery Set 48 Pieces"]) assert.ok(ok(t), t);
    for (const t of ["Stainless Steel Cutlery Set 24 Piece", "Cutlery Organiser Tray", "Camping Cutlery Set"]) assert.equal(ok(t), false, t);
  });
});
