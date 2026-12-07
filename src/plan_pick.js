// ---------- Shopping planner: the best real product for one item of a plan ----------
// The same code in the Worker (src/planner.js, tests) and on the page (public/result.js, built in by build.py).
// No network, no AI. Input: one plan item and the products /api/search/shop sent for its search (already in stock,
// with an exact price, on the shop's own site). A product counts only when it is the right kind of product (one of
// the item's `match_any` phrases), is not an accessory or a stray (pet, toy, book…), and has every required
// attribute. The pick is the cheapest such product inside the item's price band. Never a product of another kind.

// Text read the same way on both sides: units, sizes and people written one way.
function plNorm(s) {
  return String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[\u2010-\u2015]/g, "-").replace(/[\u2019'`]/g, "").replace(/(\d),(\d{3})\b/g, "$1$2").replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(-?\d+(?:\.\d+)?)\s*(?:\u00b0|\u00ba|deg(?:rees?)?)\s*c?\b/g, " $1degc ")
    .replace(/(\d+(?:\.\d+)?)\s*(?:"|''|\u201d|\u2033|-?\s*inch(?:es)?\b)/g, " $1in ")
    .replace(/\b(\d+(?:\.\d+)?)\s*-?\s*(?:litres?|liters?|ltrs?|lt|l)\b/g, " $1l ")
    .replace(/\b(\d+(?:\.\d+)?)\s*-?\s*(ml|mm|cm|kg|g|gb|tb|mah|w|kw|v)\b/g, " $1$2 ")
    .replace(/\b(\d{1,2})\s*-?\s*(?:persons?|people|pax|sleepers?|p)\b/g, " $1 person ")
    .replace(/\b(\d{1,2})\s*-\s*(?:man|men)\b/g, " $1 person ")
    .replace(/\b(\d{1,2})\s*-\s*(\d{1,2}) person\b/g, " $1 $2 person ")
    .replace(/\bgray\b/g, "grey").replace(/\bcharcoal grey\b/g, "grey")
    .replace(/[^a-z0-9.+ ]+/g, " ").replace(/\s+/g, " ").trim();
}
const plToks = (s) => plNorm(s).split(" ").filter(Boolean);
// One word in a list of words: the same word, or its plural or singular ("bag" = "bags", "battery" = "batteries").
function plHasWord(toks, w) {
  return toks.some((t) => t === w || (w.length >= 3 && /[a-z]$/.test(w) && (t === w + "s" || t === w + "es" || w === t + "s" || w === t + "es"
    || (/[^aeiou]y$/.test(w) && t === w.slice(0, -1) + "ies") || (/[^aeiou]y$/.test(t) && w === t.slice(0, -1) + "ies"))));
}
// Where a phrase starts in a list of words (its words one after the other; one joined word also counts:
// "cooler box" = "coolerbox"), or -1.
function plPhraseAt(toks, phrase) {
  const ws = plToks(phrase);
  if (!ws.length) return -1;
  for (let i = 0; i < toks.length; i++) {
    if (ws.every((w, k) => toks[i + k] && plHasWord([toks[i + k]], w))) return i;
    if (ws.length > 1 && plHasWord([toks[i]], ws.join(""))) return i;
  }
  return -1;
}
const PL_COLOUR = { grey: ["grey", "graphite", "charcoal", "slate"], black: ["black"], white: ["white", "ivory"], blue: ["blue", "navy"], red: ["red"], green: ["green", "olive", "khaki"],
  pink: ["pink", "rose"], purple: ["purple", "lilac", "violet"], yellow: ["yellow"], orange: ["orange"], brown: ["brown", "tan"], beige: ["beige", "cream", "sand"], silver: ["silver"], gold: ["gold"], navy: ["navy"] };
// A required attribute, read into a check. "waterproof 2000mm", "at least 20000mah", "comfort 5\u00b0C", "30l",
// "2 person", "grey", "Samsung" (words).
function plAttr(a) {
  const t = plNorm(a);
  let m;
  if ((m = t.match(/(?:waterproof|hydrostatic|hh|pu)\D*(\d{3,5})mm|(\d{3,5})mm\D*(?:waterproof|hydrostatic|hh)/))) return { kind: "wp", value: +(m[1] || m[2]), text: a };
  if ((m = t.match(/(-?\d+(?:\.\d+)?)degc/))) return { kind: "temp", value: +m[1], text: a };
  if ((m = t.match(/(\d{1,2}) person/))) return { kind: "people", value: +m[1], text: a };
  if ((m = t.match(/(?:at least|min(?:imum)?|from|over|\+)?\s*(\d+(?:\.\d+)?)(l|ml|in|gb|tb|mah|w|kw|kg|g|cm|mm|v)\b(\+)?/))) {
    const min = /at least|min|from|over|\+/.test(t) || m[2] === "mah";
    return { kind: min ? "min" : "eq", value: +m[1], unit: m[2], text: a };
  }
  const colour = Object.keys(PL_COLOUR).find((c) => t === c || t === c + " colour");
  if (colour) return { kind: "colour", value: colour, text: a };
  const words = t.split(" ").filter((w) => w.length > 1 && !/^(colour|color|in|with|and|the|a|an|of|size|must|be)$/.test(w));
  return { kind: "words", words, text: a };
}
const plNums = (toks, unit) => toks.map((x) => x.match(new RegExp("^(\\d+(?:\\.\\d+)?)" + unit + "$"))).filter(Boolean).map((m) => +m[1]);
function plAttrOk(attr, title) {
  const toks = plToks(title), a = typeof attr === "string" ? plAttr(attr) : attr;
  if (a.kind === "wp") {
    const pu = (plNorm(title).match(/\b(?:pu|hh)\s*(\d{3,5})\b/g) || []).map((x) => +x.replace(/\D/g, ""));
    const mm = /\b(waterproof|hydrostatic|hh|pu)\b/.test(plNorm(title)) ? plNums(toks, "mm").filter((n) => n >= 500) : [];
    return [...pu, ...mm].some((n) => n >= a.value);
  }
  if (a.kind === "temp") return plNums(toks, "degc").some((n) => n <= a.value);
  if (a.kind === "people") {
    const t = plNorm(title);
    return new RegExp("\\b" + a.value + " person\\b").test(t) || new RegExp("\\b" + a.value + " \\d{1,2} person\\b|\\b\\d{1,2} " + a.value + " person\\b").test(t);
  }
  if (a.kind === "eq" || a.kind === "min") {
    const ns = plNums(toks, a.unit);
    return a.kind === "min" ? ns.some((n) => n >= a.value) : ns.some((n) => Math.abs(n - a.value) <= a.value * 0.001);
  }
  if (a.kind === "colour") return PL_COLOUR[a.value].some((c) => toks.includes(c));
  return a.words.length > 0 && a.words.every((w) => plHasWord(toks, w));
}
// Strays: never the product for an item that does not name them.
const PL_STRAY = /\b(pets?|dogs?|puppy|puppies|kitty|kittens?|cat beds?|toys?|dolls?|dollhouse|miniature|books?|paperbacks?|hardcovers?|novels?|ebooks?|dvds?|stickers?|decals?|keyrings?|keychains?|replacement|spare parts?|spares|refills?|vouchers?|gift cards?|capsules?|vegicapsules|supplements?|tablets)\b/;
// Bicycle items: a "bike" product for a motorbike, a scooter or a car is another kind of product ("Bike Tail Lamp
// Chopper Style Indicators ... for Honda" is a motorbike part, not a bicycle light).
const PL_BICYCLE = /\b(bikes?|bicycles?|cycling|cycle|cyclists?|mtb|ebikes?)\b/;
const PL_MOTOR = /\b(motorbikes?|motorcycles?|motor ?cycles?|motocross|mopeds?|scooters?|choppers?|indicators?|turn signals?|hond|honda|yamaha|suzuki|kawasaki|ktm|harley|ducati|vespa|atvs?|cars?|vehicles?|trucks?|bakkies?|12v)\b/;
// Is this product the item? { ok, why }.
function plMatch(item, row) {
  if (!row || !row.title || !(row.price > 0)) return { ok: false, why: "no price" };
  if (row.from) return { ok: false, why: "price range" };
  if (row.flyer) return { ok: false, why: "in-store flyer deal" };
  const toks = plToks(row.title), itemText = plNorm([item.item, ...(item.match_any || []), item.search_query].join(" "));
  // the search's own class: 2 = accessory or part, 3 = book or media (src/search.js)
  if ((row.rank || 0) >= 2 && !item.accessory) return { ok: false, why: "accessory" };
  const phrases = (item.match_any && item.match_any.length ? item.match_any : [item.item]).filter(Boolean);
  let at = -1;
  for (const p of phrases) { const i = plPhraseAt(toks, p); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return { ok: false, why: "another kind of product" };
  // the kind is named only after "for" ("Pegs for Tent", "Cover for Office Chair"): made for it, not it
  const forAt = toks.findIndex((t) => t === "for" || t === "fits" || t === "compatible");
  if (forAt >= 0 && forAt < at && !phrases.some((p) => { const i = plPhraseAt(toks.slice(0, forAt), p); return i >= 0; })) return { ok: false, why: "made for it" };
  const motor = PL_BICYCLE.test(itemText) ? plNorm(row.title).match(PL_MOTOR) : null;
  if (motor && !new RegExp("\\b" + motor[1].replace(/s$/, "") + "s?\\b").test(itemText)) return { ok: false, why: "vehicle: " + motor[1] };
  const stray = plNorm(row.title).match(PL_STRAY);
  if (stray && !new RegExp("\\b" + stray[1].replace(/s$/, "") + "s?\\b").test(itemText)) return { ok: false, why: "stray: " + stray[1] };
  for (const w of item.avoid || []) if (w && plPhraseAt(toks, w) >= 0 && !new RegExp("\\b" + plNorm(w) + "\\b").test(itemText)) return { ok: false, why: "avoid: " + w };
  for (const a of item.required_attributes || []) if (!plAttrOk(a, row.title)) return { ok: false, why: "missing: " + a };
  return { ok: true, why: "" };
}
// LATER-2: how many to buy. A plan item for a number of people (item.people, item.per: "each" = one for each person,
// "pack" = plates, cups and similar, sold in packs) uses the pack size in the product name ("50 PCS Plastic Plates",
// "Pack of 24", "Set of 6 Mugs"): 20 people and a 50-pack = 1; 20 people and a set of 6 = 4. No pack size in the name:
// the plan's own qty. At most PL_QTY_MAX. The total on the page is the real price times this number.
const PL_QTY_MAX = 30;
function plPackN(title) {
  const t = plNorm(title);
  const m = t.match(/\b(\d{1,4}) ?(?:pcs|pc|pieces?|pack|pk|count|ct|piece set|set)\b/) || t.match(/\b(?:pack|set|box|bag) of (\d{1,4})\b/);
  const n = m ? Number(m[1]) : 0;
  return n >= 2 ? n : 0;
}
function plQty(item, row) {
  const q = Math.min(PL_QTY_MAX, Math.max(1, Math.round(Number(item && item.qty) || 1)));
  if (!row || !item || !item.per || !(item.people > 1)) return q;
  const n = plPackN(row.title);
  return n ? Math.min(PL_QTY_MAX, Math.ceil(item.people / n)) : q;
}
// The pick for one item: { pick, closest, matched, inBand, checked, qty }. pick = the cheapest right product inside the
// price band. closest = when none is inside the band, the right product nearest to it (shown as outside the band).
function plPick(item, rows) {
  const seen = new Set(), ok = [];
  for (const r of rows || []) {
    if (!r || !r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    if (plMatch(item, r).ok) ok.push(r);
  }
  ok.sort((a, b) => a.price - b.price);
  const lo = Number(item.price_min) > 0 ? Number(item.price_min) : 0, hi = Number(item.price_max) > 0 ? Number(item.price_max) : Infinity;
  const band = ok.filter((r) => r.price >= lo && r.price <= hi);
  const dist = (r) => (r.price < lo ? lo - r.price : r.price > hi ? r.price - hi : 0);
  const closest = band.length ? null : ok.slice().sort((a, b) => dist(a) - dist(b) || a.price - b.price)[0] || null;
  const pick = band[0] || null, shown = pick || closest;
  return { pick, closest, matched: ok.length, inBand: band.length, checked: seen.size, alternatives: band.slice(1, 3), qty: plQty(item, shown),
    packUnclear: !!(shown && item.per === "pack" && item.people > 1 && !plPackN(shown.title)) };
}
