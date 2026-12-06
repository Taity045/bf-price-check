// Records real shop answers for the search regression set (scripts/search/queries.json) into
// tests/fixtures/search-queries.json, so tests/unit/search-queries.test.mjs runs offline on real product names.
// Each query asks the general shops (Takealot, Loot) and the first specialist shop of its plan, with the same
// search words the site sends. Loot asks for 10 s between requests (robots.txt Crawl-delay): we wait 10 s.
//   node scripts/search/record.mjs              all queries
//   node scripts/search/record.mjs "tarp" ...   only these (the others are kept)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { W } from "../../tests/helpers/load-worker.mjs";

const root = new URL("../../", import.meta.url);
const { queries } = JSON.parse(readFileSync(new URL("scripts/search/queries.json", root), "utf8"));
const outFile = new URL("tests/fixtures/search-queries.json", root);
const out = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : { recorded: null, answers: {} };
const only = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const last = {};
const keep = (c) => ({ title: c.title, brand: c.brand || null, price: c.price ?? null, url: c.url, in_stock: c.in_stock !== false, ...(c.range ? { range: true } : {}) });

for (const { q } of queries) {
  if (only.length && !only.includes(q)) continue;
  const plan = W.srchPlan(q, "ZA");
  const ids = ["takealot", "loot"];
  // one specialist (bike shop, grocer, computer shop) when the plan has one; never a slow shop twice in 10 s
  const spec = plan.shops.find((s) => !["takealot", "loot"].includes(s.id) && !s.flyer);
  if (spec) ids.push(spec.id);
  out.answers[q] = {};
  for (const id of ids) {
    const shop = W.cmpShopById(id);
    const gap = id === "loot" || shop.slow ? 10000 : 1000;
    if (last[id] && Date.now() - last[id] < gap) await wait(gap - (Date.now() - last[id]));
    last[id] = Date.now();
    try {
      const list = await W.CMP_SEARCH[shop.kind](shop, W.srchShopQ(q));
      out.answers[q][id] = list.map(keep);
      console.log(`${q} · ${id}: ${list.length}`);
    } catch (e) { out.answers[q][id] = { error: e.kind || "error" }; console.log(`${q} · ${id}: ${e.kind} ${e.message}`); }
  }
}
out.recorded = new Date().toISOString().slice(0, 10);
writeFileSync(outFile, JSON.stringify(out, null, 1) + "\n");
console.log("saved", outFile.pathname);
