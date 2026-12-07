// Search quality baseline (AB-48 step 1). Calls the LIVE site the way the browser does:
//   /api/search?q=&c=ZA  -> the shop list, then /api/search/shop?q=&c=ZA&shop=<id> for each shop.
// Then merges like public/result.js render(): shops in plan order, de-duplicated by url, sorted by
// (rank || 0) then price, first 30 shown. The top 3 are what the user sees first.
// The judge is rule based (queries.json: match / accessoryOrWrong) plus optional manual overrides
// (--overrides file: { "<query id>": { "<exact title>": "right|acc|wrong" } }).
//
//   node tests/search-quality/run.mjs [--site https://eish.veldwire.com] [--only id,id] [--out file.json]
//        [--overrides file.json] [--rejudge raw.json] [--delay 450] [--conc 3]
// Gentle by design: 3 shop calls at a time, a pause between calls and between queries, back off on 429/busy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const SITE = arg("site", "https://eish.veldwire.com").replace(/\/$/, "");
const DELAY = +arg("delay", 450), CONC = +arg("conc", 3), QGAP = +arg("qgap", 1500);
const ORDER = arg("order", "old");
const RERANK = arg("rerank", "off");
const FROM = arg("from") ? JSON.parse(fs.readFileSync(arg("from"), "utf8")) : null;   // "on": ask /api/search/rerank like the page (plan.rerank and low rule confidence)   // "new": the AB-49 page order (close matches, price outliers)
const ONLY = arg("only", "") ? new Set(arg("only").split(",")) : null;
const CC = "ZA", MAX_SHOWN = 30;
const queries = JSON.parse(fs.readFileSync(arg("queries", path.join(here, "queries.json")), "utf8")).filter((q) => !ONLY || ONLY.has(q.id));
const overrides = arg("overrides") ? JSON.parse(fs.readFileSync(arg("overrides"), "utf8")) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "bf-search-quality-baseline/1.0 (own-site quality test; gentle)";

