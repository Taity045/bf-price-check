// QUALITY (CBO, 8 Dec 2026 20:50 SAST): planner and search problems seen on the live site this evening.
//   1. "braai for 20": charcoal R174 was counted "inside the price band" while the item showed R60-R120.
//   2. "disposable cutlery" became "Plastic Forks - Pack of 50" (forks only).
//   3. the braai for 20 people was a 44 cm kettle.
//   4. "2 person tent": pet tents, cat tents, dog houses, a kids' teepee and tent covers as close matches.
//   5. "laptop for a law student, R10,000": Intel N150 and J3455 laptops as top picks.
// Mocked shop answers only (tests/fixtures/quality-tonight.json); no network.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const FX = JSON.parse(readFileSync(new URL("../fixtures/quality-tonight.json", import.meta.url), "utf8"));
const HOST = { takealot: "https://www.takealot.com/", loot: "https://www.loot.co.za/product/", bash: "https://bash.com/" };
const url = (shop, t, p) => HOST[shop] + encodeURIComponent(t.toLowerCase().replace(/[^a-z0-9]+/g, "-")) + "/PLID" + p;
const row = (title, price, shopId = "takealot") => ({ title, price, currency: "ZAR", url: url(shopId, title, price), shop: shopId, shopId, in_stock: true });
const money = (v) => "R" + v;
// the plan items as src/planner.js makes them for a braai for 20
const T = (kind, item, match, lo, hi) => ({ item, search_query: item, match_any: match, avoid: [], price_min: lo, price_max: hi, qty: 1, per: "pack", people: 20, throwaway: kind });
const CUT = () => T("cutlery", "disposable cutlery", ["disposable cutlery", "plastic cutlery", "plastic forks", "party cutlery", "cutlery set"], 20, 80);
const CHAR = () => ({ item: "charcoal 4kg", search_query: "charcoal 4kg", match_any: ["charcoal"], avoid: [], required_attributes: [], nice_to_have: ["about 4kg"], price_min: 60, price_max: 120, qty: 5 });
const BRAAI = (n = 20) => ({ item: "braai", search_query: "kettle braai", match_any: ["braai"], avoid: [], required_attributes: [], nice_to_have: [`big enough for ${n} people`], price_min: 800, price_max: 3500, qty: 1, grill_people: n });

describe("QUALITY-1: a pick outside its shown band is not counted as inside the band", () => {
  test("charcoal R174 with a R60-R120 band: the band shown is the band used, and the count says so", () => {
    const it = CHAR(), r = W.plPick(it, FX.braai.charcoal.map((x) => row(x.title, x.price)));
    assert.equal(r.pick.title, "Burn-IT Charcoal 4kg");
    assert.equal(r.inFirstBand, false, "R174 is not inside R60-R120");
    const shown = W.plBandShown(it, r);
    assert.ok(r.pick.price >= shown[0] && r.pick.price <= shown[1], "the band shown has the pick in it: " + shown);
    assert.deepEqual(shown, r.bandFixed);
    const notes = W.plNotes(it, r, money).join(" ");
    assert.match(notes, /The price band is from the shop prices: R\d+–R180\. This pick is not inside the first band \(R60–R120\)\./);
    const xs = [{ it, res: r }, { it: CUT(), res: W.plPick(CUT(), [row("Plastic Cutlery Set 72 Pieces - Knives, Forks and Spoons", 80)]) }];
    const s = W.plStatusText(xs);
    assert.equal(s, "2 of 2 items have a good match. 1 of them is inside the first price band. For 1 item, we used a wider band from the shop prices.");
    assert.doesNotMatch(s, /inside their price band\./);
  });
  test("every pick inside its own band: the count says all; no pick: not counted", () => {
    const it = CHAR(), r = W.plPick(it, [row("Blitz Charcoal 4kg", 89)]);
    assert.equal(r.inFirstBand, true); assert.equal(r.bandFixed, null);
    assert.deepEqual(W.plBandShown(it, r), [60, 120]);
    assert.equal(W.plNotes(it, r, money).length, 0);
    assert.equal(W.plStatusText([{ it, res: r }, { it: CUT(), res: W.plPick(CUT(), []) }]), "1 of 2 items has a good match. It is inside its price band.");
  });
  test("the page uses the shared helpers (no second copy of the count)", () => {
    const js = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
    assert.ok(js.includes("plStatusText(items)") && js.includes("plNotes(it, x.res") && js.includes("plBandShown(it, res)"));
    assert.ok(!js.includes("items have a good match inside their price band"));
  });
});

