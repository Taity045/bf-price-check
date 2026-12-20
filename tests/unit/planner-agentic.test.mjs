// AGENTIC: the planner acts like a careful shopper. The live check of 4a63ff9 (braai for 20: 1 of 6 picks of the
// right kind; solo camping: a lantern as the tent) is the "before": its real product names are used here.
// No network: OpenRouter is mocked, the shops are a fake io for plRun.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot", extra = {}) => ({ title, price, currency: "ZAR", url: "https://x.test/" + encodeURIComponent(title) + price, shop: shopId, shopId, ...extra });
const ok = (it, t, shopId) => W.plMatch(it, row(t, 100, shopId)).ok;
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
const aiPlan = (items, facts) => JSON.stringify({ facts: { owned: [], budget_level: "mid", ...facts }, items: items.map((it) => ({ why: "x", avoid: [], required_attributes: [], nice_to_have: [], priority: 1, qty: 1, price_min: 100, price_max: 900, ...it })) });
const answer = (content) => new Response(JSON.stringify({ id: "g", model: "m:free", choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } });
function setup(t, replies) {
  const { env } = testDb(t);
  const yes = { limit: async () => ({ success: true }) };
  Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
  const calls = [], real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://openrouter.ai/")) { calls.push(JSON.parse(init.body)); return replies[calls.length - 1] || answer("not json"); }
    return new Response("not mocked", { status: 599 });
  };
  t.after(() => { globalThis.fetch = real; });
  W.asAiReset(); W.asOrReset(); W.asRlReset();
  return { env, calls };
}
let ip = 0;
const plan = (env, q) => worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent(q) + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113." + (++ip % 250) } }), env, {});

describe("AGENTIC-2 and 3: the item is the main thing in the name, and a colour is not a product", () => {
  test("the wrong picks of the live braai and camping runs are not the item", () => {
    assert.ok(!ok({ item: "tent", match_any: ["tent"] }, "Tent Night Light LED Camping Lantern"));
    assert.ok(!ok({ item: "charcoal", match_any: ["charcoal", "briquettes"] }, "Dreamfarm Charcoal Black Chopula Spatula - DFCU3710"));
    assert.ok(!ok({ item: "meat", match_any: ["meat"] }, "MEAT White Foam Meat Tray 815mm x 483mm x 275mm 60L"));
    assert.ok(!ok({ item: "cups", match_any: ["cups", "cup"] }, "Maxwell & Williams White Basics Egg Cup (Set of 6)"));
    assert.ok(!ok({ item: "pap", match_any: ["pap"] }, "CHANGHONG 6L Automatic Electric Pap Cooker & Multi-Cooker"));
  });
  test("the right products still match (the item word first, a word of the same kind after it, a part after 'with')", () => {
    assert.ok(ok({ item: "tent", match_any: ["tent"] }, "Coleman Darwin 2 Person Dome Tent"));
    assert.ok(ok({ item: "charcoal", match_any: ["charcoal", "briquettes"] }, "Blitz Charcoal Briquettes 4kg Bag"));
    assert.ok(ok({ item: "braai", match_any: ["braai", "grill"] }, "Weber Original Kettle Braai Grill 57cm"));
    assert.ok(ok({ item: "camping stove", match_any: ["stove"] }, "Cadac Gas Stove Burner"));
    assert.ok(ok({ item: "helmet", match_any: ["helmet"] }, "Bike Helmet with Rear Light"));
    assert.ok(ok({ item: "cups", match_any: ["cups"] }, "Plastic Cups 50 Pack"));
    assert.ok(!ok({ item: "office chair", match_any: ["office chair"] }, "Office Chair Mat 120x90cm"));
    // an AFTER run pick: the pump is an extra of a repair kit
    assert.ok(!ok({ item: "bike pump", match_any: ["pump"] }, "Multifunction Bicycle Repair Kit with Pump"));
    assert.ok(ok({ item: "bike pump", match_any: ["pump"] }, "MTB Road Bike Pump Portable Mini Cycling Hand Air Pump High Pressure"));
    assert.ok(ok({ item: "keyboard and mouse", match_any: ["keyboard and mouse", "keyboard"] }, "Wireless Keyboard and Mouse Combo"));
    assert.ok(ok({ item: "camping stove", match_any: ["stove"] }, "Portable Camping Gas Stove + 4 Gas Canisters 227g"));
  });
  test("a colour word is a product only when it is not used as a colour", () => {
    const it = { item: "charcoal", match_any: ["charcoal"] };
    assert.equal(W.plMatch(it, row("Silicone Spatula Charcoal Black", 100)).why, "colour: charcoal");
    assert.ok(!ok(it, "Hoodie in Charcoal Colour"));
    assert.ok(ok(it, "Hardwood Lump Charcoal 5kg"));
  });
});

describe("AGENTIC-1: the number of people goes into the tent search and the pick", () => {
  const tent = { item: "tent", match_any: ["tent"], fit: 1, price_min: 300, price_max: 3000 };
  test("a solo camper: a 1 person tent first, then a 2 person tent; never a 6 person tent", () => {
    assert.equal(W.plFit(tent, "Hiking Tent 1 Person"), 0); assert.equal(W.plFit(tent, "2-Person Dome Tent"), 1);
    assert.equal(W.plFit(tent, "Dome Tent"), 2); assert.equal(W.plFit(tent, "Campmaster 6 Person Dome Tent"), -1);
    const r = W.plPick(tent, [row("Campmaster 6 Person Dome Tent", 900), row("Coleman 2 Person Dome Tent", 800), row("Ultralight Tent 1 Person", 1200), row("Dome Tent", 500)]);
    assert.equal(r.pick.title, "Ultralight Tent 1 Person", "the exact number before a cheaper tent");
    assert.equal(r.matched, 3);
  });
  test("the plan carries the number: fit and '{n} person tent' in the shop words", async (t) => {
    quiet(t);
    const { env } = setup(t, [answer(aiPlan([{ item: "tent", search_query: "tent", match_any: ["tent"] }], { people: 1 }))]);
    const d = await (await plan(env, "solo camping 2-3 nights near Hermanus")).json();
    assert.equal(d.items[0].fit, 1); assert.equal(d.items[0].search_query, "1 person tent");
  });
  test("rules-only solo camping uses 1 person tent (not 2)", () => {
    const { items } = W.plRules("solo camping 2 nights", "ZA");
    const tent = items.find((x) => /tent/i.test(x.item));
    assert.ok(tent);
    assert.equal(tent.search_query, "1 person tent");
    W.plContext([tent], { people: 1 }, "camping", "ZA", "solo camping 2 nights");
    assert.equal(tent.fit, 1);
    assert.equal(tent.search_query, "1 person tent");
  });
  test("a wrong AI people count in the tent search is overwritten from facts", () => {
    const items = [{ item: "tent", search_query: "6 person tent", match_any: ["tent"] }];
    W.plContext(items, { people: 1 }, "camping", "ZA", "solo camping");
    assert.equal(items[0].fit, 1);
    assert.equal(items[0].search_query, "1 person tent");
  });
  test("AI tent with conflicting avoid/match_any is cleaned for the real people count", () => {
    const items = [{
      item: "2 person tent",
      search_query: "2 person tent",
      match_any: ["2 person tent", "2-person tent"],
      avoid: ["1 person", "3 person", "pegs"],
    }];
    W.plContext(items, { people: 1 }, "camping", "ZA", "solo camping 2 nights");
    assert.equal(items[0].fit, 1);
    assert.equal(items[0].search_query, "1 person tent");
    assert.ok(!items[0].avoid.some((w) => /1\s*-?\s*person/i.test(w)), "1 person removed from avoid: " + items[0].avoid);
    assert.ok(items[0].avoid.includes("pegs"));
    assert.ok(items[0].avoid.includes("3 person"));
    assert.ok(!items[0].match_any.some((m) => /^2\s*-?\s*person/i.test(m)), "2 person phrases dropped from match_any");
    assert.ok(items[0].match_any.some((m) => W.plNorm(m) === "tent" || W.plNorm(m) === "1 person tent"), String(items[0].match_any));
    assert.ok(W.plMatch(items[0], row("Ultralight Tent 1 Person", 1200)).ok, "a 1 person tent must match after the clean-up");
  });
});