async function get(p, tries = 3) {
  let last;
  for (let a = 0; a < tries; a++) {
    const t0 = Date.now();
    try {
      const r = await fetch(SITE + p, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
      const body = await r.json().catch(() => null);
      last = { http: r.status, body, ms: Date.now() - t0 };
      const busy = r.status === 429 || (body && body.status === "busy");
      if (!busy) return last;
      last.backoff = (last.backoff || 0) + 1;
    } catch (e) { last = { http: 0, body: null, err: String(e && e.message || e), ms: Date.now() - t0 }; }
    await sleep(20000 * (a + 1));   // back off: 20 s, 40 s
  }
  return last;
}

// ---- merge exactly like the page ----
function merge(plan, results, rr) {
  const seen = new Set(), items = [];
  for (const s of plan.shops || []) for (const it of ((results[s.id] || {}).items || [])) {
    const k = it.flyer ? "flyer:" + it.id : it.url;
    if (!seen.has(k)) { seen.add(k); items.push({ ...it, shop: s.name, shopId: s.id }); }
  }
  if (ORDER === "new") {   // AB-49 page order (public/result.js): close matches after, price outliers one step down
    const main = items.filter((x) => !x.rank && !x.near).map((x) => x.price).sort((a, b) => a - b);
    const mid = main.length >= 4 ? (main.length % 2 ? main[(main.length - 1) / 2] : (main[main.length / 2 - 1] + main[main.length / 2]) / 2) : 0;
    for (const it of items) it.tier = (it.rank || 0) + (!it.rank && mid && it.price < 0.3 * mid ? 1 : 0);
    items.sort((a, b) => a.tier - b.tier || (a.near || 0) - (b.near || 0) || a.price - b.price);
  } else items.sort((a, b) => (a.rank || 0) - (b.rank || 0) || a.price - b.price);
  if (rr && rr.keys) { const key = (x) => (x.flyer ? "flyer:" + x.id : x.url); const pos = new Map(rr.keys.map((k, i) => [k, i])); const top = items.filter((x) => pos.has(key(x))).sort((a, b) => pos.get(key(a)) - pos.get(key(b))); items.splice(0, items.length, ...top, ...items.filter((x) => !pos.has(key(x)))); }
  return items.slice(0, MAX_SHOWN);
}
// ---- judge ----
const re = (s) => new RegExp(s, "i");
function judge(q, it) {
  const ov = (overrides[q.id] || {})[it.title];
  if (ov) return { label: ov, by: "manual" };
  const t = String(it.title || "");
  if (q.accessoryOrWrong && re(q.accessoryOrWrong).test(t)) return { label: "acc", by: "rule" };
  if (re(q.match).test(t)) return { label: "right", by: "rule" };
  return { label: "wrong", by: "rule" };
}
function score(q, plan, results, items) {
  const shown = items.map((it) => ({ title: it.title, shop: it.shop, price: it.price, rank: it.rank ?? null, near: it.near ?? null, ...judge(q, it) }));
  const top3 = shown.slice(0, 3);
  const n = top3.length;
  const searched = (plan.shops || []).map((s) => s.id);
  const st = {}; for (const s of plan.shops || []) st[s.id] = (results[s.id] || {}).status || "missing";
  const withItems = (plan.shops || []).filter((s) => ((results[s.id] || {}).items || []).length).map((s) => s.name);
  const failed = (plan.shops || []).filter((s) => ["error", "busy", "blocked", "slow", "missing"].includes(st[s.id])).map((s) => `${s.name}:${st[s.id]}`);
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  const have = new Set((plan.shops || []).map((s) => norm(s.name)).concat((plan.shops || []).map((s) => norm(s.id))));
  const expectSearched = q.expectShops.filter((e) => [...have].some((h) => h === norm(e) || (norm(e).length > 4 && (h.includes(norm(e)) || norm(e).includes(h)) && h.length > 4)));
  const expectWithResults = q.expectShops.filter((e) => withItems.some((w) => norm(w).includes(norm(e)) || norm(e).includes(norm(w))));
  const notSearchedExpected = q.expectShops.filter((e) => (plan.notSearched || []).some((x) => norm(x.name).includes(norm(e)) || norm(e).includes(norm(x.name))));
  return {
    id: q.id, topic: q.topic, query: q.query, expectedType: q.expectedType,
    category: plan.category, device: plan.device, aiFallbackOffered: !!plan.ai_fallback,
    shopsSearched: (plan.shops || []).map((s) => s.name), shopStatus: st,
    shopsWithResults: withItems, shopsFailed: failed,
    notSearched: plan.notSearched || [],
    totalItems: items.length, noResult: items.length === 0,
    top3, n,
    top3AllRight: n > 0 && top3.every((x) => x.label === "right"),
    top3Full: n === 3 && top3.every((x) => x.label === "right"),
    top1Right: n > 0 && top3[0].label === "right",
    // the independent review's metric: at least min(2, shown) of the top 3 are right
    pass2of3: n > 0 && top3.filter((x) => x.label === "right").length >= Math.min(2, n),
    anyRightInTop10: shown.slice(0, 10).some((x) => x.label === "right"),
    accInTop3: top3.filter((x) => x.label === "acc").length,
    wrongInTop3: top3.filter((x) => x.label === "wrong").length,
    accInTop10: shown.slice(0, 10).filter((x) => x.label === "acc").length,
    wrongInTop10: shown.slice(0, 10).filter((x) => x.label === "wrong").length,
    rightTotal: shown.filter((x) => x.label === "right").length,
    expectShops: q.expectShops, expectSearched, expectWithResults, notSearchedExpected,
    attrName: q.attrName || null,
    attrInTop3: q.attr ? top3.filter((x) => re(q.attr).test(x.title)).length : null,
    top10: shown.slice(0, 10),
  };
}

const linkRow = (q, l) => ({ id: q.id, topic: q.topic, query: q.query, kind: "link", linkOk: !!(l && l.price > 0), link: l });
function summarise(all) {
  const rows = all.filter((r) => r.kind !== "link");
  const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);
  const agg = (rs) => ({
    queries: rs.length,
    top3Right: pct(rs.filter((r) => r.top3AllRight).length, rs.length),
    top3RightFull3: pct(rs.filter((r) => r.top3Full).length, rs.length),
    top1Right: pct(rs.filter((r) => r.top1Right).length, rs.length),
    pass2of3: pct(rs.filter((r) => r.pass2of3).length, rs.length),
    noResult: pct(rs.filter((r) => r.noResult).length, rs.length),
    accessorySpamTop3: pct(rs.filter((r) => r.accInTop3 > 0).length, rs.length),
    wrongItemTop3: pct(rs.filter((r) => r.wrongInTop3 > 0).length, rs.length),
    anyRightInTop10: pct(rs.filter((r) => r.anyRightInTop10).length, rs.length),
    shopCoverageSearched: pct(rs.reduce((n, r) => n + r.expectSearched.length, 0), rs.reduce((n, r) => n + r.expectShops.length, 0)),
    shopCoverageWithResults: pct(rs.reduce((n, r) => n + r.expectWithResults.length, 0), rs.reduce((n, r) => n + r.expectShops.length, 0)),
  });
  const byTopic = {};
  for (const t of [...new Set(rows.map((r) => r.topic))]) byTopic[t] = agg(rows.filter((r) => r.topic === t));
  const links = all.filter((r) => r.kind === "link").map((r) => ({ id: r.id, ok: r.linkOk, price: r.link && r.link.price, status: r.link && r.link.status }));
  const rr = rows.filter((r) => r.rerank && r.rerank.asked), ms = rr.map((r) => r.rerank.ms).filter((x) => x != null).sort((a, b) => a - b);
  const rerank = rows.some((r) => r.rerank) ? { asked: rr.length, answeredByAi: rr.filter((r) => r.rerank.by && r.rerank.by !== "rules").length, medianMs: ms.length ? ms[Math.floor((ms.length - 1) / 2)] : null, byModel: rr.reduce((m, r) => ((m[r.rerank.by || "none"] = (m[r.rerank.by || "none"] || 0) + 1), m), {}) } : null;
  return { overall: agg(rows), byTopic, links, ...(rerank ? { rerank } : {}) };
}

