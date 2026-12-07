// PACKFIX: the live cfc6d78 check (07 Dec 2026): "Procos ... 2 Ply Paper Napkin" was read as a 2-pack, so napkins
// were x10 for 20 people; a "lighter" repair search went to Hirsch's (a specialist for the first words) and got a
// 400. And a fixed braai plan with paper plates, so the x2 for a 10-pack runs at every CI run without the AI.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: "https://x.test/" + encodeURIComponent(title) + price, shop: shopId, shopId, in_stock: true });
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };

describe("PACKFIX-1: a number with a unit or a size after it is not a pack count", () => {
  const napkins = { item: "paper napkins", match_any: ["napkins", "napkin"], per: "pack", people: 20, qty: 1, price_min: 0, price_max: 999 };
  test("2 ply, 3 layer: no pack count, x1 with the 'check the pack size' note", () => {
    assert.equal(W.plPackN("Procos 2 Ply Napkins"), 0);
    assert.equal(W.plPackN("Procos Multiwatercolor Dots 2 Ply Paper Napkin 33 X 33cm"), 0, "the live name");
    assert.equal(W.plPackN("3 Layer Toilet Paper"), 0);
    for (const t of ["2-ply Napkins", "2ply Napkins", "30cm Paper Plates", "30 cm Paper Plates", "500ml Plastic Cups", "500 ml Plastic Cups", "2 Layer Serviettes"]) assert.equal(W.plPackN(t), 0, t);
    const r = W.plPick(napkins, [row("Procos 2 Ply Napkins", 39)]);
    assert.equal(r.qty, 1); assert.equal(r.packUnclear, true);
  });
  test("the count of things still reads: 10 Paper Plates = 10; 50 Serviettes 3 Ply = 50 (not 3)", () => {
    assert.equal(W.plPackN("10 Paper Plates"), 10);
    assert.equal(W.plPackN("50 Serviettes 3 Ply"), 50);
  });
  test("50 pieces: skewers and serviettes are 50; 20 people need x1", () => {
    assert.equal(W.plPackN("Regent Bamboo Skewers 50 pieces"), 50);
    assert.equal(W.plPackN("50 Piece Serviettes"), 50);
    const serv = { ...napkins, item: "serviettes", match_any: ["serviettes"] };
    const r = W.plPick(serv, [row("50 Piece Serviettes", 45)]);
    assert.equal(r.qty, 1); assert.equal(r.packUnclear, false);
  });
  test("the 3 negative names of #84 still give no pack count", () => {
    for (const t of ["4 Plate Burner Stove", "Cup Holder for 2 Cups", "6 Piece Cutlery Organiser"]) assert.equal(W.plPackN(t), 0, t);
  });
});