describe("AGENTIC-4 and 5: food from food shops, shop words from the goal", () => {
  test("a braai plan: 1-word items get the goal's words, food goes to Pick n Pay, the grill is never an indoor grill", async (t) => {
    quiet(t);
    const items = [{ item: "grill", search_query: "grill", match_any: ["grill"], avoid: ["charcoal"] }, { item: "charcoal", search_query: "charcoal", match_any: ["charcoal"] },
      { item: "cups", search_query: "cups", match_any: ["cups"] }, { item: "plates", search_query: "plates", match_any: ["plates"] }, { item: "meat", search_query: "meat", match_any: ["meat"] },
      { item: "pap", search_query: "pap", match_any: ["pap"] }, { item: "drinks", search_query: "drinks", match_any: ["drinks"] }];
    const { env } = setup(t, [answer(aiPlan(items, { people: 20 }))]);
    const d = await (await plan(env, "braai for 20")).json();
    const by = Object.fromEntries(d.items.map((x) => [x.item, x]));
    assert.deepEqual(d.items.slice(0, 7).map((x) => x.search_query), ["kettle braai", "charcoal 4kg", "plastic cups", "paper plates", "braai meat", "pap", "soft drinks"]);
    assert.ok(by.grill.match_any.includes("braai"));
    for (const w of ["electric", "indoor", "health grill", "sandwich"]) assert.ok(by.grill.avoid.includes(w), w);
    assert.ok(!by.grill.avoid.includes("charcoal"));
    for (const f of ["meat", "pap", "drinks"]) { assert.equal(by[f].food, true, f); assert.deepEqual(by[f].shops.general.map((s) => s.id), ["pnp"], f); }
    for (const n of ["grill", "charcoal", "cups"]) assert.ok(!by[n].food, n);
    assert.ok(by.grill.shops.general.some((s) => s.id === "takealot"));
    // a recorded wrong pick: the Sunbeam Health Grill (Loot) is not a braai
    assert.ok(!W.plMatch(by.grill, row("Sunbeam Black Health Grill (2000W)", 549, "loot")).ok);
    assert.ok(!W.plMatch(by.pap, row("CHANGHONG 6L Automatic Electric Pap Cooker", 1099, "takealot")).ok, "food from a shop that is not a food shop");
    assert.ok(W.plMatch(by.pap, row("White Star Super Maize Meal Pap 5kg", 89, "pnp")).ok || W.plMatch({ ...by.pap, match_any: ["pap", "maize meal"] }, row("White Star Super Maize Meal 5kg", 89, "pnp")).ok);
  });
  test("food words", () => {
    for (const w of ["meat", "boerewors", "soft drinks", "pap", "bread rolls", "baby formula"]) assert.ok(W.plIsFood(w), w);
    for (const w of ["paper plates", "water bottle", "braai tongs", "toilet rolls", "cooler box"]) assert.ok(!W.plIsFood(w), w);
  });
});

describe("AGENTIC-6: a simpler search by general rules", () => {
  test("sizes and people out, then a form word at the end, then the first word", () => {
    assert.equal(W.plSimpler("charcoal briquettes"), "charcoal");
    assert.equal(W.plSimpler("charcoal 4kg"), "charcoal");
    assert.equal(W.plSimpler("1 person tent"), "tent");
    assert.equal(W.plSimpler("kettle braai"), "braai");
    assert.equal(W.plSimpler("firelighters pack"), "firelighters");
    assert.equal(W.plSimpler("charcoal"), null);
  });
});

describe("AGENTIC-7: the price band from the real prices", () => {
  const braai = { item: "braai", match_any: ["braai"], price_min: 2500, price_max: 6000 };
  test("3 or more right products and none in the AI's band: the band grows to the middle half of the real prices", () => {
    const rows = [row("Kettle Braai 47cm", 699), row("Kettle Braai 57cm", 1199), row("Drum Braai", 999), row("Kettle Braai Deluxe", 1499), row("Mini Kettle Braai", 399)];
    const r = W.plPick(braai, rows);
    assert.deepEqual(r.bandFixed, [699, 6000]);
    assert.equal(r.pick.title, "Kettle Braai 47cm", "not the very cheap mini braai under both");
    // the live 'plastic cutlery' case: the AI said R35-R90, the right products cost more; a cheaper right one is the pick
    const cut = { item: "plastic cutlery", match_any: ["cutlery"], price_min: 35, price_max: 90 };
    const c = W.plPick(cut, [row("Plastic Cutlery Set 48", 129), row("Plastic Cutlery 100 Piece", 199), row("Party Cutlery Set", 375), row("Plastic Cutlery Set Black", 396)]);
    // OPTIONAL-1: the band grows to 1.5 times its top at most (R90 -> R135)
    assert.equal(c.pick.price, 129); assert.deepEqual(c.bandFixed, [35, 135]);
  });
  test("a right product inside the AI's band: the band does not change", () => {
    const r = W.plPick(braai, [row("Kettle Braai 57cm", 2999), row("Mini Kettle Braai", 399)]);
    assert.equal(r.bandFixed, null); assert.equal(r.pick.price, 2999);
  });
});