async function rerankStep(q, plan, results) {
      if (RERANK === "on" && plan.rerank) {   // the same trigger as public/result.js lowConf
        const its = merge(plan, results);
        const low = its.length >= 4 && (!plan.category || its.slice(0, 3).some((x) => x.tier || x.near || /^\s*generic\b/i.test(x.title)) || its.filter((x) => !x.tier && !x.near).length < 3);
        if (low) {
          const top = its.slice(0, 30), t1 = Date.now();
          let d = null, http = 0;
          try { const r = await fetch(SITE + "/api/search/rerank", { method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body: JSON.stringify({ q: plan.q, c: CC, items: top.map((x) => ({ t: x.title, p: x.price, s: x.shop })) }), signal: AbortSignal.timeout(20000) }); http = r.status; d = await r.json().catch(() => null); calls++; } catch {}
          const ms = Date.now() - t1;
          raw[q.id].rerank = { asked: true, http, ms, by: d && d.by, why: d && d.why, serverMs: d && d.ms, keys: d && d.by && d.by !== "rules" && Array.isArray(d.order) ? d.order.map((i) => top[i] && (top[i].flyer ? "flyer:" + top[i].id : top[i].url)).filter(Boolean) : null };
        } else raw[q.id].rerank = { asked: false };
      }
}
let calls = 0, raw = {};
async function main() {
  const rejudge = arg("rejudge");
  let rows = [];
  if (rejudge) {
    raw = JSON.parse(fs.readFileSync(rejudge, "utf8")).raw;
    for (const q of queries) { const r = raw[q.id]; if (!r) continue; if (r.link) { rows.push(linkRow(q, r.link)); continue; } rows.push(score(q, r.plan, r.results, merge(r.plan, r.results, r.rerank))); }
  } else {
    const started = new Date().toISOString();
    const app = arg("append");
    if (app && fs.existsSync(app)) { const old = JSON.parse(fs.readFileSync(app, "utf8")); raw = old.raw; rows = old.rows.filter((r) => !queries.some((q) => q.id === r.id)); }
    for (const q of queries) {
      if (q.kind === "link") {   // a pasted product link: does /api/check give a price?
        const cr = await get(`/api/check?url=${encodeURIComponent(q.query)}`, 1); calls++;
        const b = cr.body || {}, cur = b.current || {};
        raw[q.id] = { link: { http: cr.http, status: cur.status || b.error || null, price: cur.price ?? null, title: cur.title || null, canonical: b.canonical || null } };
        rows.push(linkRow(q, raw[q.id].link)); console.error(q.id, "link", JSON.stringify(raw[q.id].link)); await sleep(QGAP); continue;
      }
      if (FROM) {   // --from raw.json: the same plan and shop answers as an earlier run (no shop requests); only the AI order is asked
        const r0 = FROM.raw[q.id]; if (!r0 || !r0.plan) continue;
        const plan = { ...r0.plan, rerank: true }, results = r0.results;
        raw[q.id] = { plan, results };
        await rerankStep(q, plan, results); if (raw[q.id].rerank && raw[q.id].rerank.asked) calls++;
        const row = score(q, plan, results, merge(plan, results, raw[q.id].rerank)); rows.push(row);
        if (raw[q.id].rerank) row.rerank = { asked: raw[q.id].rerank.asked, by: raw[q.id].rerank.by || null, ms: raw[q.id].rerank.ms ?? null };
        console.error(`${q.id.padEnd(8)} rerank=${JSON.stringify(row.rerank)} top3=${row.top3AllRight ? "RIGHT" : "no"} | ${row.top3.map((x) => x.label[0] + ":" + x.title.slice(0, 40)).join(" | ")}`);
        if (raw[q.id].rerank && raw[q.id].rerank.asked) await sleep(QGAP);
        continue;
      }
      const pr = await get(`/api/search?q=${encodeURIComponent(q.query)}&c=${CC}`); calls++;
      if (!pr.body || pr.http !== 200 || pr.body.error) { raw[q.id] = { plan: { shops: [], notSearched: [] }, results: {}, planError: pr }; rows.push(score(q, { shops: [] }, {}, [])); console.error(q.id, "plan failed", pr.http); await sleep(QGAP); continue; }
      const plan = pr.body, results = {}, queue = [...(plan.shops || [])];
      const worker = async () => {
        while (queue.length) {
          const s = queue.shift();
          const r = await get(`/api/search/shop?q=${encodeURIComponent(plan.q)}&c=${CC}&shop=${encodeURIComponent(s.id)}`); calls++;
          const b = r.body;
          results[s.id] = b && b.status ? { ...b, _http: r.http, _ms: r.ms, _backoff: r.backoff || 0 } : { shop: s.id, name: s.name, status: "error", items: [], _http: r.http, _ms: r.ms, _err: r.err };
          await sleep(DELAY);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONC, queue.length) }, worker));
      raw[q.id] = { plan, results };
      await rerankStep(q, plan, results);
      const row = score(q, plan, results, merge(plan, results, raw[q.id].rerank)); rows.push(row);
      if (raw[q.id].rerank) row.rerank = { asked: raw[q.id].rerank.asked, by: raw[q.id].rerank.by || null, ms: raw[q.id].rerank.ms ?? null };
      console.error(`${q.id.padEnd(8)} ${q.query.padEnd(24)} shops=${(plan.shops || []).length} items=${row.totalItems} top3=${row.top3AllRight ? "RIGHT" : "no"} top1=${row.top1Right ? "R" : "-"} | ${row.top3.map((x) => x.label[0] + ":" + x.title.slice(0, 40)).join(" | ")}`);
      await sleep(QGAP);
    }
    if (arg("append")) rows = [...rows, ...[]];
    var meta = { site: SITE, started, finished: new Date().toISOString(), calls, concurrency: CONC, delayMs: DELAY, queryGapMs: QGAP };
  }
  const out = { meta: meta || { rejudgedFrom: rejudge }, summary: summarise(rows), rows, raw };
  const outFile = arg("out", `/workspace/bf-live/search-quality/baseline-${new Date().toISOString().slice(0, 10)}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.error("wrote", outFile);
  console.log(JSON.stringify(out.summary, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });
