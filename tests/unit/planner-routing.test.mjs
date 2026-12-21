// The search box modes and the planner's shop searches:
//   - a goal ("solo camping 2 nights", "set up a home office") goes to the planner with no pill or with Ask AI;
//     a product name or a one-product need does not; Find a product keeps the normal search;
//   - Verify a deal checks links only;
//   - the planner asks each item's general shops first and at most 2 specialist shops after, through
//     /api/plan/shop, which has its own per-shop limit (never the normal search's);
//   - an empty search where a shop failed does not go on to the AI (it would search the same shops again).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";
import { box } from "../helpers/onebox.mjs";

const page = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
const rj = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
const pp = readFileSync(new URL("../../src/plan_pick.js", import.meta.url), "utf8");
const GOAL_RE = (0, eval)(page.match(/const GOAL_RE = (\/.+\/i);\n/)[1]);
const ASK_RE = (0, eval)(page.match(/const ASK_RE = (\/.+\/i);\n/)[1]);

const GOALS = ["solo camping 2-3 nights near Hermanus, not fancy", "set up a home office under R10k", "baby nursery basics", "braai for 20 people this weekend",
  "I want to start cycling to work", "monthly groceries for a family of four on a budget", "back to school for my grade 5 son", "build a gaming PC for 1440p under R25000",
  "moving house next month, need packing stuff", "gift for a runner under R1000", "going camping this weekend", "we have a baby on the way", "what do I need for a hiking trip",
  "everything for my first flat", "setting up a nursery", "camping trip with the kids", "kit out a home gym", "birthday party for my daughter", "gift ideas for my dad",
  // PR 4: "N nights camping" in any order
  "2 nights camping", "2 nights camping near Hermanus", "3-night hiking trip", "3 night camping trip", "2-3 nights camping, not fancy", "4 days of hiking", "1 night glamping", "5 days fishing with the kids"];
// one product, a one-product need, a model or a kind of product: not a goal
const NOT = ["iphone 16", "ps5 slim", "camping chair", "camping tent", "home office desk", "running watch", "best running watch under R6000", "laptop for coding under R15000",
  "where can i buy a camping tent", "headphones for running", "gaming pc under R20000", "baby monitor", "nappies size 3", "office chair", "Case for iPhone 16", "coca cola",
  "gift card", "Charger for MacBook Air", "braai tongs", "school shoes", "bike helmet", "need a laptop", "budget laptop",
  // PR 4: a number of nights or days next to another word is not a goal
  "2 nights hotel", "2 night stay in Cape Town", "3 days delivery", "7 days battery camping lantern", "camping chair 2 pack", "hiking boots 2 days delivery"];

describe("the box: goals go to the planner", () => {
  test("goal requests match the goal rule", () => { for (const q of GOALS) assert.ok(GOAL_RE.test(q), q); });
  test("product names and one-product needs do not", () => { for (const q of NOT) assert.ok(!GOAL_RE.test(q), q); });
  test("the one box (PR 3): a goal gets the goal route, a product name or one-product need does not; a link is a link", () => {
    for (const q of GOALS) assert.equal(box.routeOf(q), "goal", q);
    for (const q of NOT) assert.notEqual(box.routeOf(q), "goal", q);
    assert.equal(box.routeOf("camping chair"), "search");
    assert.equal(box.isLink("https://www.takealot.com/x/PLID1"), true);
    assert.match(page, /if \(!isLink\(v\)\) \{ mCount\("route_" \+ routeOf\(v\)\); search\(v\); return; \}/);
    assert.match(page, /const k = kind \|\| \(wantPlan\(q\) \? "plan" : wantAsk\(q\) \? "ai" : "find"\)/);
    assert.equal((page.match(/\(!s?p\.get\("m"\) && GOAL_RE\.test\(qn?\)\)/g) || []).length, 2, "both ?q= handlers");
  });
  test("a goal that is also a need ('gift for my dad under R500') is a plan, not 3 picks of one product", () => {
    const q = "a gift for my dad who loves braaiing under R500";
    assert.ok(ASK_RE.test(q) && GOAL_RE.test(q));
  });
  test("recent searches remember a plan and open it again as a plan", () => {
    assert.match(page, /m: m === "ai" \|\| m === "plan" \? m : "find"/);
    assert.match(page, /m: x\.m === "ai" \|\| x\.m === "plan" \? x\.m : "find"/);
    assert.match(page, /P\.addRecent\(q, k, cc\)/);
    assert.match(page, /boxMode\(\); search\(r\.q, r\.m\)/, "a tap on a recent search runs it with the saved kind");
  });
});

describe("the box: no Verify mode (PR 3)", () => {
  test("a product name is a search, never a 'paste a link' error; the Verify pill and its text are gone", () => {
    assert.equal(box.routeOf("ps5 slim"), "search");
    assert.ok(!/mode === "verify"|MODE_GO|Paste a product link from a shop to verify/.test(page));
  });
});

describe("search: an empty result where a shop failed does not go on to the AI", () => {
  test("the AI fallback needs every shop to have answered", () => {
    assert.match(rj, /const failed = done\.some\(\(s\) => \["slow", "error", "busy", "blocked"\]\.includes\(results\[s\.id\]\.status\)\);/);
    assert.match(rj, /if \(empty && plan\.ai_fallback && answered && !failed && !fellBack && !opt\.noAi\)/);
  });
});

