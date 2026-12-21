// AB-49: search quality. Soft words (colour, size, feature) and close matches, sizes read the same way, other
// models of a line left out, parts and toys after the products, "Generic" listings, kinds of product (camping,
// braai, sport, furniture, baby before computer), the second shop search, Loot, Takealot colour links, and the
// optional AI order (free models only, behind SEARCH_RERANK). No network: shop and AI answers are mocked.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";

const tk = () => W.cmpShopById("takealot");
const L = (ts) => ts.map((t, i) => (typeof t === "string" ? { title: t, price: 100 + i * 100 } : t)).map((x, i) => ({ in_stock: true, url: "https://www.takealot.com/x/PLID" + (i + 1), ...x }));
const rows = (q, ts, shop = tk(), info) => W.srchFilter(q, shop, L(ts), info);
const titles = (q, ts) => rows(q, ts).map((r) => (r.rank ? `r${r.rank}:` : "") + (r.near ? "near:" : "") + r.title);

describe("AB-49: soft words and close matches", () => {
  test("colour, size and feature words are soft; the kind of product is core", () => {
    assert.deepEqual(W.srchSplit("grey tent"), { core: ["tent"], soft: ["grey"] });
    assert.deepEqual(W.srchSplit("waterproof 2 person tent"), { core: ["tent"], soft: ["waterproof", "2person"] });
    assert.deepEqual(W.srchSplit("cooler box 30 litres"), { core: ["cooler", "box"], soft: ["30l"] });
    assert.deepEqual(W.srchSplit("black"), { core: ["black"], soft: [] }, "a colour alone is the search");
    assert.deepEqual(W.srchSplit("iphone 16 black 128gb").core, ["iphone", "16"], "a model number stays core");
  });
  test("sizes and amounts are read the same way in a search and a name", () => {
    assert.deepEqual(W.srchUnit("30l"), { kind: "vol", n: 30000 });
    assert.deepEqual(W.srchUnit("30litres"), { kind: "vol", n: 30000 });
    assert.deepEqual(W.srchUnit("2000ml"), { kind: "vol", n: 2000 });
    assert.deepEqual(W.srchUnit("1.5kg"), { kind: "mass", n: 1500 });
    assert.equal(W.srchUnit("ps5"), null);
    // the same size written another way is read the same way in the search and in the name (srchCanon, search review)
    for (const t of ["Cooler Box 30L", "Cooler Box 30 Litre", "Cooler Box 30lt", "Cooler Box (30 Liters)"]) assert.equal(W.srchNear(["30l"], W.srchTokens(t)), 0, t);
    for (const t of ["Dome Tent 2 Person", "Dome Tent 2-Person", "Naturehike 2P Tent", "Tent for 2 People"]) assert.equal(W.srchNear(["2person"], W.srchTokens(t)), 0, t);
    // LATER-3: a range with the number ("2-3 Person", "2/4 Person") is after the exact number
    for (const t of ["2-3 Person Tent", "Pop Up Tent for 2/4 Person", "Tent for 2 to 3 people"]) assert.equal(W.srchNear(["2person"], W.srchTokens(t)), 1.5, t);
    assert.equal(W.srchNear(["2person"], W.srchTokens("Dome Tent 4 Person")), 2.5, "a bigger tent is a close match, after a range and a tent with no number");
    assert.ok(W.srchNear(["2person"], W.srchTokens("Dome Tent 3 Person")) < W.srchNear(["2person"], W.srchTokens("Dome Tent 6 Person")), "3 people are nearer to 2 than 6");
    assert.equal(W.srchNear(["30l"], W.srchTokens("Cooler Box 300L")), 1, "30L is not 300L");
  });
  test("a product without a soft word is a close match after the full matches; the nearest size first", () => {
    const got = titles("cooler box 30l", [
      { title: "Campmaster Cooler Box 60L", price: 300 }, { title: "Coleman Cooler Box 30 Litre", price: 900 },
      { title: "Cadac Cooler Box 25L", price: 200 }, { title: "Cooler Box", price: 100 }]);
    assert.deepEqual(got, ["Coleman Cooler Box 30 Litre", "near:Cadac Cooler Box 25L", "near:Campmaster Cooler Box 60L", "near:Cooler Box"]);
  });
  test("a colour: grey tents first, other tents after (not left out)", () => {
    const got = titles("grey tent", [{ title: "Dome Tent 4 Person Green", price: 900 }, { title: "Explorer Tent Grey", price: 1500 }, { title: "Tunnel Tent Gray", price: 2000 }]);
    assert.deepEqual(got, ["Explorer Tent Grey", "Tunnel Tent Gray", "near:Dome Tent 4 Person Green"]);
  });
  test("words that mean the same: a bicycle pump for 'bike pump', a pram for 'stroller'", () => {
    assert.equal(rows("bike pump", ["Mini Bicycle Pump Presta"]).length, 1);
    assert.equal(rows("baby stroller", ["Chelino Baby Pram Travel System"]).length, 1);
    assert.equal(rows("nappies size 3", ["Pampers Diapers Size 3 Value Pack"]).length, 1);
  });
  test("the page and the shop answer use the same order: rank, then close match, then price", () => {
    const a = [{ price: 5, near: 1 }, { price: 9 }, { price: 1, rank: 1 }, { price: 7 }].sort(W.srchOrder);
    assert.deepEqual(a.map((x) => x.price), [7, 9, 5, 1]);
    const page = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
    assert.match(page, /a\.tier - b\.tier \|\| \(a\.near \|\| 0\) - \(b\.near \|\| 0\) \|\| a\.price - b\.price/);
    assert.match(page, /close match/);
  });
});

