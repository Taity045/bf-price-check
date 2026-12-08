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
    // BRAAI-GAPS: and one joined phrase word written as two words ("firelighters" = "Fire Lighters")
    if (ws.length === 1 && ws[0].length >= 8 && toks[i + 1] && toks[i].length >= 3 && plHasWord([toks[i] + toks[i + 1]], ws[0])) return i;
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
// ---------- AGENTIC: the item must be the main thing in the name (live check of 4a63ff9) ----------
// A word after the item's own word that names another kind of thing makes the item word a describing word:
// "Tent Night Light" is a light, "Pap Cooker" is a cooker, "Meat Tray" is a tray. Looked at in the same part of
// the name (up to " - ", ",", "(", "|", "with", "for", "and") and at most 3 words after it.
const PL_THING_AFTER = /^(lights?|lamps?|lanterns?|torch(?:es)?|spatulas?|trays?|cookers?|makers?|pots?|pans?|tongs|brush(?:es)?|cleaners?|covers?|cases?|holders?|stands?|racks?|baskets?|moulds?|molds?|cutters?|slicers?|grinders?|peelers?|graters?|dispensers?|warmers?|stickers?|decals?|keyrings?|toys?|books?|pegs?|poles?|pumps?|grills?|braais?|bbqs?|stoves?|burners?|heaters?|fans?|filters?|masks?|soaps?|toothpaste|powders?|pencils?|scrubs?|chimneys?|starters?|lighters?|thermometers?|knives|knife|boards?|hooks?|nets?|wrappers?|papers?|rolls?|tenderi[sz]ers?|mallets?|injectors?|seasonings?|rubs?|marinades?|sauces?|mats?|liners?|organi[sz]ers?|clips?|fridges?|freezers?|charcoal|briquettes?|firelighters?)$/;
// words of one kind of thing: one of them after another is not another thing ("Gas Stove ... Burner")
const PL_FAMILY = [["stove", "stoves", "burner", "burners", "cooker", "cookers"], ["light", "lights", "lamp", "lamps", "lantern", "lanterns", "torch", "torches", "headlamp"],
  ["grill", "grills", "braai", "braais", "bbq", "bbqs"], ["mat", "mats", "pad", "pads", "mattress"], ["pot", "pots", "pan", "pans"]];