describe("QUALITY-2: disposable cutlery is not a forks-only pack when a mixed set exists", () => {
  test("a mixed set inside the cap is the pick, not the forks", () => {
    const r = W.plPick(CUT(), FX.braai.cutlery.map((x) => row(x.title, x.price)));
    assert.equal(r.pick.title, "Plastic Cutlery Set 72 Pieces - Knives, Forks and Spoons");
    assert.equal(r.onlyKind, null);
    assert.equal(r.alternatives[0].title, "Plastic Forks - Pack of 50");
  });
  test("only forks exist: the forks are the pick and the page says it is only forks", () => {
    const it = CUT(), r = W.plPick(it, FX.braai.cutlery_forks_only.map((x) => row(x.title, x.price)));
    assert.equal(r.pick.title, "Plastic Forks - Pack of 50");
    assert.equal(r.onlyKind, "forks"); assert.equal(r.mixedSetFound, false);
    assert.match(W.plNotes(it, r, money).join(" "), /This pack has only forks\. We found no mixed set of knives, forks and spoons\./);
    assert.match(W.plStatusText([{ it, res: r }]), /Read the note on 1 pick before you buy\./);
  });
  test("a mixed set that costs more than the cap for each person: forks, with a true note", () => {
    const it = CUT(), r = W.plPick(it, [row("Plastic Cutlery Set 2 Pack", 25), row("Plastic Forks 50 Pack", 45)]);
    assert.equal(r.pick.title, "Plastic Forks 50 Pack");
    assert.equal(r.mixedSetFound, true);
    assert.match(W.plNotes(it, r, money).join(" "), /A mixed set of knives, forks and spoons costs more for each person\./);
  });
  test("one kind or a set, from the name only", () => {
    for (const [t, k] of [["Plastic Forks - Pack of 50", "forks"], ["Party Plastic Forks 50 Pieces", "forks"], ["Plastic Spoons 100", "spoons"], ["Plastic Knives 24", "knives"],
      ["Party Cutlery Set 48 Pieces", null], ["Disposable Cutlery Set with Forks, Knives and Spoons", null], ["Plastic Forks and Knives 48", null], ["Paper Plates 25 Pack", null]]) assert.equal(W.plCutleryOnly(t), k, t);
  });
});