describe("AB-49: other models of the same line", () => {
  test("'iphone 16' leaves out the 16 Pro and 16 Plus; 'iphone 16 pro' keeps the Pro", () => {
    const ts = ["Apple iPhone 16 128GB Black", "Apple iPhone 16 Pro 256GB", "Apple iPhone 16 Plus 128GB"];
    assert.deepEqual(rows("iphone 16", ts).map((r) => r.title), ["Apple iPhone 16 128GB Black"]);
    assert.deepEqual(rows("iphone 16 pro", ts).map((r) => r.title), ["Apple iPhone 16 Pro 256GB"]);
  });
  test("'galaxy s24' leaves out the S24 FE and S24 Ultra; 'ps5' keeps the PS5 Slim", () => {
    assert.deepEqual(rows("galaxy s24", ["Samsung Galaxy S24 FE 128GB", "Samsung Galaxy S24 Ultra", "Samsung Galaxy S24 256GB"]).map((r) => r.title), ["Samsung Galaxy S24 256GB"]);
    assert.equal(W.srchOtherModel(["ps5"], W.cmpWords("PS5 Slim Console")), false);
  });
});

describe("AB-49: parts, add-ons and toys after the products", () => {
  test("a part word right after the main word is a part", () => {
    assert.equal(W.srchPartOf("chair", W.cmpWords("Office Chair Castors 5 Pack"), ["office", "chair"]), true);
    assert.equal(W.srchPartOf("tent", W.cmpWords("Dome Tent Pegs 10 Pack"), ["dome", "tent"]), true);
    assert.equal(W.srchPartOf("tent", W.cmpWords("Campground Dome Tent 4 Person - Ideal for Camping"), ["tent"]), false);
    assert.equal(W.srchPartOf("tongs", W.cmpWords("Fire Up Braai Tongs 40cm"), ["braai", "tongs"]), false);
    assert.equal(W.srchPartOf("pegs", W.cmpWords("Tent Pegs 10 Pack"), ["tent", "pegs"]), false, "the search is for the part");
  });
  test("gas braai: braais first, lava rocks and covers after", () => {
    const got = titles("gas braai", [{ title: "Lava Rocks for Gas Braai", price: 99 }, { title: "Cadac Safari Chef Gas Braai", price: 1999 }, { title: "Gas Braai Cover Large", price: 299 }]);
    assert.deepEqual(got, ["Cadac Safari Chef Gas Braai", "r1:Gas Braai Cover Large", "r2:Lava Rocks for Gas Braai"]);
  });
  test("toys and pet products come last unless the search asks for one", () => {
    const got = titles("grey tent", [{ title: "Kids Play Tent Grey Teepee", price: 299 }, { title: "Explorer Tent Grey", price: 1500 }]);
    assert.deepEqual(got, ["Explorer Tent Grey", "r2:Kids Play Tent Grey Teepee"]);
    assert.equal(W.srchToy("tent", "Pop Up Play Tent for Kids"), true);
    assert.equal(W.srchToy("play tent", "Pop Up Play Tent for Kids"), false);
    assert.equal(W.srchToy("tent", "Kids Teepee Tent"), true);
    assert.equal(W.srchToy("hot dog roller", "Hot Dog Roller Machine"), false);
    // pets: the search review's rule (src/search.js SRCH_PET): after the products unless the search is for a pet
    const pet = titles("tent", [{ title: "Dog Tent for Pets", price: 99 }, { title: "Camping Tent 4 Person", price: 500 }]);
    assert.deepEqual(pet, ["Camping Tent 4 Person", "r2:Dog Tent for Pets"]);
    // a pet bed or pet sleeping bag is dropped for a search for a sleeping bag for people (PR #73)
    assert.deepEqual(titles("sleeping bag", [{ title: "Pet Sleeping Bag Kitty", price: 99 }, { title: "Winter Warm Cat Bed - Large Winter Sleeping Bag", price: 99.5 }, { title: "Camping Sleeping Bag 200gsm", price: 500 }]), ["Camping Sleeping Bag 200gsm"]);
    assert.equal(titles("pet sleeping bag", [{ title: "Pet Sleeping Bag Kitty", price: 99 }]).length, 1, "asked for: kept")
  });
  test("a keyword-stuffed 'Generic' listing needs the words together", () => {
    assert.equal(W.srchGenericOk(["baby", "stroller"], "Generic Black Universal 6-36M Winter Footmuff Baby Stroller Seat Liner", ""), true);
    assert.equal(W.srchGenericOk(["baby", "stroller"], "Generic Winter Baby Warm Sleeping Bag for Stroller Pushchair", ""), false);
    assert.equal(W.srchGenericOk(["baby", "stroller"], "Chelino Baby Pram", "Chelino"), true, "a real maker is not checked");
  });
});

