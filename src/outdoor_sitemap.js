// Outdoor shop index: the pure parts (no network, no D1). Used by the Worker (src/outdoor.js, build.py puts this
// file into the Worker without the word "export") and by the daily job (scripts/outdoor/index.mjs).
//
// Outdoor Warehouse and Sportsmans Warehouse ask tools not to use their search (robots.txt: Disallow /*?).
// Their product pages and their sitemap are allowed. So we do not search them: we keep a list of their product
// links from the published sitemap, and read the price from a product page (allowed) only when a search needs it.

export const OUT_SITES = [
  { id: "ow", name: "Outdoor Warehouse", base: "https://www.outdoorwarehouse.co.za", host: "outdoorwarehouse.co.za" },
  { id: "swh", name: "Sportsmans Warehouse", base: "https://www.sportsmanswarehouse.co.za", host: "sportsmanswarehouse.co.za" },
];
export const OUT_MAX_URLS = 50000;      // the sitemap protocol limit
const OUT_SLUG = /^[a-z0-9][a-z0-9-]{1,150}$/;

// Product links of a sitemap: [{ slug, lastmod }]. Only <loc> of the shop's own /product/<slug>/ pages, no query.
export function outParseSitemap(xml, base) {
  const out = [], seen = new Set();
  const root = String(base).replace(/\/+$/, "");
  const re = /<url>([\s\S]*?)<\/url>/g;
  let m;
  while ((m = re.exec(String(xml || ""))) && out.length < OUT_MAX_URLS) {
    const loc = (m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/) || [])[1];
    if (!loc || !loc.startsWith(root + "/product/")) continue;
    const slug = loc.slice(root.length + "/product/".length).replace(/\/+$/, "");
    if (!OUT_SLUG.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    const lm = (m[1].match(/<lastmod>\s*(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
    out.push({ slug, lastmod: lm });
  }
  return out;
}

// The words of a product link: "hilight-saber-300-led-2025" -> "hilight saber 300 led 2025". Only a stand-in
// for the real name until the product page was read.
export const outSlugTitle = (slug) => String(slug).replace(/-+/g, " ").trim();
// The whole words of a product link, for the indexed search (table outdoor_tok): lower case, 2 to 24 letters or digits,
// no number-only words, no filler words, each word once, at most 10 per product.
const OUT_STOP = new Set(["and", "the", "for", "with", "of", "in", "to", "by", "an"]);
export function outTokens(slug) {
  const seen = new Set();
  for (const w of String(slug).toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 2 || w.length > 24 || /^\d+$/.test(w) || OUT_STOP.has(w)) continue;
    seen.add(w);
    if (seen.size >= 10) break;
  }
  return [...seen];
}
export const outProductUrl = (base, slug) => String(base).replace(/\/+$/, "") + "/product/" + slug + "/";

// A small robots.txt check for the daily job: the group for "*" or for our token, longest rule wins, Allow wins a tie.
// (The Worker uses parseRobots/robotsAllows of src/daily.js; a test checks that both agree on the real files.)
export function outRobotsAllows(text, path, token = "DealOrDud-PriceCompare") {
  const groups = []; let cur = null, last = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === "user-agent") { if (last !== "ua" || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); last = "ua"; }
    else if ((k === "allow" || k === "disallow") && cur) { if (v) cur.rules.push([k === "allow", v]); last = "rule"; }
    else last = "other";
  }
  const t = token.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== "*" && t.includes(a)));
  const use = own.length ? own : groups.filter((g) => g.agents.includes("*"));
  let best = null;
  for (const g of use) for (const [allow, p] of g.rules) {
    const re = new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (!re.test(path)) continue;
    if (!best || p.length > best[1].length || (p.length === best[1].length && allow)) best = [allow, p];
  }
  return !best || best[0];
}
// Sitemap lines of a robots.txt
export const outRobotsSitemaps = (text) => [...String(text || "").matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((x) => x[1]);

// The price on a product page: the JSON-LD "Product" block. Returns null unless there is one real price in rand.
// { name, brand, price, in_stock }   (never a guess: no price in the block = null)
export function outProductPage(html) {
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || "")))) {
    let d; try { d = JSON.parse(m[1]); } catch { continue; }
    for (const p of Array.isArray(d) ? d : [d]) {
      if (!p || (Array.isArray(p["@type"]) ? !p["@type"].includes("Product") : p["@type"] !== "Product")) continue;
      const offers = [].concat(p.offers || []);
      const prices = offers.map((o) => (o && (o.price ?? o.lowPrice)) ).filter((x) => x !== undefined && x !== null && x !== "").map(Number);
      const cur = [...new Set(offers.map((o) => o && o.priceCurrency))];
      const high = offers.map((o) => o && o.highPrice).filter((x) => x !== undefined && x !== null).map(Number);
      const price = prices.length === 1 && Number.isFinite(prices[0]) ? prices[0] : null;
      if (!price || price <= 0 || price > 1e6 || cur.length !== 1 || cur[0] !== "ZAR") return null;
      if (high.length && high.some((h) => h !== price)) return null;       // a range: no single price
      const av = String(offers[0].availability || "");
      const name = String(p.name || "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (!name) return null;
      const brand = p.brand && (typeof p.brand === "string" ? p.brand : p.brand.name) ? String(typeof p.brand === "string" ? p.brand : p.brand.name).trim().slice(0, 60) : null;
      return { name, brand, price: Math.round(price * 100) / 100, in_stock: !/OutOfStock|SoldOut|Discontinued/i.test(av) };
    }
  }
  return null;
}