// a word just before the item's word that makes another product ("Egg Cup", "Hot Plate", "Suction Cup")
const PL_THING_BEFORE = /^(egg|measuring|suction|menstrual|bra|hot|number|licen[cs]e|switch|wall|name|door|ceiling|hob|base|warming|dog|cat|pet|toy|doll|tea ?light|candle)$/;
// colour words that are also products ("charcoal"): used as a colour when another colour or "colour" is next to it
const PL_COLOURISH = /^(charcoal|graphite|slate|ash|olive|cream|mint|sand|coral|rose|gold|silver|black|grey|white|navy)$/;
const PL_COLOURWORD = /^(black|grey|white|silver|blue|red|green|navy|beige|brown|pink|gold|colou?r|colou?red|graphite|slate|charcoal|matte?|gloss)$/;
// The parts of a name where the main thing can be: the words before "with", "for", "incl." or "plus" (after them come
// the extras: "Repair Kit with Pump" is a repair kit), cut at " - ", "|", "," and "(" (a brand or a model can be first).
const plSegments = (title) => String(title || "").split(/\s(?:with|w\/|for|incl\w*\.?|including|plus)\s/i)[0].split(/\s[-\u2013\u2014|:]\s|[,(|\[\]\u3010\u3011]/).map(plToks);
// Where the item is the main thing in a part of the name: { ok, why }.
function plHead(item, title, phrases) {
  const own = new Set(plToks([item.item, ...(item.match_any || []), item.search_query].join(" ")));
  const fam = new Set(PL_FAMILY.filter((g) => g.some((w) => own.has(w))).flat());
  let why = "another kind of product";
  for (const seg of plSegments(title)) {
    // a part of the name where the item's word is a describing word once ("Meat Foam Meat Tray") is not the item
    let good = false, bad = false;
    for (const p of phrases) {
      const ws = plToks(p);
      for (let i = 0; i < seg.length; i++) {
        if (plPhraseAt(seg.slice(i), p) !== 0) continue;
        const end = i + (ws.length > 1 && plHasWord([seg[i]], ws.join("")) ? 1 : ws.length === 1 && !plHasWord([seg[i]], ws[0]) ? 2 : ws.length);
        const before = seg[i - 1] || "", next = seg[end] || "";
        if (ws.length === 1 && PL_COLOURISH.test(ws[0]) && (PL_COLOURWORD.test(next) || PL_COLOURWORD.test(before) || before === "in")) { why = "colour: " + ws[0]; bad = true; continue; }
        // BRAAI-GAPS: "No Name" is a Pick n Pay brand ("No Name Serviettes"), not a name tag
        if (before && PL_THING_BEFORE.test(before) && !own.has(before) && !(before === "name" && seg[i - 2] === "no")) { why = "another product: " + before + " " + ws.join(" "); bad = true; continue; }
        const thing = seg.slice(end, end + 3).find((w) => PL_THING_AFTER.test(w) && !own.has(w) && !fam.has(w));
        if (thing) { why = "not the main thing: " + thing; bad = true; continue; }
        good = true;
      }
    }
    if (good && !bad) return { ok: true, why: "" };
    if (bad) return { ok: false, why };
  }
  return { ok: false, why };
}
// People (AGENTIC-1): an item for a number of people (a tent: item.fit = 1 for a solo trip) takes a product for that
// many: the exact number first, then one more (a 2 person tent for one person), then a name with no number. A name
// with only other numbers ("6 Person Dome Tent" for one person) is not the item. 0 = exact, 1 = near, 2 = no number.
function plFit(item, title) {
  const n = Number(item && item.fit);
  if (!(n >= 1)) return 0;
  const t = plNorm(title), nums = [];
  for (const m of t.matchAll(/\b(\d{1,2})(?: (\d{1,2}))? person\b/g)) { nums.push(+m[1]); if (m[2]) nums.push(+m[2]); }
  if (!nums.length) return 2;
  const hi = n <= 1 ? 2 : n + 1;
  if (nums.includes(n) && nums.every((x) => x >= n && x <= hi)) return 0;
  if (nums.some((x) => x >= n && x <= hi)) return 1;
  return -1;
}
// Food (AGENTIC-4): meat, pap, drinks and similar come from a food shop (item.food_shops), never a kitchen tool.
const PL_FOOD = /\b(meat|meats|steaks?|chops?|chicken|boerewors|wors|sausages?|ribs|burgers? patties|patties|lamb|beef|pork|pap|maize meal|mielie ?meal|mealie ?meal|bread rolls|bread|buns|drinks?|cool ?drinks?|cold ?drinks?|soft ?drinks?|soda|juices?|water|beers?|ciders?|wine|snacks?|chips|crisps|biltong|droewors|salads?|coleslaw|potatoes|vegetables|veggies|fruit|sweets|chocolates?|nuts|ice|spices?|sauces?|chakalaka|relish|marinades?|cereal|milk|coffee|tea|sugar|rice|pasta|eggs|cheese|butter|formula|baby food|puree)$/;
const plIsFood = (s) => PL_FOOD.test(plNorm(s).replace(/ (?:pack|packs|box)$/, ""));
// CUTLERY: party throwaways (it.throwaway, set by src/planner.js for cups, plates, serviettes and cutlery on a party
// goal). The most each person may cost (line total / people) before the pick is "Pricey per person".
const PL_PP_CAP = { cutlery: 8, plates: 5, cups: 5, napkins: 2 };
const PL_NOT_PARTY_CUTLERY = /\b(reusable|travel|stainless)\b|\bbamboo(?: [a-z]+){0,2} sets?\b/;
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
  if (item.food && Array.isArray(item.food_shops) && row.shopId && !item.food_shops.includes(row.shopId)) return { ok: false, why: "food from a shop that is not a food shop" };
  const head = plHead(item, row.title, phrases);
  if (!head.ok) return head;
  if (plFit(item, row.title) < 0) return { ok: false, why: "people: not for " + item.fit };
  // the kind is named only after "for" ("Pegs for Tent", "Cover for Office Chair"): made for it, not it
  const forAt = toks.findIndex((t) => t === "for" || t === "fits" || t === "compatible");
  if (forAt >= 0 && forAt < at && !phrases.some((p) => { const i = plPhraseAt(toks.slice(0, forAt), p); return i >= 0; })) return { ok: false, why: "made for it" };
  const motor = PL_BICYCLE.test(itemText) ? plNorm(row.title).match(PL_MOTOR) : null;
  if (motor && !new RegExp("\\b" + motor[1].replace(/s$/, "") + "s?\\b").test(itemText)) return { ok: false, why: "vehicle: " + motor[1] };
  const stray = plNorm(row.title).match(PL_STRAY);
  if (stray && !new RegExp("\\b" + stray[1].replace(/s$/, "") + "s?\\b").test(itemText)) return { ok: false, why: "stray: " + stray[1] };
  // CUTLERY-3: disposable party cutlery is not a personal set: no reusable, travel, stainless or bamboo sets (live
  // 045fa8e: "Regent Disposable Bamboo Cutlery Set 2 Pack" R119 x10 for a braai for 20)
  if (item.throwaway === "cutlery" && /\b(disposable|plastic|party)\b/.test(itemText)) {
    const nt = plNorm(row.title).match(PL_NOT_PARTY_CUTLERY);
    if (nt) return { ok: false, why: "not party cutlery: " + nt[0] };
  }
  for (const w of item.avoid || []) if (w && plPhraseAt(toks, w) >= 0 && !new RegExp("\\b" + plNorm(w) + "\\b").test(itemText)) return { ok: false, why: "avoid: " + w };
  for (const a of item.required_attributes || []) if (!plAttrOk(a, row.title)) return { ok: false, why: "missing: " + a };
  return { ok: true, why: "" };
}
// LATER-2: how many to buy. A plan item for a number of people (item.people, item.per: "each" = one for each person,
// "pack" = plates, cups and similar, sold in packs) uses the pack size in the product name ("50 PCS Plastic Plates",
// "Pack of 24", "Set of 6 Mugs"): 20 people and a 50-pack = 1; 20 people and a set of 6 = 4. No pack size in the name:
// the plan's own qty. At most PL_QTY_MAX. The total on the page is the real price times this number.
const PL_QTY_MAX = 30;
// GAPS-2: a count is a pack size only for the product itself: not for a part of another thing ("4 Plate Burner
// Stove", "6 Piece Cutlery Organiser") and not after "for" or "with" ("Cup Holder for 2 Cups").
const PL_NOT_PACK = /\b(holders?|organi[sz]ers?|trays?|burners?|stoves?|hobs?|racks?|stands?|dispensers?|caddy|caddies|drawers?|inserts?|warmers?|cookers?|storage|cabinets?|shelf|shelves)\b/;
function plPackN(title) {
  const t = plNorm(String(title || "").split(/\s(?:for|with|fits|w\/)\s/i)[0]);
  if (PL_NOT_PACK.test(t)) return 0;
  // "6 per Pack - Pack of 3" = 18
  const per = t.match(/\b(\d{1,4}) (?:per|in a|a) (?:pack|pk|box|bag)\b/), of = t.match(/\b(?:pack|set|box|bag) of (\d{1,4})\b/);
  if (per && of) return Math.min(9999, Number(per[1]) * Number(of[1]));
  // GAPS-2: a number before the kind of thing: "10 Paper Plates", "50 Plastic Cups", "24 Forks". PACKFIX: never a
  // number with a unit or a size after it ("2 Ply Napkins", "3 Layer", "30cm"; plNorm makes "2-ply" "2 ply" and
  // keeps "500ml" as one word)
  const m = t.match(/\b(\d{1,4}) ?(?:pcs|pc|pieces?|pack|pk|count|ct|piece set|set)\b/) || per || of
    || t.match(/(?:^|\s)(\d{1,4}) (?!person\b|(?:ply|plys|layers?|mm|cm|m|kg|g|ml|l|w|v|mah|in|inch|inches|lb|oz|gsm|micron)\b)(?:[a-z]+ ){0,2}(?:plates?|cups?|tumblers?|glasses|bowls?|napkins?|serviettes?|forks?|knives|spoons?|straws?|mugs?)\b/);
  const n = m ? Number(m[1]) : 0;
  return n >= 2 ? n : 0;
}
function plQty(item, row) {
  const q = Math.min(PL_QTY_MAX, Math.max(1, Math.round(Number(item && item.qty) || 1)));
  if (!row || !item || !item.per || !(item.people > 1)) return q;
  const n = plPackN(row.title);
  return n ? Math.min(PL_QTY_MAX, Math.ceil(item.people / n)) : q;
}
// QUALITY-2: party cutlery. A pack of one kind only ("Plastic Forks - Pack of 50") is not a mixed set of knives,
// forks and spoons. It is the pick only when no mixed set fits as well (inside the cap for each person), and then
// the page says that it is only forks. "forks" | "knives" | "spoons" | null (a set, or not cutlery).
const PL_CUT_ONE = [["forks", /\bforks?\b/], ["knives", /\bknives\b|\bknife\b/], ["spoons", /\b(?:tea)?spoons?\b/]];
function plCutleryOnly(title) {
  const t = plNorm(title);
  if (/\b(cutlery|utensils?|sets?|combo|assorted|mixed)\b/.test(t)) return null;
  const k = PL_CUT_ONE.filter(([, re]) => re.test(t)).map(([w]) => w);
  return k.length === 1 ? k[0] : null;
}
// QUALITY-3: a braai for a group (item.grill_people: 10 or more people, set by src/planner.js). Only the size in the
// name counts, never a guess: "N person" in the name (N at least the group: big enough), or the size in cm (a round
// kettle braai under PL_GRILL_CM is small for 10 or more people; 57 cm is the usual full-size kettle). 0 = big
// enough by the name, 1 = no size in the name, 2 = small by the name.
const PL_GRILL_CM = 57;
function plGrillSize(item, title) {
  const n = Number(item && item.grill_people);
  if (!(n >= 10)) return 0;
  const t = plNorm(title);
  const ppl = [...t.matchAll(/\b(\d{1,2}) person\b/g)].map((m) => +m[1]);
  if (ppl.length) return Math.max(...ppl) >= n ? 0 : 2;
  const cm = plNums(plToks(title), "cm").filter((x) => x >= 25 && x <= 200);
  if (cm.length) return Math.max(...cm) >= PL_GRILL_CM ? 0 : 2;
  return 1;
}
// the size the name gives, for the note on the page ("44 cm", "6 person")
function plGrillSizeText(title) {
  const t = plNorm(title), ppl = t.match(/\b(\d{1,2}) person\b/);
  if (ppl) return ppl[1] + " person";
  const cm = plNums(plToks(title), "cm").filter((x) => x >= 25 && x <= 200);
  return cm.length ? Math.max(...cm) + " cm" : "";
}
// The pick for one item: { pick, closest, matched, inBand, checked, qty }. pick = the cheapest right product inside the
// price band. closest = when none is inside the band, the right product nearest to it (shown as outside the band).
const PL_BAND_CAP = 1.5;
function plPick(item, rows) {
  const seen = new Set(), ok = [];
  for (const r of rows || []) {
    if (!r || !r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    if (plMatch(item, r).ok) ok.push(r);
  }
  // the exact number of people first, then near, then no number (plFit); then price
  ok.sort((a, b) => plFit(item, a.title) - plFit(item, b.title) || a.price - b.price);
  let lo = Number(item.price_min) > 0 ? Number(item.price_min) : 0, hi = Number(item.price_max) > 0 ? Number(item.price_max) : Infinity, bandFixed = null;
  let band = ok.filter((r) => r.price >= lo && r.price <= hi);
  // AGENTIC-7: the AI's price band is a guess. With no right product inside it, the band grows to the real prices of
  // the right products: 3 or more: the AI band and the middle half (25% to 75%) of the real prices together (a right
  // product cheaper than the AI's guess is still a pick; a very cheap one under both is not); 1 or 2: the AI band,
  // twice as wide each way.
  if (!band.length && ok.length) {
    const ps = ok.map((r) => r.price).sort((a, b) => a - b), q = (f) => ps[Math.min(ps.length - 1, Math.max(0, Math.round(f * (ps.length - 1))))];
    // OPTIONAL-1: the band grows at most to 1.5 times the top of the AI band (R300 -> R450). Nothing inside it: no pick
    // ("No pick in budget" on the page); the closest right product is shown, not counted. Live d20ad59: chairs R100-300
    // grew to R1457.
    const cap = hi === Infinity ? Infinity : hi * PL_BAND_CAP;
    const nb0 = ps.length >= 3 ? [Math.min(lo, q(0.25)), Math.max(hi === Infinity ? 0 : hi, q(0.75))] : [lo / 2, hi === Infinity ? Infinity : hi * 2];
    const nb = [nb0[0], Math.min(nb0[1], cap)];
    const b2 = ok.filter((r) => r.price >= nb[0] && r.price <= nb[1]);
    if (b2.length) { band = b2; lo = nb[0]; hi = nb[1]; bandFixed = [Math.round(nb[0]), Math.round(nb[1])]; }
  }
  // CUTLERY-1 and 2: party throwaways for a number of people rank by the cost for each person (price x packs to buy /
  // people), not by the price of one pack. Inside the cap first (a name with a piece count, "50 Forks", first), then
  // over the cap. A pick over the cap is "Pricey per person". The band never grows past the 1.5x cap for this (CUTLERY-4).
  // QUALITY-3: a braai for a group: big enough by the name first, then no size in the name, then small. When every
  // braai in the band is small by its name and a bigger one costs at most 1.5 times the top of the band, the band
  // grows to it (the page shows the band that was used).
  const grill = Number(item.grill_people) >= 10, gsz = (r) => plGrillSize(item, r.title);
  if (grill && ok.length) {
    band.sort((a, b) => gsz(a) - gsz(b) || a.price - b.price);
    const top0 = Number(item.price_max) > 0 ? Number(item.price_max) * PL_BAND_CAP : Infinity;
    if (band.length && gsz(band[0]) === 2) {
      const big = ok.filter((r) => gsz(r) < 2 && r.price >= lo && r.price <= top0).sort((a, b) => gsz(a) - gsz(b) || a.price - b.price);
      if (big.length) { band = big; hi = Math.max(hi === Infinity ? 0 : hi, ...big.map((r) => r.price)); bandFixed = [Math.round(lo), Math.round(hi)]; }
    }
  }
  const cap = item.throwaway && Number(item.people) > 1 ? PL_PP_CAP[item.throwaway] : 0;
  const pp = (r) => (r.price * plQty(item, r)) / Number(item.people);
  // QUALITY-2: cutlery: inside the cap, a mixed set before a pack of one kind (only forks)
  const one = (r) => (item.throwaway === "cutlery" && plCutleryOnly(r.title) ? 1 : 0);
  if (cap && band.length > 1) {
    const key = (r) => { const c = pp(r), fits = c <= cap; return [fits ? 0 : 1, fits ? one(r) : 0, fits && !plPackN(r.title) ? 1 : 0, c]; };
    band = band.map((r) => ({ r, k: key(r) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || a.k[3] - b.k[3] || a.r.price - b.r.price).map((o) => o.r);
  }
  const dist = (r) => (r.price < lo ? lo - r.price : r.price > hi ? r.price - hi : 0);
  const closest = band.length ? null : ok.slice().sort((a, b) => dist(a) - dist(b) || a.price - b.price)[0] || null;
  const pick = band[0] || null, shown = pick || closest;
  // QUALITY-1: is the pick inside the item's own (first) band? A pick from a band that grew is not.
  const lo0 = Number(item.price_min) > 0 ? Number(item.price_min) : 0, hi0 = Number(item.price_max) > 0 ? Number(item.price_max) : Infinity;
  const onlyKind = pick && item.throwaway === "cutlery" ? plCutleryOnly(pick.title) : null;
  const small = pick && grill && gsz(pick) === 2;
  return { pick, closest, matched: ok.length, inBand: band.length, checked: seen.size, alternatives: band.slice(1, 3), qty: plQty(item, shown), bandFixed: pick ? bandFixed : null,
    inFirstBand: !!(pick && pick.price >= lo0 && pick.price <= hi0),
    onlyKind, mixedSetFound: !!(onlyKind && ok.some((r) => !plCutleryOnly(r.title))),
    grillSmall: small ? { size: plGrillSizeText(pick.title), people: Number(item.grill_people) } : null,
    noPickInBudget: !pick && !!closest, budgetTop: Number(item.price_max) > 0 ? Math.round(Number(item.price_max) * PL_BAND_CAP) : null,
    packUnclear: !!(shown && item.per === "pack" && item.people > 1 && !plPackN(shown.title)),
    perPerson: cap && pick ? Math.round(pp(pick) * 100) / 100 : null, perPersonCap: cap || null, priceyPerPerson: !!(cap && pick && pp(pick) > cap) };
}

// ---------- AGENTIC-6 and 8: a simpler search, the self-check and one repair ----------
// A simpler search for an item with no right product: sizes and numbers of people out ("charcoal 4kg" -> "charcoal"),
// else a pack or form word at the end out ("charcoal briquettes" -> "charcoal"), else the first describing word out
// ("kettle braai" -> "braai", "plastic cups" -> "cups"). null = nothing simpler.
const PL_FORM = /^(briquettes?|pellets?|chunks?|pieces?|packs?|sets?|kits?|bundles?|combos?|bags?|refills?|boxes|bulk|value)$/;
function plSimpler(q) {
  const ws = String(q || "").trim().split(/\s+/).filter(Boolean);
  if (ws.length < 2) return null;
  const spec = (w) => /^-?\d/.test(plNorm(w)) || /^(person|people|man|persons)$/i.test(w);
  const a = ws.filter((w) => !spec(w));
  if (a.length && a.length < ws.length) return a.join(" ");
  if (PL_FORM.test(plNorm(ws[ws.length - 1]))) return ws.slice(0, -1).join(" ");
  return ws.slice(1).join(" ");
}
// The self-check of one item after the searches: { ok, why }. A pick must still be the item (plMatch: the main thing in
// the name, people, food shop); no pick is a fail.
function plCheck(item, res) {
  const p = res && res.pick;
  if (!p) return { ok: false, why: res && res.closest ? "outside the price band" : "no right product" };
  const m = plMatch(item, p);
  return m.ok ? { ok: true, why: "" } : { ok: false, why: m.why };
}
// The total of the picks (each price times its number) and how much it is over the budget (0 = not over).
// OPTIONAL-2: an optional item (it.optional: seating for a party) is not in the total; withOptional has it too.
function plTotal(xs, budget) {
  const line = (x) => x.res.pick.price * ((x.res && x.res.qty) || x.it.qty || 1);
  const got = xs.filter((x) => x.res && x.res.pick), total = got.filter((x) => !x.it.optional).reduce((n, x) => n + line(x), 0);
  const optional = got.filter((x) => x.it.optional).reduce((n, x) => n + line(x), 0);
  return { total, optional, withOptional: total + optional, over: budget > 0 && total > budget ? Math.round(total - budget) : 0 };
}
// ---------- QUALITY-1: what the page says about the price band and the picks (the page and tests use these) ----------
// The band shown for an item is the band its pick came from: the item's own band, or the wider band from the shop
// prices (res.bandFixed). [lo, hi] or null.
function plBandShown(item, res) {
  if (res && res.pick && res.bandFixed) return res.bandFixed.slice();
  return item && (item.price_min || item.price_max) ? [Number(item.price_min) || 0, Number(item.price_max) || 0] : null;
}
// The notes above a pick, in simple words. money(v) writes a price.
function plNotes(item, res, money, x) {
  const out = [];
  if (x && x.fixedFrom && x.fixQ) out.push(`We searched again with: \u201c${x.fixQ}\u201d.`);
  if (!res || !res.pick) return out;
  if (res.bandFixed) {
    const first = item.price_min || item.price_max ? `${money(Number(item.price_min) || 0)}\u2013${money(Number(item.price_max) || 0)}` : "";
    out.push(`The price band is from the shop prices: ${money(res.bandFixed[0])}\u2013${money(res.bandFixed[1])}.` + (first && !res.inFirstBand ? ` This pick is not inside the first band (${first}).` : ""));
  }
  if (res.onlyKind) out.push(`This pack has only ${res.onlyKind}. ` + (res.mixedSetFound ? "A mixed set of knives, forks and spoons costs more for each person." : "We found no mixed set of knives, forks and spoons."));
  if (res.grillSmall) out.push(`The name says ${res.grillSmall.size}. That can be small for ${res.grillSmall.people} people. We found no bigger braai${res.budgetTop ? " up to " + money(res.budgetTop) : ""}.`);
  return out;
}
// The line at the top of a finished plan: how many items have a pick, and how many of the picks are inside their
// first band. A pick from a wider band is never counted as inside the band.
function plStatusText(xs) {
  const got = (xs || []).filter((x) => x.res && x.res.pick), n = (xs || []).length;
  const first = got.filter((x) => x.res.inFirstBand !== false).length, wider = got.length - first;
  const notes = got.filter((x) => x.res.onlyKind || x.res.grillSmall).length;
  let t = `${got.length} of ${n} item${n === 1 ? "" : "s"} ${got.length === 1 ? "has" : "have"} a good match.`;
  if (got.length) t += wider ? ` ${first === 1 ? "1 of them is" : first + " of them are"} inside the first price band. For ${wider === 1 ? "1 item" : wider + " items"}, we used a wider band from the shop prices.` : got.length === 1 ? " It is inside its price band." : " All of them are inside their price band.";
  if (notes) t += ` Read the note on ${notes === 1 ? "1 pick" : notes + " picks"} before you buy.`;
  return t;
}
// The searches for a plan, the same on the page (public/result.js) and in tests: each item's first shops, then at most
// 2 specialist shops for items with no pick, then the self-check and ONE repair search for each item that failed (a
// simpler search by the rules; only items with no simpler search go to io.fix, one AI call for the whole plan).
// A shop that answers "blocked" is respected: a 429 or 503 (come back later) is asked once more after PL_BLOCK_WAIT,
// a 403 or a second block stops all asks to that shop for this plan. Never a way around a block. Asks to one shop
// leave at least PL_SHOP_GAP between them.
// xs: [{ it, shops: [], results: {}, rows: [], res }]. io: { ask(x, shop, q), wait(ms), stop(), update(), fix(list) }.
const PL_SHOP_GAP = 1200, PL_BLOCK_WAIT = 15000, PL_BUSY_WAIT = 31000, PL_SLOW_WAIT = 7500, PL_CONC_ALL = 6;
async function plRun(xs, io) {
  const blocked = {}, gap = {}, log = { asks: 0, blocked: [], fails: [], repairs: [], ai_fix: 0 };
  const runAll = async (tasks) => {
    const worker = async () => {
      while (tasks.length) {
        if (io.stop()) return;
        const t = tasks.shift(), { x, shop, q } = t;
        if (blocked[shop.id]) { x.results[shop.id] = { status: "blocked", items: [] }; io.update(); continue; }
        // polite pacing: one ask to the same shop each PL_SHOP_GAP from this page (the live braai run sent 6 at once)
        const at = Math.max(Date.now(), gap[shop.id] || 0); gap[shop.id] = at + PL_SHOP_GAP;
        if (at > Date.now()) { await io.wait(at - Date.now()); if (io.stop()) return; }
        let r = await io.ask(x, shop, q); log.asks++;
        if (io.stop()) return;
        // "busy": our own per-shop limit for plans (food shops: 2 a minute); wait for the next minute once
        if (r && r.status === "busy" && !t.busy) { t.busy = 1; await io.wait(PL_BUSY_WAIT); if (io.stop()) return; tasks.push(t); continue; }
        if (r && r.status === "slow") { await io.wait(PL_SLOW_WAIT); if (io.stop()) return; r = (await io.ask(x, shop, q)) || r; log.asks++; }
        if (r && r.status === "blocked") {
          log.blocked.push(shop.id + (r.http ? ":" + r.http : ""));
          if ((r.http === 429 || r.http === 503) && !t.again) { t.again = 1; await io.wait(PL_BLOCK_WAIT); if (io.stop()) return; tasks.push(t); continue; }
          blocked[shop.id] = 1;
        }
        x.results[shop.id] = r && r.status ? r : { status: "error", items: [] };
        for (const it of x.results[shop.id].items || []) x.rows.push({ ...it, shop: shop.name, shopId: shop.id });
        x.res = plPick(x.it, x.rows);
        io.update();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PL_CONC_ALL, tasks.length) }, worker));
  };
  for (const x of xs) { const sh = x.it.shops || {}; x.shops = (sh.general || []).slice(); x.waitSpecial = (sh.special || []).length > 0; x.planned = true; }
  io.update();
  await runAll(xs.flatMap((x) => x.shops.map((shop) => ({ x, shop, q: x.it.search_query }))));
  if (io.stop()) return log;
  const more = [];
  for (const x of xs) {
    if (!(x.res && x.res.pick)) for (const shop of (x.it.shops || {}).special || []) { x.shops.push(shop); more.push({ x, shop, q: x.it.search_query }); }
    x.waitSpecial = false;
  }
  io.update();
  await runAll(more);
  if (io.stop()) return log;
  // self-check: each item against the goal; a fail gets one repair search
  const failed = xs.filter((x) => { const c = plCheck(x.it, x.res); x.check = c; return !c.ok; });
  for (const x of failed) log.fails.push(x.it.item + ": " + x.check.why);
  if (failed.length) {
    // BRAAI-GAPS: an item can carry its own repair words (it.fix_query: shop words that found the kind of thing)
    for (const x of failed) x.fixQ = (x.it.fix_query && plNorm(x.it.fix_query) !== plNorm(x.it.search_query) ? x.it.fix_query : null) || plSimpler(x.it.search_query);
    const askAi = failed.filter((x) => !x.fixQ);
    if (askAi.length && io.fix) {
      log.ai_fix = 1;
      const fixes = (await io.fix(askAi.map((x) => ({ item: x.it.item, search_query: x.it.search_query })))) || {};
      for (const x of askAi) { const f = fixes[x.it.item]; if (f && plNorm(f) !== plNorm(x.it.search_query)) x.fixQ = f; }
    }
    if (io.stop()) return log;
    const tasks = [];
    for (const x of failed) {
      if (!x.fixQ) continue;
      x.repairing = true; log.repairs.push(x.it.item + ": " + x.it.search_query + " -> " + x.fixQ);
      x.fixedFrom = x.it.search_query;
      // PACKFIX: the repair asks only this item's own first shops (its general shops; none: the shops it had). A
      // specialist was picked for the first words; a live "lighter" repair went to Hirsch's and was refused (400).
      const own = ((x.it.shops || {}).general || []).length ? x.it.shops.general : x.shops;
      for (const shop of own) if (!blocked[shop.id]) tasks.push({ x, shop, q: x.fixQ });
    }
    io.update();
    await runAll(tasks);
    for (const x of failed) { x.repairing = false; x.check = plCheck(x.it, x.res); }
  }
  io.update();
  return log;
}