describe("AB-49: kinds of product and the shops", () => {
  const cat = (q) => W.cmpCatOf(q);
  test("camping, braai, sport and furniture are kinds of product", () => {
    for (const q of ["grey tent", "k-way tent", "sleeping bag", "cooler box 30l", "head torch", "camping chair", "camping stove", "gas cartridge 230g"]) assert.equal(cat(q), "camping", q);
    for (const q of ["gas braai", "braai tongs", "firelighters", "charcoal 4kg", "weber kettle grill"]) assert.equal(cat(q), "braai", q);
    for (const q of ["rugby ball", "yoga mat", "dumbbells 10kg", "tennis racket"]) assert.equal(cat(q), "sport", q);
    for (const q of ["office chair", "standing desk", "bookcase"]) assert.equal(cat(q), "furniture", q);
  });
  test("baby before computer and electronics; homeware before furniture", () => {
    assert.equal(cat("baby monitor"), "baby");
    assert.equal(cat("monitor 27 inch"), "computer");
    assert.equal(cat("desk lamp"), "home");
    assert.equal(cat("fitness tracker"), "electronics");
    assert.equal(cat("exercise bike"), "sport");
  });
  test("a tent never goes to the computer shops; the outdoor shops come from their shop index; blocked ones are listed", () => {
    const p = W.srchPlan("grey tent", "ZA");
    assert.equal(p.category, "camping");
    assert.ok(!p.shops.some((s) => ["evetech", "matrix", "computermania", "firstshop", "edgars"].includes(s.id)), JSON.stringify(p.shops));
    assert.ok(p.shops.some((s) => s.id === "bash"));
    // Outdoor Warehouse and Sportsmans Warehouse: their search is disallowed, their sitemap and product pages are not
    assert.deepEqual(p.shops.filter((s) => s.index).map((s) => s.id), ["ow", "swh"]);
    assert.ok(!p.notSearched.some((x) => ["Outdoor Warehouse", "Sportsmans Warehouse"].includes(x.name)));
    assert.ok(p.notSearched.some((x) => x.name === "Decathlon" && x.why === "robots"));
    assert.ok(p.notSearched.some((x) => x.name === "Cape Union Mart" && x.why === "blocks"), "AWS WAF bot check, even on robots.txt");
    assert.ok(W.srchPlan("braai tongs", "ZA").shops.some((s) => s.id === "hirschs"));
  });
  test("a bike shop: 'gravel bike' finds bikes without the word bike in the name", () => {
    const oc = W.cmpShopById("olympiccycles");
    const list = [{ title: "Giant Revolt Advanced 2 Gravel", price: 32999, url: "https://www.olympiccycles.co.za/products/revolt", in_stock: true }];
    assert.equal(W.srchFilter("gravel bike", oc, list).length, 1);
    assert.equal(W.srchFilter("gravel bike", tk(), [{ ...list[0], url: "https://www.takealot.com/x/PLID9" }]).length, 0, "a general shop still needs every core word");
  });
});