describe("PACKFIX-2: a repair search uses only the item's own shop list", () => {
  test("the 'charcoal lighter' repair asks Takealot and Loot again, never Hirsch's or Pick n Pay", async () => {
    const shops = { general: [{ id: "takealot", name: "Takealot" }, { id: "loot", name: "Loot" }], special: [{ id: "hirschs", name: "Hirsch's" }, { id: "pnp", name: "Pick n Pay" }] };
    const x = { it: { item: "charcoal lighter", search_query: "charcoal lighter", match_any: ["lighter"], price_min: 30, price_max: 100, qty: 1, shops }, shops: [], results: {}, rows: [], res: null };
    const asked = [];
    await W.plRun([x], { ask: async (_, shop, q) => { asked.push(shop.id + ":" + q); return { status: "none", items: [] }; }, wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
    const first = asked.filter((a) => a.endsWith(":charcoal lighter")), repair = asked.filter((a) => a.endsWith(":lighter"));
    assert.deepEqual(first.map((a) => a.split(":")[0]), ["takealot", "loot", "hirschs", "pnp"], "the first searches: general, then specialists");
    assert.deepEqual(repair, ["takealot:lighter", "loot:lighter"]);
    const own = new Set([...shops.general, ...shops.special].map((s) => s.id));
    assert.ok(asked.every((a) => own.has(a.split(":")[0])), "never a shop outside the item's list");
  });
  test("an item with no general shops (the UK list): the repair keeps the shops it had", async () => {
    const shops = { general: [], special: [{ id: "argos", name: "Argos" }] };
    const x = { it: { item: "camping mug", search_query: "camping mug", match_any: ["mug"], qty: 1, shops }, shops: [], results: {}, rows: [], res: null };
    const asked = [];
    await W.plRun([x], { ask: async (_, shop, q) => { asked.push(shop.id + ":" + q); return { status: "none", items: [] }; }, wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
    assert.deepEqual(asked, ["argos:camping mug", "argos:mug"]);
  });
});

describe("PACKFIX-3: a fixed braai plan for 20 with paper plates (no AI needed)", () => {
  test("mocked AI plan + mocked shop answer '10 Paper Plates': x2", async (t) => {
    quiet(t);
    const { env } = testDb(t);
    const yes = { limit: async () => ({ success: true }) };
    Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
    const plan = { facts: { people: 20, owned: [], budget_level: "mid" }, items: [
      { item: "paper plates", why: "x", search_query: "paper plates", match_any: ["plates"], avoid: [], required_attributes: [], nice_to_have: [], price_min: 20, price_max: 100, qty: 1, priority: 1 }] };
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(plan) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
    t.after(() => { globalThis.fetch = real; });
    W.asAiReset(); W.asOrReset(); W.asRlReset();
    const d = await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent("braai for 20 friends") + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113.77" } }), env, {})).json();
    const xs = d.items.map((it) => ({ it, shops: [], results: {}, rows: [], res: null }));
    const plates = xs.find((x) => x.it.item === "paper plates");
    assert.equal(plates.it.per, "pack"); assert.equal(plates.it.people, 20);
    await W.plRun(xs, { ask: async (x, shop) => ({ status: "ok", items: x === plates && shop.id === "takealot" ? [row("10 Paper Plates", 40)] : [] }), wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
    assert.equal(plates.res.pick.title, "10 Paper Plates");
    assert.equal(plates.res.qty, 2, "20 people and a 10-pack");
    assert.equal(plates.res.packUnclear, false);
    assert.equal(W.plTotal([plates], 0).total, 80);
  });
});

describe("PACKFIX-4: a repair through the real code path, with the real shop list from /api/plan", () => {
  test("the real item shops are { id, name } objects; each repair ask passes the /api/plan/shop allowed check; a blocked shop is not asked again", async (t) => {
    quiet(t);
    const { env } = testDb(t);
    const yes = { limit: async () => ({ success: true }) };
    Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
    const plan = { facts: { people: 4, owned: [], budget_level: "mid" }, items: [
      { item: "charcoal lighter", why: "x", search_query: "braai charcoal lighter", match_any: ["lighter"], avoid: [], required_attributes: [], nice_to_have: [], price_min: 20, price_max: 200, qty: 1, priority: 1 }] };
    const real = globalThis.fetch;
    // the AI is mocked; every shop site answers 599, so each real shop ask is "error" (no pick, so each item fails the self-check)
    globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(plan) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
    t.after(() => { globalThis.fetch = real; });
    W.asAiReset(); W.asOrReset(); W.asRlReset();
    const call = (path) => worker.fetch(new Request("https://eish.veldwire.com" + path, { headers: { "cf-connecting-ip": "203.0.113.78" } }), env, { waitUntil() {} });
    const d = await (await call("/api/plan?q=" + encodeURIComponent("braai for 4") + "&c=ZA")).json();
    const lighter = d.items.find((it) => it.item === "charcoal lighter");
    // the shape: plShops (src/planner.js) gives { general: [{ id, name }], special: [{ id, name }] }
    for (const s of [...lighter.shops.general, ...lighter.shops.special]) { assert.equal(typeof s.id, "string"); assert.equal(typeof s.name, "string"); }
    // BRAAI-GAPS: a fire starter is searched as "firelighters" at Takealot, Loot and Pick n Pay (no specialists)
    assert.equal(lighter.search_query, "firelighters");
    assert.deepEqual(lighter.shops.general.map((s) => s.id), ["takealot", "loot", "pnp"]);
    assert.ok(!lighter.shops.special.some((s) => s.id === "hirschs"));
    const fixQ = lighter.fix_query;
    assert.equal(fixQ, "braai lighter");
    // why: Hirsch's is not allowed for the simpler words "lighter" (the live 400)
    assert.equal((await call("/api/plan/shop?q=lighter&c=ZA&shop=hirschs")).status, 400);
    // a wrong shape (id strings, so shop.id is undefined) fails the same allowed check
    assert.equal((await call("/api/plan/shop?q=" + encodeURIComponent(fixQ) + "&c=ZA&shop=undefined")).status, 400);
    const xs = d.items.map((it) => ({ it, shops: [], results: {}, rows: [], res: null }));
    const asks = [];
    const log = await W.plRun(xs, {
      ask: async (x, shop, q) => {
        // Loot blocks the first search (403): the plan must not ask Loot again, also not for the repair
        if (shop.id === "loot" && q === lighter.search_query) { asks.push({ item: x.it.item, shop: shop.id, q, http: 200 }); return { status: "blocked", http: 403, items: [] }; }
        const r = await call("/api/plan/shop?q=" + encodeURIComponent(q) + "&c=ZA&shop=" + encodeURIComponent(shop.id));
        asks.push({ item: x.it.item, shop: shop.id, q, http: r.status });
        return r.json();
      },
      wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}),
    });
    assert.ok(log.blocked.includes("loot:403"));
    const repair = asks.filter((a) => a.item === "charcoal lighter" && a.q === fixQ);
    assert.deepEqual(repair.map((a) => a.shop), ["takealot", "pnp"], "the repair: own general shops, less the blocked one");
    assert.ok(log.repairs.length >= 1);
    assert.ok(asks.length > 0 && asks.every((a) => typeof a.shop === "string" && a.http === 200), "every ask passed the allowed check: " + JSON.stringify(asks.filter((a) => a.http !== 200)));
    assert.ok(!asks.some((a) => a.shop === "loot" && a.q !== lighter.search_query && a.item === "charcoal lighter"), "Loot not asked again");
  });
});