describe("AGENTIC-8 and 9: plRun, the self-check, one repair, and blocks", () => {
  const mk = (it) => ({ it: { price_min: 0, price_max: 99999, qty: 1, shops: { general: [{ id: "takealot", name: "Takealot" }, { id: "loot", name: "Loot" }], special: [] }, ...it }, shops: [], results: {}, rows: [], res: null });
  const io = (answers, fixes) => {
    const asked = [], fixAsked = [];
    return { asked, fixAsked, ask: async (x, shop, q) => { asked.push(shop.id + ":" + q); const a = answers(shop.id, q); return a; }, wait: async () => {}, stop: () => false, update: () => {},
      fix: async (list) => { fixAsked.push(list); return fixes || {}; } };
  };
  test("no right product: one repair search with the rules' simpler words; no AI call when the rules give one", async () => {
    const xs = [mk({ item: "charcoal", search_query: "charcoal briquettes", match_any: ["charcoal"] })];
    const o = io((id, q) => (q === "charcoal" ? { status: "ok", items: [row("Blitz Charcoal 4kg", 129, id)] } : { status: "none", items: [] }));
    const log = await W.plRun(xs, o);
    assert.equal(xs[0].res.pick.title, "Blitz Charcoal 4kg");
    assert.deepEqual(log.repairs, ["charcoal: charcoal briquettes -> charcoal"]);
    assert.equal(log.ai_fix, 0); assert.equal(o.fixAsked.length, 0);
    assert.equal(xs[0].check.ok, true);
  });
  test("no simpler words: at most one AI call for the whole plan; still nothing: no product, never a wrong one", async () => {
    const xs = [mk({ item: "pap", search_query: "pap", match_any: ["pap"] }), mk({ item: "ice", search_query: "ice", match_any: ["ice"] })];
    const o = io(() => ({ status: "ok", items: [row("Electric Pap Cooker", 999), row("Ice Cube Tray", 49)] }), { pap: "maize meal" });
    const log = await W.plRun(xs, o);
    assert.equal(o.fixAsked.length, 1, "one AI call"); assert.equal(o.fixAsked[0].length, 2);
    assert.ok(o.asked.includes("takealot:maize meal"));
    assert.equal(xs[0].res.pick, null); assert.equal(xs[1].res.pick, null);
    assert.equal(log.fails.length, 2);
  });
  test("a shop that says 'blocked': a 429 is asked once more after a wait, a 403 is not asked again in this plan", async () => {
    const xs = [mk({ item: "tent", search_query: "2 person tent", match_any: ["tent"] }), mk({ item: "stove", search_query: "gas stove", match_any: ["stove"] })];
    let n = 0;
    const o = io((id) => (id === "takealot" ? (n++ === 0 ? { status: "blocked", http: 429, items: [] } : { status: "ok", items: [row("2 Person Tent", 800), row("Gas Stove", 300)] })
      : { status: "blocked", http: 403, items: [] }));
    const waits = []; o.wait = async (ms) => { waits.push(ms); };
    const log = await W.plRun(xs, o);
    assert.ok(waits.includes(W.PL_BLOCK_WAIT));
    // the 2 first asks go out together; after Loot's 403 it is not asked again (no ask in the repair round)
    assert.ok(o.asked.filter((a) => a.startsWith("loot:")).length <= 2);
    assert.equal(o.asked.filter((a) => a.startsWith("takealot:")).length, 3, "Takealot: the 429 once, then asked again, and the other item");
    assert.ok(xs.every((x) => x.res && x.res.pick));
    assert.ok(log.blocked.includes("takealot:429") && log.blocked.includes("loot:403"));
  });
  test("after a 403 the repair search does not ask that shop", async () => {
    const xs = [mk({ item: "charcoal", search_query: "charcoal briquettes", match_any: ["charcoal"] })];
    const o = io((id, q) => (id === "loot" ? { status: "blocked", http: 403, items: [] } : q === "charcoal" ? { status: "ok", items: [row("Charcoal 4kg", 99)] } : { status: "none", items: [] }));
    await W.plRun(xs, o);
    assert.deepEqual(o.asked, ["takealot:charcoal briquettes", "loot:charcoal briquettes", "takealot:charcoal"]);
    assert.equal(xs[0].res.pick.title, "Charcoal 4kg");
  });
  test("polite pacing: asks to the same shop leave PL_SHOP_GAP between them", async () => {
    const xs = ["tent", "stove", "mat"].map((n) => mk({ item: n, search_query: n, match_any: [n], shops: { general: [{ id: "takealot", name: "Takealot" }], special: [] } }));
    const o = io((id, q) => ({ status: "ok", items: [row(q[0].toUpperCase() + q.slice(1), 100)] }));
    const waits = []; o.wait = async (ms) => { waits.push(ms); };
    await W.plRun(xs, o);
    assert.equal(waits.length, 2);
    assert.ok(waits.every((ms) => ms > 1000 && ms <= 2 * W.PL_SHOP_GAP), waits.join(","));
  });
  test("plTotal: the total with the number to buy, and how much over the budget", () => {
    const xs = [{ it: { qty: 1 }, res: { pick: { price: 600 }, qty: 2 } }, { it: { qty: 1 }, res: { pick: null } }];
    assert.deepEqual(W.plTotal(xs, 1000), { total: 1200, optional: 0, withOptional: 1200, over: 200 });
  });
});