describe("AB-49: the second shop search", () => {
  test("few full matches with soft words: the core words; none with every core word: the main word (loose)", () => {
    assert.deepEqual(W.srchMoreQ("grey tent", []), { q: "tent", loose: null });
    assert.equal(W.srchMoreQ("grey tent", [{ price: 1 }, { price: 2 }, { price: 3 }]), null, "3 full matches: no second search");
    assert.deepEqual(W.srchMoreQ("k-way tent", []), { q: "tent", loose: ["k", "way"] });
    assert.equal(W.srchMoreQ("iphone 16", []), null, "a device: no looser search");
  });
  test("loose matches show as close matches after the full matches", () => {
    const r = rows("k-way tent", [{ title: "Campground Dome Tent", price: 900 }, { title: "K-Way Explorer Tent", price: 2500 }], tk(), { loose: ["k", "way"] });
    assert.deepEqual(r.map((x) => [x.title, !!x.near]), [["K-Way Explorer Tent", false], ["Campground Dome Tent", true]]);
  });
  test("end to end: /api/search/shop asks the shop again with the core words, once", async (t) => {
    const { env } = testDb(t);
    const real = globalThis.fetch, asked = [];
    const prod = (id, title, price) => ({ product_views: { core: { id, title, brand: "Campground", slug: "t" + id }, buybox_summary: { prices: [price] }, stock_availability_summary: { is_in_stock: true } } });
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (/robots\.txt$/.test(url)) return new Response("User-agent: *\nDisallow: /cart\n", { status: 200 });
      if (/searches\/products/.test(url)) {
        const q = new URL(url).searchParams.get("qsearch"); asked.push(q);
        const res = q === "grey tent" ? [prod(1, "Kids Play Tent Grey", 299)] : [prod(2, "Explorer Dome Tent 4 Person", 1999), prod(3, "Tunnel Tent Grey 6 Person", 3499)];
        return new Response(JSON.stringify({ sections: { products: { results: res } } }), { headers: { "content-type": "application/json" } });
      }
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    const waits = [];
    const r = await worker.fetch(new Request("https://site.test/api/search/shop?q=grey+tent&c=ZA&shop=takealot", { headers: { "cf-connecting-ip": "198.51.100.77" } }), env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const d = await r.json();
    assert.deepEqual(asked, ["grey tent", "tent"]);
    assert.deepEqual(d.items.map((x) => x.title), ["Campground Tunnel Tent Grey 6 Person", "Campground Explorer Dome Tent 4 Person", "Campground Kids Play Tent Grey"]);
    assert.equal(d.items[1].near, 1); assert.equal(d.items[2].rank, 2);
  });
  test("a pending cache entry is returned as slow without starting another shop fetch", async (t) => {
    const { env } = testDb(t);
    const store = new Map();
    const realCaches = globalThis.caches;
    globalThis.caches = { default: { match: async (k) => (store.has(String(k)) ? new Response(store.get(String(k))) : undefined), put: async (k, r) => { store.set(String(k), await r.text()); } } };
    t.after(() => { if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches; });
    let searches = 0;
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (/robots\.txt$/.test(url)) return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      if (/searches\/products/.test(url)) { searches++; return new Response(JSON.stringify({ sections: { products: { results: [] } } }), { headers: { "content-type": "application/json" } }); }
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    await W.srchCachePut(W.srchCacheUrl("takealot", "ZA", "kettle"), { shop: "takealot", name: "Takealot", status: "pending", items: [], checked_at: Date.now() }, 20);
    const r = await worker.fetch(new Request("https://site.test/api/search/shop?q=kettle&c=ZA&shop=takealot", { headers: { "cf-connecting-ip": "198.51.100.13" } }), env, { waitUntil() {} });
    const d = await r.json();
    assert.equal(d.status, "slow");
    assert.equal(d.cached, true);
    assert.equal(searches, 0);
  });
  test("a run that settles just after timeout never ends as pending in the cache", async (t) => {
    const { env } = testDb(t);
    const store = new Map();
    const realCaches = globalThis.caches;
    globalThis.caches = { default: { match: async (k) => (store.has(String(k)) ? new Response(store.get(String(k))) : undefined), put: async (k, r) => { store.set(String(k), await r.text()); } } };
    t.after(() => { if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches; });
    const real = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.url;
      if (/robots\.txt$/.test(url)) return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      if (/searches\/products/.test(url)) {
        // Resolve just after SRCH_TIMEOUT so the race loses to the timeout, then fill must still win over pending.
        await new Promise((r) => setTimeout(r, W.SRCH_TIMEOUT + 30));
        return new Response(JSON.stringify({ sections: { products: { results: [{ product_views: { core: { id: 1, title: "Kettle", brand: "X", slug: "k" }, buybox_summary: { prices: [199] }, stock_availability_summary: { is_in_stock: true } } }] } } }), { headers: { "content-type": "application/json" } });
      }
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    const waits = [];
    const r = await worker.fetch(new Request("https://site.test/api/search/shop?q=kettle&c=ZA&shop=takealot", { headers: { "cf-connecting-ip": "198.51.100.14" } }), env, { waitUntil: (p) => waits.push(p) });
    assert.equal((await r.json()).status, "slow");
    await Promise.all(waits);
    const cached = JSON.parse(store.get(W.srchCacheUrl("takealot", "ZA", "kettle")));
    assert.notEqual(cached.status, "pending");
    assert.ok(cached.status === "ok" || cached.status === "none", cached.status);
  });
});

describe("AB-49: Loot and Takealot links", () => {
  test("Loot waits longer in the background and reads more products", () => {
    assert.equal(W.cmpShopById("loot").timeout, 25000);
    assert.equal(W.cmpShopById("loot").slow, true, "Loot robots Crawl-delay: use the slow-shop rate");
    const src = readFileSync(new URL("../../src/compare.js", import.meta.url), "utf8");
    assert.match(src, /timeout: shop\.timeout \|\| 15000/);
  });
  test("a Takealot link with ?colour_variant= is read from the PLID (the page with it has no price)", () => {
    const c = W.canonicalize(new URL("https://www.takealot.com/naturehike-p-series-2p-tent/PLID100208044?colour_variant=LightSlateGray"));
    assert.equal(c.kind, "takealot"); assert.equal(c.plid, "100208044");
    assert.equal(c.canon, "https://www.takealot.com/naturehike-p-series-2p-tent/PLID100208044");
    assert.equal(W.canonicalize(new URL("https://www.takealot.com/x/PLID1?size_variant=L")).kind, "generic", "a size choice still goes to the page");
  });
});

describe("AB-49: optional AI order (free models only)", () => {
  const items = [{ t: "Kids Play Tent", p: 299, s: "Takealot" }, { t: "Explorer Dome Tent", p: 1999, s: "Takealot" }, { t: "Tent Pegs 10", p: 99, s: "Loot" }, { t: "Tunnel Tent", p: 3499, s: "Bash" }];
  const post = (env, body, ip = "198.51.100.90") => worker.fetch(new Request("https://site.test/api/search/rerank", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  test("the AI answer becomes a full order; bad numbers are dropped, missing ones keep their place", () => {
    assert.deepEqual(W.srchRrOrder({ order: [2, 4, 9, 2, "x", 1] }, 4), [1, 3, 0, 2]);
    assert.equal(W.srchRrOrder({ order: [1] }, 4), null);
    assert.equal(W.srchRrOrder(null, 4), null);
  });
  test("off by default: 404, and the plan does not offer it", async (t) => {
    const { env } = testDb(t);
    assert.equal((await post(env, { q: "tent", items })).status, 404);
    const p = await (await worker.fetch(new Request("https://site.test/api/search?q=tent&c=ZA"), env, {})).json();
    assert.equal(p.rerank, undefined);
    const toml = readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8");
    assert.match(toml, /SEARCH_RERANK = "off"/);
  });
  test("on: Workers AI (no OpenRouter key) gives the order; the AI never adds a product", async (t) => {
    const { env } = testDb(t);
    W.srchRrReset(); W.asAiReset(); W.asOrReset();
    const calls = [];
    Object.assign(env, { SEARCH_RERANK: "on", AI: { run: async (model, input) => { calls.push({ model, input }); return { response: '{"order":[2,4,1,3]}' }; } } });
    const p = await (await worker.fetch(new Request("https://site.test/api/search?q=tent&c=ZA"), env, {})).json();
    assert.equal(p.rerank, true);
    const d = await (await post(env, { q: "tent", items })).json();
    assert.deepEqual(d.order, [1, 3, 0, 2]);
    assert.match(d.by, /^workers-ai:/);
    assert.equal(calls.length, 1);
    assert.match(calls[0].input.messages[1].content, /^Search: tent\nProducts:\n1\. Kids Play Tent \| 299 \| Takealot/);
  });
  test("on: OpenRouter free models first, with their own day limit inside the shared one", async (t) => {
    const { env } = testDb(t);
    W.srchRrReset(); W.asAiReset(); W.asOrReset();
    const real = globalThis.fetch; let orCalls = 0; const models = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (/openrouter\.ai/.test(url)) { orCalls++; models.push(JSON.parse(init.body).model); return new Response(JSON.stringify({ model: "google/gemma-4-26b-a4b-it:free", choices: [{ message: { content: '{"order":[4,2,1,3]}' } }] }), { headers: { "content-type": "application/json" } }); }
      return new Response("not mocked", { status: 599 });
    };
    t.after(() => { globalThis.fetch = real; });
    let ai = 0;
    Object.assign(env, { SEARCH_RERANK: "on", OPENROUTER_API_KEY: "test-key", AI: { run: async () => { ai++; return { response: '{"order":[2,1,3,4]}' }; } } });
    for (let i = 0; i < W.SRCH_RR_OR_DAILY + 2; i++) {
      const d = await (await post(env, { q: "tent " + i, items }, "198.51.100." + (100 + i))).json();
      assert.ok(d.by !== "rules", JSON.stringify(d));
    }
    assert.equal(orCalls, W.SRCH_RR_OR_DAILY, "OpenRouter: at most the search sub-limit a day");
    assert.ok(models.every((m) => /:free$|^openrouter\/free$/.test(m)), "free models only: " + models.join(","));
    assert.equal(ai, 2, "after the sub-limit: Workers AI");
  });
  test("bad requests and a bad AI answer: the rules' order", async (t) => {
    const { env } = testDb(t);
    W.srchRrReset(); W.asAiReset(); W.asOrReset();
    Object.assign(env, { SEARCH_RERANK: "on", AI: { run: async () => ({ response: "I think tent 2 is best." }) } });
    assert.equal((await post(env, { q: "tent", items: items.slice(0, 2) })).status, 400);
    const d = await (await post(env, { q: "tent", items }, "198.51.100.91")).json();
    assert.deepEqual(d.order, [0, 1, 2, 3]); assert.equal(d.by, "rules");
  });
});

// Found by the hand-check of the live AFTER run (7 Dec): wrong items in the top 3
describe("AB-49: hand-check fixes", () => {
  test("a motorcycle part is after the headlamps; a stove is after the gas canisters; a seat cushion after the chairs", () => {
    assert.deepEqual(titles("headlamp", [{ title: "LED Headlamp Rechargeable", price: 150 }, { title: "Square Halogen Headlight Headlamp for Honda Harley Motorcycle", price: 780 }]), ["LED Headlamp Rechargeable", "r2:Square Halogen Headlight Headlamp for Honda Harley Motorcycle"]);
    assert.equal(titles("motorcycle headlamp", [{ title: "Headlamp for Honda Motorcycle", price: 780 }])[0], "Headlamp for Honda Motorcycle");
    assert.deepEqual(titles("gas canister", [{ title: "Portable Single Butane Canister Gas Stove", price: 230 }, { title: "Butane Gas Canisters 220g", price: 129 }]), ["Butane Gas Canisters 220g", "r2:Portable Single Butane Canister Gas Stove"]);
    assert.ok(W.srchPartOf("chair", ["gel", "seat", "cushion", "office", "chair", "black"], ["office", "chair"]));
    assert.ok(!W.srchPartOf("bag", ["sleeping", "bag", "with", "pillow"], ["sleeping", "bag"]));
    assert.ok(!W.srchPartOf("chair", ["arm", "chair"], ["chair"]), "an arm chair is a chair");
    assert.ok(W.srchPartOf("tent", ["decathlon", "10m", "tent", "guy", "ropes", "2", "pack"], ["tent"]), "tent guy ropes");
  });
  test("a second, looser search keeps both words of toilet paper and baby formula; k-way tent may drop k-way", () => {
    const items = [{ title: "Kraft Paper Roll", price: 30 }];
    assert.equal(W.srchMoreQ("toilet paper 9 roll", items), null);
    assert.equal(W.srchMoreQ("baby formula", [{ title: "Braai Cleaner Formula", price: 100 }]), null);
    assert.equal(W.srchMoreQ("k-way tent", []).q, "tent");
  });
});
