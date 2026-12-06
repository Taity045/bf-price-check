// Live run of the shopping planner over 10 goals: the plan (AI with OPENROUTER_API_KEY in the environment, else
// the rules), then each item through the same steps as /api/search + /api/search/shop (srchPlan, robots.txt, the
// shop's own search with the 8 s wait, srchFilter), then plPick. Reports the items, how many got a product of the
// right kind inside the band, and the time. Loot and the slow shops (robots.txt Crawl-delay 10) get 10 s between
// requests, so this run is slower than the site.
//   node scripts/planner/run.mjs            all 10 goals     node scripts/planner/run.mjs "baby nursery basics"
import { writeFileSync } from "node:fs";
import { W } from "../../tests/helpers/load-worker.mjs";
import { testDb } from "../../tests/helpers/db.mjs";

const GOALS = [
  "solo camping 2-3 nights near Hermanus, not fancy",
  "set up a home office under R10k",
  "baby nursery basics",
  "braai for 20 people this weekend",
  "I want to start cycling to work",
  "monthly groceries for a family of four on a budget",
  "back to school for my grade 5 son",
  "build a gaming PC for 1440p under R25000",
  "moving house next month, need packing stuff",
  "gift for a runner under R1000",
];
const only = process.argv.slice(2);
const { env } = testDb({ after() {} });
if (process.env.OPENROUTER_API_KEY) env.OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const last = {};
async function paced(shop) {
  const gap = shop.id === "loot" || shop.slow ? 10000 : 1000;
  for (;;) { const t = last[shop.id] || 0, left = t + gap - Date.now(); if (left <= 0) break; await wait(left); }
  last[shop.id] = Date.now();
}
async function shopSearch(shop, q) {
  const rb = await W.cmpRobotsOk(env, shop);
  if (rb !== true) return { status: rb === false ? "robots" : "error", items: [] };
  await paced(shop);
  let timer;
  try {
    const list = await Promise.race([W.CMP_SEARCH[shop.kind](shop, W.srchShopQ(q)), new Promise((_, no) => { timer = setTimeout(() => no(new Error("slow")), W.SRCH_TIMEOUT); })]);
    const items = W.srchFilter(q, shop, list, {});
    return { status: items.length ? "ok" : "none", items };
  } catch (e) { return { status: e.message === "slow" ? "slow" : e.kind === "blocked" ? "blocked" : "error", items: [] }; } finally { clearTimeout(timer); }
}
const report = [];
for (const goal of GOALS) {
  if (only.length && !only.includes(goal)) continue;
  const t0 = Date.now();
  const plan = await W.plMake(env, goal, "ZA");
  const tPlan = Date.now() - t0;
  const tasks = [];
  const items = plan.items.map((it) => ({ it, rows: [], shops: {}, sp: W.srchPlan(it.search_query, "ZA") }));
  for (const x of items) for (const s of x.sp.shops.filter((s) => !s.flyer)) tasks.push({ x, shop: W.cmpShopById(s.id) });
  const run = async () => { while (tasks.length) { const { x, shop } = tasks.shift(); const r = await shopSearch(shop, x.it.search_query); x.shops[shop.name] = r.status; for (const i of r.items) x.rows.push({ ...i, shop: shop.name }); } };
  await Promise.all(Array.from({ length: 6 }, run));
  const out = items.map((x) => { const r = W.plPick(x.it, x.rows); const p = r.pick || r.closest; return { item: x.it.item, priority: x.it.priority, qty: x.it.qty, band: [x.it.price_min, x.it.price_max], search: x.it.search_query, required: x.it.required_attributes,
    result: r.pick ? "pick" : r.closest ? "outside band" : "no match", product: p ? { title: p.title, price: p.price, shop: p.shop, url: p.url } : null, matched: r.matched, checked: r.checked, shops: x.shops }; });
  const ms = Date.now() - t0;
  const picks = out.filter((x) => x.result === "pick");
  const total = picks.reduce((n, x) => n + x.product.price * (x.qty || 1), 0);
  report.push({ goal, source: plan.source, model: plan.model, facts: plan.facts, requirements: plan.requirements, items: out, picked: picks.length, outside: out.filter((x) => x.result === "outside band").length, total, ms_plan: tPlan, ms_total: ms });
  console.log(`\n## ${goal}\n   plan: ${plan.source} (${tPlan} ms) · ${picks.length}/${out.length} picked in band · total R${Math.round(total)} · ${(ms / 1000).toFixed(1)} s`);
  for (const x of out) console.log(`   ${x.result === "pick" ? "OK " : x.result === "outside band" ? "~  " : "-- "} ${x.item.padEnd(22)} R${x.band[0]}-${x.band[1]}  ${x.product ? `R${x.product.price} ${x.product.shop}: ${x.product.title.slice(0, 70)}` : "no product of the right kind"}  [${Object.entries(x.shops).map(([s, st]) => s + ":" + st).join(" ")}]`);
}
writeFileSync(new URL("last-run.json", import.meta.url), JSON.stringify({ ran: new Date().toISOString(), report }, null, 1) + "\n");