describe("AGENTIC-8: POST /api/plan/fix", () => {
  const fix = (env, body) => worker.fetch(new Request("https://eish.veldwire.com/api/plan/fix", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(body) }), env, {});
  test("one free model answer; the fixes are plain words; the same ask again comes from the cache", async (t) => {
    quiet(t);
    const { env, calls } = setup(t, [answer('{"fixes":{"pap":"maize meal","ice":"http://x.test"}}')]);
    const body = { goal: "braai for 20", c: "ZA", items: [{ item: "pap", search_query: "pap" }, { item: "ice", search_query: "ice" }] };
    const d = await (await fix(env, body)).json();
    assert.deepEqual(d.fixes, { pap: "maize meal" }); assert.equal(calls.length, 1);
    assert.match(calls[0].model, /:free$/);
    const again = await (await fix(env, body)).json();
    assert.equal(again.cached, true); assert.equal(calls.length, 1);
  });
});

describe("AGENTIC-8: the AI's list is checked against the goal", () => {
  test("the live 'braai for 20' camping list: tents and sleeping bags out, the braai and its must-haves in", async (t) => {
    quiet(t);
    // the AI answer of the first AFTER run (nemotron-3-nano-omni, 2026-12-07): a camping list for a braai
    const items = [{ item: "charcoal 4kg", search_query: "charcoal 4kg", match_any: ["charcoal"], price_min: 150, price_max: 250 }, { item: "2 person tent", search_query: "2 person tent", match_any: ["tent"] },
      { item: "plastic cups", search_query: "plastic cups", match_any: ["cups"] }, { item: "paper plates", search_query: "paper plates", match_any: ["plates"] }, { item: "2 person sleeping bag", search_query: "sleeping bag", match_any: ["sleeping bag"] }];
    const { env } = setup(t, [answer(aiPlan(items, { people: 20 }))]);
    const d = await (await plan(env, "braai for 20 people")).json();
    const names = d.items.map((x) => x.item);
    assert.ok(!names.some((n) => /tent|sleeping bag/.test(n)), names.join(", "));
    for (const n of ["braai", "firelighters", "braai tongs"]) assert.ok(names.includes(n), n + " in: " + names.join(", "));
    assert.ok(names.includes("charcoal 4kg") && !names.includes("charcoal"), "the AI's charcoal is kept, not a second one");
    assert.deepEqual(d.goal_fit.dropped, ["2 person tent", "2 person sleeping bag"]);
  });
  test("food and things of no other goal stay; a tent in a camping goal stays", () => {
    const rules = W.plRules("braai for 20", "ZA");
    const r = W.plGoalFit([{ item: "bread rolls", search_query: "bread rolls" }, { item: "memory foam cushion", search_query: "cushion" }, { item: "kettle braai", search_query: "kettle braai", match_any: ["braai"] }], rules, "braai for 20");
    assert.deepEqual(r.dropped, []);
    const c = W.plGoalFit([{ item: "tent", search_query: "2 person tent", match_any: ["tent"] }], W.plRules("solo camping", "ZA"), "solo camping");
    assert.deepEqual(c.dropped, []);
  });
  test("pack size: '6 per Pack - Pack of 3' is 18", () => {
    assert.equal(W.plPackN("Time Savers Red Plastic Cups 450 ml, 6 per Pack - Pack of 3"), 18);
  });
});
