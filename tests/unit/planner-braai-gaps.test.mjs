// BRAAI-GAPS: the live braai for 20 on 6e005c5 had no cup and no charcoal lighter. The evidence run (07 Dec 2026,
// braai-gaps/EVIDENCE.md): the shops name them "Plastic Party Cups", "Disposable Paper Cups", "Fire Lighters" and
// "Firelighters 12 Pack"; Pick n Pay had cups, plates, serviettes and firelighters; Hirsch's and Clicks had none of
// the right products; "charcoal lighter" found nothing at any shop. The product names below are from that run.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: "https://x.test/" + shopId + "/" + encodeURIComponent(title) + price, shop: shopId, shopId, in_stock: true });
const quiet = (t) => { const log = console.log; console.log = () => {}; t.after(() => { console.log = log; }); };
const ids = (xs) => xs.map((s) => s.id);
const I = (item, q, m, lo, hi, qty = 1) => ({ item, why: "x", search_query: q, match_any: m, avoid: [], required_attributes: [], nice_to_have: [], price_min: lo, price_max: hi, qty, priority: 1 });
const ctx = (items, goal = "braai", q = "braai for 20") => { W.plContext(items, { people: 20 }, goal, "ZA", q); return items; };

describe("BRAAI-GAPS-1: the shops for party throwaways and fire starters", () => {
  test("cups, plates, serviettes and firelighters: Takealot, Loot and Pick n Pay; no specialists", () => {
    for (const q of ["plastic cups", "paper cups", "paper plates", "serviettes", "paper napkins", "firelighters", "braai lighter"]) {
      const s = W.plShops(q, "ZA");
      assert.deepEqual(ids(s.general), ["takealot", "loot", "pnp"], q);
      assert.deepEqual(s.special, [], q + ": Hirsch's had none of them");
      for (const x of [...s.general, ...s.special]) { assert.equal(typeof x.id, "string"); assert.equal(typeof x.name, "string"); }
    }
  });
  test("other items keep their shops; the UK list has no Pick n Pay", () => {
    assert.ok(!ids(W.plShops("bike helmet", "ZA").general).includes("pnp"));
    assert.ok(ids(W.plShops("braai tongs", "ZA").special).includes("hirschs"), "braai tongs: Hirsch's still a specialist");
    const uk = W.plShops("plastic cups", "GB");
    assert.ok(![...uk.general, ...uk.special].some((s) => s.id === "pnp"));
  });
  test("the repair words and the first words are allowed at /api/plan/shop for Pick n Pay", () => {
    for (const q of ["plastic cups", "paper cups", "serviettes", "paper napkins", "firelighters", "braai lighter"]) {
      const s = W.plShops(q, "ZA");
      assert.ok([...s.general, ...s.special].some((x) => x.id === "pnp"), q);
    }
  });
});

describe("BRAAI-GAPS-2: shop words for a party plan", () => {
  test("disposable cups -> plastic cups (repair paper cups); charcoal lighter -> firelighters (repair braai lighter)", () => {
    const [cups, lighter, napkins, plates, fl] = ctx([I("disposable cups", "disposable cups", ["disposable cups", "plastic cups"], 20, 50), I("charcoal lighter", "charcoal lighter", ["charcoal lighter", "firelighters"], 30, 100),
      I("paper napkins", "paper napkins", ["paper napkins"], 15, 40), I("paper plates", "paper plates", ["paper plates"], 20, 60), I("fire starters", "fire starters", ["fire starters"], 30, 100)]);
    assert.equal(cups.search_query, "plastic cups"); assert.equal(cups.fix_query, "paper cups");
    for (const m of ["plastic cups", "paper cups", "party cups", "disposable cups"]) assert.ok(cups.match_any.includes(m), m);
    assert.equal(lighter.search_query, "firelighters"); assert.equal(lighter.fix_query, "braai lighter");
    assert.ok(lighter.match_any.includes("firelighters") && lighter.match_any.includes("braai lighter"));
    assert.equal(napkins.search_query, "serviettes"); assert.equal(napkins.fix_query, "paper napkins");
    assert.equal(plates.search_query, "paper plates");
    assert.equal(fl.search_query, "firelighters");
  });
  test("a camping plan keeps camping mugs and plates (GAPS-3); other lighters are not fire starters", () => {
    const [cups, plates] = ctx([I("cups", "cups", ["cups"], 50, 150), I("plates", "plates", ["plates"], 50, 150)], "camping", "solo camping");
    assert.equal(cups.search_query, "camping mug"); assert.equal(plates.search_query, "camping plate");
    for (const q of ["gas lighter", "cigarette lighter", "jump starter", "lighter fluid"]) assert.equal(W.plShops(q, "ZA").general.some((s) => s.id === "pnp"), false, q);
  });
});