describe("planner: the shops for each item", () => {
  const ids = (xs) => xs.map((s) => s.id);
  test("general shops, then at most 2 specialists from the normal search's plan; no flyers", () => {
    const helmet = W.plShops("bike helmet", "ZA");
    assert.deepEqual(ids(helmet.general), ["takealot", "loot"]);
    assert.ok(helmet.special.length <= 2 && helmet.special.length > 0);
    const nappies = W.plShops("nappies newborn", "ZA");
    assert.ok(!ids([...nappies.general, ...nappies.special]).some((id) => /flyer|flm/.test(id)));
    assert.ok(nappies.special.length <= 2);
  });
  test("the UK has no general shop: up to 4 specialists", () => {
    const k = W.plShops("bike helmet", "GB");
    assert.equal(k.general.length, 0);
    assert.ok(k.special.length > 2 && k.special.length <= 4);
  });
  test("every plan item carries its shops", async (t) => {
    const { env } = testDb(t);
    W.asAiReset(); W.asOrReset(); W.asRlReset();
    const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
    const d = await (await worker.fetch(new Request("https://eish.veldwire.com/api/plan?q=" + encodeURIComponent("I want to start cycling to work") + "&c=ZA", { headers: { "cf-connecting-ip": "198.51.100.77" } }), env, {})).json();
    assert.ok(d.items.every((x) => x.shops && x.shops.general.length === 2 && x.shops.special.length <= 2));
  });
});

describe("planner: /api/plan/shop", () => {
  const take = (products) => ({ sections: { products: { results: products.map(([title, price], i) => ({ product_views: { core: { id: 5000 + i, title, slug: "x" }, buybox_summary: { prices: [price] }, stock_availability_summary: { is_in_stock: true } } })) } } });
  function setup(t, { planOk = true } = {}) {
    const { env } = testDb(t);
    const calls = { plan: 0, cmp: 0 };
    env.RL_PLAN_SHOP = { limit: async () => { calls.plan++; return { success: planOk }; } };
    env.RL_PLAN_SLOW = env.RL_PLAN_SHOP;
    env.RL_CMP_SHOP = { limit: async () => { calls.cmp++; return { success: true }; } };
    env.RL_CMP_IP = { limit: async () => ({ success: true }) };
    env.RL_SEARCH = env.RL_CMP_IP;
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (/\/robots\.txt$/.test(url)) return new Response("", { status: 404 });
      if (/api\.takealot\.com\/rest\/v-1-11-0\/searches\/products/.test(url)) return Response.json(take([["Adult Road Bike Helmet", 599], ["Helmet Light Mount", 99]]));
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    return { env, calls };
  }
  const get = (env, q, shop) => worker.fetch(new Request(`https://eish.veldwire.com/api/plan/shop?q=${encodeURIComponent(q)}&c=ZA&shop=${shop}`, { headers: { "cf-connecting-ip": "203.0.113.50" } }), env, {});
  test("the same answer as a search (the shop's real products, filtered), counted on the planner's own limit only", async (t) => {
    const { env, calls } = setup(t);
    const d = await (await get(env, "bike helmet", "takealot")).json();
    assert.equal(d.status, "ok");
    assert.ok(d.items.some((x) => x.title === "Adult Road Bike Helmet"));
    assert.equal(calls.plan, 1); assert.equal(calls.cmp, 0, "the normal search's per-shop limit is not used");
  });
  test("over the planner's limit: busy (the normal search still has its own)", async (t) => {
    const { env, calls } = setup(t, { planOk: false });
    assert.equal((await (await get(env, "bike helmet", "takealot")).json()).status, "busy");
    assert.equal(calls.cmp, 0);
  });
  test("only the item's shops: a computer shop for a tent, a flyer or an unknown shop is refused", async (t) => {
    const { env } = setup(t);
    assert.equal((await get(env, "2 person tent", "evetech")).status, 400);
    assert.equal((await get(env, "nappies newborn", "pnpflyer")).status, 400);
    assert.equal((await get(env, "nappies newborn", "nope")).status, 400);
  });
  test("the page asks the general shops first and the specialists only for items with no pick, through /api/plan/shop", () => {
    assert.match(rj, /\/api\/plan\/shop\?q=/);
    assert.ok(!/\/api\/search\?q=\$\{encodeURIComponent\(x\.it\.search_query\)/.test(rj), "no /api/search call per item");
    // AGENTIC: the steps are in plRun (src/plan_pick.js, shared with the page)
    assert.match(rj, /await plRun\(items, \{/);
    assert.match(pp, /if \(!\(x\.res && x\.res\.pick\)\) for \(const shop of \(x\.it\.shops \|\| \{\}\)\.special \|\| \[\]\)/);
  });
  test("a run that settles just after timeout never ends as pending in the plan-shop cache", async (t) => {
    const { env } = setup(t);
    const store = new Map();
    const realCaches = globalThis.caches;
    globalThis.caches = { default: { match: async (k) => (store.has(String(k)) ? new Response(store.get(String(k))) : undefined), put: async (k, r) => { store.set(String(k), await r.text()); } } };
    t.after(() => { if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches; });
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (/\/robots\.txt$/.test(url)) return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      if (/searches\/products/.test(url)) {
        await new Promise((r) => setTimeout(r, W.SRCH_TIMEOUT + 30));
        return Response.json(take([["Adult Road Bike Helmet", 599]]));
      }
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    const waits = [];
    const r = await worker.fetch(new Request("https://eish.veldwire.com/api/plan/shop?q=bike+helmet&c=ZA&shop=takealot", { headers: { "cf-connecting-ip": "203.0.113.51" } }), env, { waitUntil: (p) => waits.push(p) });
    assert.equal((await r.json()).status, "slow");
    await Promise.all(waits);
    const cached = JSON.parse(store.get(W.srchCacheUrl("takealot", "ZA", "bike helmet")));
    assert.notEqual(cached.status, "pending");
    assert.ok(cached.status === "ok" || cached.status === "none", cached.status);
  });
});