describe("QUALITY-3: a braai for 20 is not a small 44 cm kettle when a bigger one exists", () => {
  test("a 57 cm kettle in the band is the pick, not the cheaper 44 cm or 37 cm", () => {
    const r = W.plPick(BRAAI(), FX.braai.braai.map((x) => row(x.title, x.price)));
    assert.equal(r.pick.title, "Kettle Braai 57cm with Lid");
    assert.equal(r.grillSmall, null);
  });
  test("only a 44 cm kettle: it is the pick, and the note says it can be small for 20 people", () => {
    const it = BRAAI(), r = W.plPick(it, FX.braai.braai_small_only.map((x) => row(x.title, x.price)));
    assert.equal(r.pick.title, "Outdoor Buddy Deluxe Charcoal Kettle Braai - 44cm");
    assert.deepEqual(r.grillSmall, { size: "44 cm", people: 20 });
    assert.equal(W.plNotes(it, r, money).join(" "), "The name says 44 cm. That can be small for 20 people. We found no bigger braai up to R5250.");
  });
  test("a bigger braai just over the band (up to 1.5 times its top): the band grows to it and the page says so", () => {
    const it = { ...BRAAI(), price_min: 500, price_max: 1000 };
    const r = W.plPick(it, [row("Kettle Braai 44cm", 890), row("Kettle Braai 57cm", 1450)]);
    assert.equal(r.pick.title, "Kettle Braai 57cm"); assert.equal(r.inFirstBand, false); assert.deepEqual(r.bandFixed, [500, 1450]);
    assert.match(W.plNotes(it, r, money).join(" "), /not inside the first band \(R500–R1000\)/);
  });
  test("no size in the name ranks after a size that is big enough, and before a small one", () => {
    assert.equal(W.plGrillSize(BRAAI(), "Kettle Braai 57cm"), 0);
    assert.equal(W.plGrillSize(BRAAI(), "Large Outdoor Charcoal Braai Grill Camping Trolley BBQ Grill & Thermometer"), 1);
    assert.equal(W.plGrillSize(BRAAI(), "Outdoor Buddy Deluxe Charcoal Kettle Braai - 44cm"), 2);
    assert.equal(W.plGrillSize({ ...BRAAI(), grill_people: undefined }, "Kettle Braai 44cm"), 0, "a small group: no size rule");
    const r = W.plPick(BRAAI(), [row("Kettle Braai 44cm", 700), row("Drum Braai", 1200)]);
    assert.equal(r.pick.title, "Drum Braai");
  });
  test("the planner marks the braai of a plan for 10 or more people (and not for 6)", async (t) => {
    const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
    const { env } = testDb(t);
    const yes = { limit: async () => ({ success: true }) };
    Object.assign(env, { RL_ASSIST: yes, RL_SEARCH: yes, OPENROUTER_API_KEY: "test-key-not-real" });
    const items = (n) => ({ facts: { people: n, owned: [], budget_level: "mid" }, items: [{ item: "braai", why: "x", search_query: "kettle braai", match_any: ["braai"], avoid: [], required_attributes: [], nice_to_have: [], price_min: 800, price_max: 3500, qty: 1, priority: 1 }] });
    const real = globalThis.fetch; let body;
    globalThis.fetch = async (input) => { const u = typeof input === "string" ? input : input.url; if (u.startsWith("https://openrouter.ai/")) return new Response(JSON.stringify({ model: "fixed:free", choices: [{ message: { content: JSON.stringify(body) } }] }), { status: 200 }); return new Response("not mocked", { status: 599 }); };
    t.after(() => { globalThis.fetch = real; });
    const ask = async (goal, n) => { body = items(n); W.asAiReset(); W.asOrReset(); W.asRlReset(); return (await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent(goal) + "&c=ZA", { headers: { "cf-connecting-ip": "203.0.113.83" } }), env, {})).json()); };
    const big = await ask("a braai for 20 quality test", 20), small = await ask("a braai for 6 quality test", 6);
    assert.equal(big.items.find((x) => x.item === "braai").grill_people, 20);
    assert.equal(small.items.find((x) => x.item === "braai").grill_people, undefined);
  });
});

describe("QUALITY-4: tent close matches exclude pet, cat, dog, kids' teepee, tarp and cover", () => {
  const search = () => {
    const rows = [];
    for (const id of ["takealot", "bash", "loot"]) for (const r of W.srchFilter(FX.tent.q, W.cmpShopById(id), FX.tent[id].map((x) => ({ ...x, url: url(id, x.title, x.price), in_stock: true })), {})) rows.push(r);
    return rows.sort(W.srchOrder);
  };
  test("2 person tents first, then real tents for 3 or 4 people as close matches, and nothing else", () => {
    const rows = search(), titles = rows.map((r) => r.title);
    const first = rows.filter((r) => !r.near && !r.rank);
    assert.equal(first.length, 9); assert.ok(first.every((r) => /\b2[- ]?person\b|\b2p\b/i.test(r.title)), first.map((r) => r.title).join(" | "));
    assert.ok(titles.indexOf("Decathlon Dome Tent 2 Person") < titles.indexOf("Portable 3-Person Camping Dome Tent - Blue"), "exact 2 person tents before the ranges");
    for (const t of ["Portable 3-Person Camping Dome Tent - Blue", "Decathlon 3-Person Tent", "4 Person Tent with Windproof Lightweight Dome Tent", "Decathlon Arpenaz 4.1 Pole Tent - 1 Bedroom, 4 Person"]) assert.ok(titles.includes(t), "a real tent stays: " + t);
    assert.equal(titles.filter((t) => /\b(pets?|cats?|dogs?|kitten|teepee|wigwam|kids|tarps?|cover)\b/i.test(t)).length, 0, titles.join(" | "));
  });
  test("with every word in the name, a pet or toy tent still shows after the tents (not a close match)", () => {
    const got = W.srchFilter("tent", W.cmpShopById("takealot"), [{ title: "Dog Tent for Pets", price: 99, url: "https://www.takealot.com/a/PLID1" }, { title: "Camping Tent 4 Person", price: 500, url: "https://www.takealot.com/b/PLID2" }], {});
    assert.deepEqual(got.map((r) => (r.rank ? "r" + r.rank + ":" : "") + r.title), ["Camping Tent 4 Person", "r2:Dog Tent for Pets"]);
  });
  test("a tarp right after the main word is a part", () => {
    assert.equal(W.srchPartOf("tent", ["tent", "tarp"], ["tent"]), true);
  });
});