describe("BRAAI-GAPS-3: the shops' names are the item (evidence names)", () => {
  const [cups, lighter, plates, napkins] = ctx([I("disposable cups", "disposable cups", ["disposable cups"], 20, 50), I("charcoal lighter", "charcoal lighter", ["charcoal lighter"], 30, 100),
    I("paper plates", "paper plates", ["paper plates"], 20, 60), I("paper napkins", "paper napkins", ["paper napkins"], 15, 40)]);
  const ok = (it, t) => W.plMatch(it, row(t, 40)).ok;
  test("right: cups, firelighters ('Fire Lighters' too), braai lighter, plates, serviettes", () => {
    for (const t of ["Home Story Clear Plastic Cups 10 Pack 500ml", "Vivo Paper Party Cups 20 Pack", "250ml Disposable Paper Cups - 50 Pack", "Time Savers Plastic Party Cups 265 ml, 12 per Pack, Pink - Pack of 4", "The Fun Store Crystal-clear 100 piece plastic cups for every celebration"]) assert.ok(ok(cups, t), t);
    for (const t of ["Bri-Lite - Individually Wrapped Fire Lighters - 3 Piece", "PnP Firelighters 12 Pack", "Fox Individually Wrapped Firelighters 4 Pack", "PnP Braai Lighter", "Arfast-10PCS Wax-Soaked Jute Rope Fire Starters for Camping"]) assert.ok(ok(lighter, t), t);
    for (const t of ["PnP Paper Plates 230mm 25 Pack", "10 Paper Paper Plates", "Time Savers Paper Plates 18 cm, 20 per Pack - Pack of 4"]) assert.ok(ok(plates, t), t);
    for (const t of ["PnP Springbok White Serviettes 50 Pack", "No Name Serviettes White 50 Pack", "Procos Multiwatercolor Dots 2 Ply Paper Napkin 33 X 33cm", "Disposable Serviettes - Red - Chequered - 1 Ply - 50 Piece"]) assert.ok(ok(napkins, t), t);
  });
  test("not the item: measuring cups, cotton buds, baking cups, a book, a cigar lighter", () => {
    for (const t of ["Oxo Good Grips Black 6-Peace Plastic Measuring Cups - 11121701", "Clicks Paper Stem Cotton Buds 100 Cup", "Classic Muffin Baking Cups Paper 75 Pieces 4 Pack", "Time Savers Kraft Ripple Paper Coffee Cups 250 ml with Lids - Pack of 2"]) assert.equal(ok(cups, t), false, t);
    for (const t of ["Lighter Fluid - A Gritty, Emotional High School Tale (Hardcover)", "Lifespace Torch Jet Flame Braai or Cigar Lighter (Black)", "Zippo Lighter Refill"]) assert.equal(ok(lighter, t), false, t);
  });
  test("the review names: 'Blitz Firelighters' and 'Paper Cups 50' are kept; a measuring cup and a cigar lighter are not", () => {
    assert.ok(ok(lighter, "Blitz Firelighters"), "Blitz Firelighters");
    assert.ok(ok(lighter, "Blitz Firelighters 32 Pack"), "Blitz Firelighters 32 Pack");
    assert.ok(ok(cups, "Paper Cups 50"), "Paper Cups 50");
    assert.equal(W.plPackN("Paper Cups 50"), 0, "no pack count after the noun: x1 with the pack size note");
    for (const t of ["Measuring Cup", "Stainless Steel Measuring Cup 250ml", "Plastic Measuring Cup Set"]) assert.equal(ok(cups, t), false, t);
    for (const t of ["Cigar Lighter", "Jet Flame Cigar Lighter", "Braai or Cigar Lighter"]) assert.equal(ok(lighter, t), false, t);
  });
  test("a joined word as two words: 'firelighters' = 'Fire Lighters', not a word inside another", () => {
    assert.ok(W.plPhraseAt(W.plNorm("Individually Wrapped Fire Lighters").split(" "), "firelighters") >= 0);
    assert.equal(W.plPhraseAt(W.plNorm("Fire Pit Lighters").split(" "), "firelighters"), -1);
  });
});

