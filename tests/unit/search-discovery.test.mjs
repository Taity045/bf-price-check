// Offline Hit@3 on mixed shop listings. Judgements are attached to fixture IDs, never inferred
// from title overlap. Prices deliberately favour the distractors. See REVIEW.md for provenance.
// From PR #73 (independent search review). AB-49 changes: the page order includes close matches (near), and
// camping is a kind of product ("outdoors" in #73), with Bash as a camping shop.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const cases = JSON.parse(readFileSync(new URL("../fixtures/search-discovery.json", import.meta.url)));
for (const { query, type, shop, matches, distractors } of cases) {
  test(`top three include ${type} for “${query}”`, () => {
    const plan = W.srchPlan(query, "ZA");
    const pool = [...distractors, ...matches].map((item, i) => {
      const listing = typeof item === "string" ? { title: item } : item;
      const source = W.cmpShopById(listing.shop || shop);
      assert.ok(plan.shops.some(s => s.id === source.id), `missing ${source.name} in the plan`);
      return { ...listing, shop: source.id, price: 100 + i, in_stock: true, url: `https://${source.hosts[0]}/product/${i}` };
    });
    const relevant = new Set(pool.slice(distractors.length).map(x => x.url));
    const rows = plan.shops.flatMap(s => W.srchFilter(query, W.cmpShopById(s.id), pool.filter(x => x.shop === s.id)));
    const top = rows.sort((a, b) => (a.rank || 0) - (b.rank || 0) || (a.near || 0) - (b.near || 0) || a.price - b.price).slice(0, 3);
    assert.ok(top.some(x => relevant.has(x.url)), JSON.stringify(top.map(x => x.title)));
  });
}

test("unrecognised names use the general marketplaces only (the #72 rule; #73 also used department stores)", () => {
  assert.deepEqual(W.srchPlan("zorbix 3000", "ZA").shops.map(s => s.id), ["takealot", "loot"]);
  for (const q of ["2 person tent", "sleeping bags", "tarp", "camping chair", "cooler box 30l"]) {
    const p = W.srchPlan(q, "ZA");
    assert.equal(p.category, "camping", q);
    // Loot is slow (Crawl-delay): fast shops first, then Loot. ow/swh: outdoor shop index.
    assert.deepEqual(p.shops.map(s => s.id), ["takealot", "bash", "ow", "swh", "loot"]);
    for (const name of ["Game", "Makro"]) {
      assert.ok(p.notSearched.some(s => s.name === name), name);
    }
  }
  assert.equal(W.srchPlan("baby sleeping bag", "ZA").category, "baby");
  assert.equal(W.srchPlan("toy tent", "ZA").category, "toys");
  assert.ok(W.srchPlan("computer", "ZA").shops.some(s => s.id === "evetech"));
});

test("capacity, colour and retailer query identity survive normalisation", () => {
  const has = (q, name) => W.srchHas(W.srchWords(q), name);
  assert.ok(has("grey tent 2 person", "Gray Dome Tent 2P"));
  assert.ok(!has("grey tent 2 person", "Blue Dome Tent 3P"));
  for (const title of ["Cooler Box 3 Litre", "Cooler Box 30 ml", "Cooler Box 300L"]) {
    assert.ok(!has("cooler box 30l", title), title);
  }
  assert.ok(!has("tent waterproof 2000mm", "Tent 2000mm"));
  // AB-49: a 3-person tent with "2 doors" is not a 2-person tent: srchHas (all words) cannot tell, the soft word can
  assert.ok(W.srchNear(["2person"], W.srchTokens("3 person tent with 2 doors")) > 0);
  assert.equal(W.srchFilter("2 person tent", W.cmpShopById("takealot"), [{ title: "3 person tent with 2 doors", price: 99, url: "https://www.takealot.com/x/PLID1" }])[0].near > 0, true);
  assert.ok(!has("2 person", "2P electrical plug"));
  assert.notEqual(W.srchCacheUrl("loot", "ZA", "case for switch"), W.srchCacheUrl("loot", "ZA", "case switch"));
});

test("a requested pet sleeping bag or tarp fitting is still eligible", () => {
  const shop = W.cmpShopById("loot");
  for (const [q, title] of [["pet sleeping bag", "Pet Sleeping Bag"], ["tarp suction cups", "Suction Cups for Tarp"]]) {
    const [it] = W.srchFilter(q, shop, [{ title, price: 99, url: "https://www.loot.co.za/product/a" }]);
    assert.equal(it?.title, title);
    assert.equal(it.rank || 0, 0);
  }
});

test("Loot's own Book type survives its adapter and gives unmarked book titles media rank", async t => {
  const shop = W.cmpShopById("loot");
  const productInfo = { fullTitle: "First Aid Kit for the Mind", type: "Book", price: "149", shareLink: { uri: "/product/a" } };
  const data = { props: { pageProps: { initialState: { searchResult: { products: [{ productInfo }] } } } } };
  t.mock.method(globalThis, "fetch", async () => new Response(`<script id="__NEXT_DATA__">${JSON.stringify(data)}</script>`));
  const list = await W.CMP_SEARCH.loot(shop, "first aid kit");
  assert.equal(list[0].isBook, true);
  // LATER-4: a search for a kind of product we know ("first aid kit"): the book is left out; a search we can't place keeps it, last
  assert.equal(W.srchFilter("first aid kit", shop, list).length, 0);
  assert.equal(W.srchFilter("kit for the mind", shop, list)[0]?.rank, 3);
  productInfo.fullTitle = "First Aid Kit Handbook (Paperback)";
  const books = await W.CMP_SEARCH.loot(shop, "first aid kit paperback");
  const [book] = W.srchFilter("first aid kit paperback", shop, books);
  assert.equal(book.title, productInfo.fullTitle);
  assert.equal(book.rank || 0, 0);
});