describe("QUALITY-5: the law-student laptop does not rank N150 or J3455 above better laptops in the budget", () => {
  const q = FX.laptop.q, intent = W.asRules(q, "ZA");
  const cands = () => FX.laptop.takealot.map((x) => ({ ...x, was: null, currency: "ZAR", shop: "Takealot", shop_id: "takealot", url: url("takealot", x.title, x.price), fit: true, rel: 1 }));
  test("the processor tier comes from the name only", () => {
    for (const [t, n] of [["Blackview Acebook 6 15.6\" FHD Intel N150 16GB RAM 512GB SSD Windows 11 Laptop", -3], ["14.1 Inch Laptop Intel Celeron J3455 6GB RAM 256GB SSD", -3], ["Laptop Intel J4125 8GB", -3],
      ["Lenovo IdeaPad 1 Intel Celeron N4500 8GB", -3], ["HP 14 Intel Pentium Silver N5030 4GB", -3], ["Acer Aspire 3 Intel Core i3 8GB", 1], ["HP 15 Ryzen 5 16GB 512GB SSD Laptop", 2],
      ["Lenovo IdeaPad Slim 3 Intel Core i5-1235U 8GB", 2], ["ASUS Zenbook 14 Intel Core Ultra 5 16GB", 2], ["Apple MacBook Air M2 8GB 256GB", 2], ["Acer Laptop Black", 0]]) assert.equal(W.asCpuTier(t), n, t);
  });
  test("the rules' top 3 are the better chips in the budget; the entry chips come after", () => {
    const r = W.asPick(intent, cands()), top = r.top.map((x) => x.title).join(" | ");
    assert.equal(r.top.length, 3);
    assert.doesNotMatch(top, /N150|J3455|N4500/, top);
    assert.ok(r.top.every((x) => x.price <= 10000));
    const all = r.top.concat(r.rest).map((x) => x.title);
    assert.ok(all.findIndex((t) => /Core i5/.test(t)) < all.findIndex((t) => /N150/.test(t)));
    assert.ok(all.findIndex((t) => /Ryzen 5/.test(t)) < all.findIndex((t) => /J3455/.test(t)));
  });
  test("an AI answer that picks the N150 and the J3455: better laptops in the budget take their place", () => {
    const { list } = W.asAiList(intent, cands());
    const ix = (re) => list.findIndex((p) => re.test(p.title));
    const picks = [{ i: ix(/N150/), reason: null }, { i: ix(/J3455/), reason: null }, { i: ix(/Core i5/), reason: null }];
    const keep = new Set(list.map((_, i) => i));
    const out = W.asNoWeakChip(intent, list, picks, keep).map((p) => list[p.i].title);
    assert.equal(out.length, 3); assert.doesNotMatch(out.join(" | "), /N150|J3455|N4500/);
    assert.ok(out.every((t) => list.find((p) => p.title === t).price <= 10000));
  });
  test("only entry-chip laptops in the list: they stay (nothing better to show)", () => {
    const list = cands().filter((c) => W.asCpuTier(c.title) < 0);
    const picks = [{ i: 0, reason: null }];
    assert.deepEqual(W.asNoWeakChip(intent, list, picks, new Set([0, 1, 2])), picks);
  });
  test("not a laptop request: no change", () => {
    const ph = W.asRules("phone under R5000", "ZA");
    assert.equal(W.asScore(ph, { title: "Phone MediaTek Helio 4GB", price: 3000 }).s, W.asScore(ph, { title: "Phone Helio 4GB", price: 3000 }).s);
  });
});