describe("BRAAI-GAPS-4: a fixed braai for 20 (mocked AI plan and shop answers): 8/8 picks", () => {
  const plan = { facts: { people: 20, owned: [], budget_level: "mid" }, items: [
    I("charcoal braai", "charcoal braai", ["charcoal braai", "kettle braai"], 2000, 5000), I("braai tongs", "braai tongs", ["braai tongs", "tongs"], 80, 350), I("charcoal", "charcoal 4kg", ["charcoal"], 80, 150),
    I("disposable cups", "disposable cups", ["disposable cups", "plastic cups"], 20, 50), I("paper napkins", "paper napkins", ["paper napkins", "serviettes"], 15, 40), I("paper plates", "paper plates", ["paper plates"], 20, 60),
    I("wooden skewers", "wooden skewers", ["wooden skewers", "skewers"], 20, 50), I("charcoal lighter", "charcoal lighter", ["charcoal lighter", "firelighters"], 30, 100)] };
  // the shop answers: names and prices from the evidence run and the live run of 6e005c5
  const SHOP = {
    "takealot|charcoal braai": [row("Large Outdoor Charcoal Braai Grill Camping Trolley BBQ Grill & Thermometer", 2299)],
    "takealot|braai tongs": [row("Fire up - Braai Clam Tongs - 40cm", 99)],
    "takealot|charcoal 4kg": [row("Burn-IT Charcoal 4kg", 174)],
    "takealot|plastic cups": [row("Bar Butler Festival Cup Pp Plastic 6Pk, 500Ml", 59), row("The Fun Store Crystal-clear 100 piece plastic cups for every celebration", 169)],
    "pnp|plastic cups": [row("Home Story Clear Plastic Cups 10 Pack 500ml", 49.99, "pnp")],
    "pnp|serviettes": [row("No Name Serviettes White 50 Pack", 13.99, "pnp"), row("PnP Springbok White Serviettes 50 Pack", 19.99, "pnp")],
    "takealot|serviettes": [row("Disposable Serviettes - Red - Chequered - 1 Ply - 50 Piece", 95)],
    "pnp|paper plates": [row("PnP Paper Plates 230mm 25 Pack", 39.99, "pnp"), row("PnP Paper Plates 50 Pack", 54.99, "pnp")],
    "takealot|paper plates": [row("10 Paper Paper Plates", 40)],
    "takealot|wooden skewers": [row("Regent Kitchen Bamboo Marshmallow Skewers - 50 Pieces 40cm - 2 Pack", 64)],
    "takealot|firelighters": [row("Bri-Lite - Individually Wrapped Fire Lighters - 3 Piece", 110)],
    "pnp|firelighters": [row("PnP Firelighters 12 Pack", 29.99, "pnp"), row("Fox Individually Wrapped Firelighters 4 Pack", 32.99, "pnp")],
    // OPTIONAL-3 adds disposable cutlery to a braai (mocked name and price)
    "takealot|disposable cutlery": [row("Mock Disposable Cutlery Set 50 Pieces", 45)],
  };
  test("every item has a pick at its own shops, with the pack maths", async (t) => {
    quiet(t);
    const { env } = testDb(t);
    const yes = { limit: async () => ({ success: true }) };
    Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => { const url = typeof input === "string" ? input : input.url; if (url.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(plan) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
    t.after(() => { globalThis.fetch = real; });
    W.asAiReset(); W.asOrReset(); W.asRlReset();
    const d = await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent("braai for 20 friends") + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113.79" } }), env, {})).json();
    assert.equal(d.source, "ai");
    const xs = d.items.map((it) => ({ it, shops: [], results: {}, rows: [], res: null }));
    const asked = [];
    const log = await W.plRun(xs, { ask: async (x, shop, q) => { asked.push({ item: x.it.item, shop: shop.id, q }); const items = SHOP[shop.id + "|" + q] || []; return { status: items.length ? "ok" : "none", items }; },
      wait: async () => {}, stop: () => false, update: () => {}, fix: async () => ({}) });
    const by = Object.fromEntries(xs.map((x) => [x.it.item, x]));
    for (const name of plan.items.map((i) => i.item)) assert.ok(by[name] && by[name].res && by[name].res.pick, name + ": a pick");
    if (process.env.BRAAI_DUMP) console.error(JSON.stringify(xs.map((x) => ({ item: x.it.item, shop: x.res.pick.shopId, title: x.res.pick.title, price: x.res.pick.price, qty: x.res.qty }))));
    // the AI's 8 items, and disposable cutlery added (OPTIONAL-3; the plan has napkins, so no serviettes are added)
    assert.equal(xs.length, 9); assert.equal(xs.filter((x) => x.res && x.res.pick).length, 9, "9/9");
    assert.deepEqual(d.goal_fit.added, ["disposable cutlery"]);
    assert.deepEqual(log.fails, []);
    const p = (n) => [by[n].res.pick.title, by[n].res.qty];
    assert.deepEqual(p("disposable cups"), ["Home Story Clear Plastic Cups 10 Pack 500ml", 2]);
    assert.deepEqual(p("paper napkins"), ["PnP Springbok White Serviettes 50 Pack", 1], "R13.99 is under the band");
    assert.deepEqual(p("paper plates"), ["PnP Paper Plates 230mm 25 Pack", 1]);
    assert.deepEqual(p("charcoal lighter"), ["Fox Individually Wrapped Firelighters 4 Pack", 1], "R29.99 is under the band");
    // each ask is at a shop of its own item's list
    for (const a of asked) { const it = by[a.item].it; assert.ok([...it.shops.general, ...it.shops.special].some((s) => s.id === a.shop), a.item + " at " + a.shop); }
  });
  test("a repair: no cup for 'plastic cups' at any shop, the repair 'paper cups' finds one at Pick n Pay (own shops only)", async () => {
    const [it] = ctx([I("disposable cups", "disposable cups", ["disposable cups"], 20, 50)]);
    it.per = "pack"; it.people = 20; it.shops = W.plShops(it.search_query, "ZA");
    const x = { it, shops: [], results: {}, rows: [], res: null }, asked = [];
    const log = await W.plRun([x], { ask: async (_, shop, q) => { asked.push(shop.id + ":" + q); return q === "paper cups" && shop.id === "pnp" ? { status: "ok", items: [row("Vivo Paper Party Cups 20 Pack", 34.99, "pnp")] } : { status: "none", items: [] }; },
      wait: async () => {}, stop: () => false, update: () => {}, fix: async () => { throw new Error("no AI for a repair with its own words"); } });
    assert.deepEqual(asked, ["takealot:plastic cups", "loot:plastic cups", "pnp:plastic cups", "takealot:paper cups", "loot:paper cups", "pnp:paper cups"]);
    assert.deepEqual(log.repairs, ["disposable cups: plastic cups -> paper cups"]);
    assert.equal(x.res.pick.title, "Vivo Paper Party Cups 20 Pack"); assert.equal(x.res.qty, 1); assert.ok(x.check.ok);
  });
});
