// ---------- Search: find a product by its name at the shops we can search ----------
// Joined with worker.js and compare.js at build time (build.py), so it uses the compare shop searches.
//
// How it works
//   1. /api/search?q=&c=ZA|GB         checks the words and gives the list of shops to search (same country,
//                                     shops that sell this kind of product), plus the shops we can't search.
//   2. /api/search/shop?q=&c=&shop=   searches ONE shop with its own public site search (CMP_SEARCH), and
//                                     keeps only in-stock products whose name has every word of the search.
//      The page calls this once per shop (a few at a time), so a slow shop never blocks the fast ones.
//   3. Each shop's answer is kept for SRCH_TTL in the Cloudflare cache (Cache API: no D1 writes).
//      robots.txt is checked for every shop (cmpRobotsOk), and the shop limits of compare apply.
// Prices are the shops' own live prices. We never add or change a price.

const SRCH_MIN = 2, SRCH_MAX = 120;      // characters in a search
const SRCH_TTL = 20 * 60;                // seconds: one shop's answer for one search
const SRCH_PER_SHOP = 8;                 // products per shop in the answer
const SRCH_MAX_SHOPS = 12;               // shops per search
const SRCH_TIMEOUT = 8000;               // ms for one shop's search (AB-43: was 14 s; a slower shop still fills the cache)
const SRCH_CC = { ZA: "ZAR", GB: "GBP", UK: "GBP" };
const SRCH_VER = "v8";               // v8: a temperature is a soft word, exact number of people first, no books for a kind of product we know; v7: soft words and close matches, other models out, parts and toys after products, more kinds of product (AB-49); v2: main products before accessories; v3: one-word forms, spelling fixes (AB-43); v4: accessories after products for every search (AB-43b); v5: books and media last, small items after devices for a brand alone (AB-46); v6: sizes, people and plurals written another way, pet items and parts after the products (search review)
// When we can't tell the kind of product: the general shops (Takealot, Loot) only. The electronics, appliance and
// home shops too only when the search names a maker of devices ("samsung", "russell hobbs"): an unknown kind is
// not a computer part ("2 person tent" never goes to Evetech, Computer Mania or Matrix).
const SRCH_BROAD = ["electronics", "appliances", "home"];
function srchDeviceMaker(words) {
  if (typeof AS_BRANDS === "undefined") return false;
  return AS_BRANDS.some((b) => b.w.every((w) => words.has(w)));
}
// Words that do not need to be in a product's name.
const SRCH_SKIP = new Set(["the", "a", "an", "and", "of", "for", "with", "in", "on", "new", "buy", "cheap", "cheapest", "best", "price", "deal", "deals", "sale", "online", "sa", "uk"]);

// A link (https://…, or a domain with a path such as takealot.com/…) or a product name?
function srchIsLink(v) {
  const s = String(v || "").trim();
  if (!s) return false;
  if (/https?:\/\/\S+/i.test(s)) return true;
  if (/^(www\.)?[\w-]+(\.[\w-]+)+\/\S*/i.test(s)) return true;
  // one word with a domain ending: "takealot.com", "www.loot.co.za"
  return !/\s/.test(s) && /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|co\.za|za|co\.uk|uk|net|org|eu|de|fr|nl|ie|io|shop|store|to|co)$/i.test(s);
}

// The search words, cleaned: { q } or { error }.
function srchClean(raw) {
  const q = String(raw == null ? "" : raw).normalize("NFC").replace(/[\u0000-\u001f\u007f<>{}\\`]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return { error: "Type a product name or paste a product link." };
  if (srchIsLink(q)) return { error: "That is a link. Paste it to check its price." };
  if (q.length < SRCH_MIN) return { error: `Type at least ${SRCH_MIN} letters or numbers.` };
  if (q.length > SRCH_MAX) return { error: `Use ${SRCH_MAX} characters or fewer.` };
  if (!/[\p{L}\p{N}]/u.test(q)) return { error: "Type a product name with letters or numbers." };
  if (!srchWords(q).length) return { error: "Type a product name, for example PS5 Slim." };
  return { q };
}
// AB-43: a search with no product found goes on to the AI Shopping Assistant (once), except a bare number,
// barcode or product code ("6001234567890", "SM-S928B", "KLF03CREU"): the AI can't do more with those.
function srchAiOk(q) {
  const s = String(q || "").trim();
  if (!s || srchIsLink(s)) return false;
  if (/^[\d\s.,\-\/#]+$/.test(s)) return false;
  // one word of letters and numbers with 3 or more numbers, or letters and numbers mixed more than once ("MQD83ZM/A")
  if (!/\s/.test(s) && s.length >= 6 && /^[a-z0-9][a-z0-9\-_.\/]*$/i.test(s)) {
    const runs = s.replace(/[^a-z0-9]/gi, "").match(/[a-z]+|\d+/gi) || [];
    if ((s.match(/\d/g) || []).length >= 3 || runs.length >= 3) return false;
  }
  if (gdTriage(s)) return false;
  return true;
}
// The visitor's country from Cloudflare (request.cf.country), for a search with no country: the UK or South Africa.
const srchVisitorCc = (req) => (req && req.cf && req.cf.country === "GB" ? "GB" : "ZA");
const srchCountry = (c) => { const k = String(c || "ZA").toUpperCase(); return SRCH_CC[k] ? (k === "UK" ? "GB" : k) : null; };
// AB-41: everyday short names. A search and a product name are both read with the name the shops use, so
// "coke" finds "Coca-Cola", "redbull" finds "Red Bull", "air pods" finds "AirPods" (and the other way).
// ("PlayStation 5" = "ps5" is in cmpNorm.) Words only: "coke" in "Coca-Cola" itself is not changed.
const SRCH_ALIAS = [
  [/\bcoca[\s-]*cola\b|\bcokes?\b/g, "coca cola"],
  [/\bred[\s-]*bulls?\b/g, "red bull"],
  [/\bair[\s-]+pods\b/g, "airpods"],
  [/(?<!\b(?:can|could|should|do|will|would|may|shall|did)\s)\bi[\s-]+phones?\b/g, "iphone"],
  [/\bi[\s-]+pads?\b/g, "ipad"],
  [/\bmac[\s-]+books?\b/g, "macbook"],
  [/\bplay[\s-]*station[\s-]*5\b/g, "ps5"],
];
// AB-43: words written as one word or as two ("airfryer" = "air fryer", "smart watch" = "smartwatch"). A search
// and a product name are both read as one word, so each finds the other. [pattern, one word, words for the shop]
const SRCH_COMPOUND = [
  [/\bair[\s-]*fryers?\b/g, "airfryer", "air fryer"],
  [/\bsmart[\s-]*watch(?:es)?\b/g, "smartwatch", "smartwatch"],
  [/\bsmart[\s-]*phones?\b/g, "smartphone", "smartphone"],
  [/\bpower[\s-]*banks?\b/g, "powerbank", "power bank"],
  [/\bhair[\s-]*dr[yi]ers?\b/g, "hairdryer", "hair dryer"],
  [/\bhead[\s-]*sets?\b/g, "headset", "headset"],
  [/\bhead[\s-]*phones?\b/g, "headphones", "headphones"],
  [/\bear[\s-]*buds?\b/g, "earbuds", "earbuds"],
  [/\bear[\s-]*phones?\b/g, "earphones", "earphones"],
  [/\bsound[\s-]*bars?\b/g, "soundbar", "soundbar"],
  [/\bdish[\s-]*washers?\b/g, "dishwasher", "dishwasher"],
  [/\bplay[\s-]*station\b/g, "playstation", "playstation"],
  [/\blap[\s-]+tops?\b/g, "laptop", "laptop"],
  [/\bweb[\s-]*cams?\b/g, "webcam", "webcam"],
  [/\btooth[\s-]*brush(?:es)?\b/g, "toothbrush", "toothbrush"],
  [/\bmicro[\s-]+waves?\b/g, "microwave", "microwave"],
  [/\bfoot[\s-]*balls?\b/g, "football", "football"],
  [/\bback[\s-]*packs?\b/g, "backpack", "backpack"],
  [/\bskate[\s-]*boards?\b/g, "skateboard", "skateboard"],
  [/\btread[\s-]*mills?\b/g, "treadmill", "treadmill"],
];
function srchAlias(s) {
  let t = String(s == null ? "" : s).toLowerCase().replace(/[\u2010-\u2015]/g, "-");
  for (const [re, to] of SRCH_ALIAS) t = t.replace(re, to);
  for (const [re, one] of SRCH_COMPOUND) t = t.replace(re, one);
  return t;
}
// ---------- AB-43: small spelling mistakes in a search ----------
// A search word of 5 or more letters that is not a known word, and is one letter away (one letter more, less,
// changed, or two letters in the wrong order) from exactly one known word, is read as that word:
// "samsng" -> "samsung", "iphne" -> "iphone", "garmn" -> "garmin", "hisnse" -> "hisense", "frige" -> "fridge".
// Known words are never changed ("cable" stays "cable", not "table"). Only the search is changed, never a product name.
const SRCH_KNOWN = new Set(("samsung apple iphone ipad macbook airpods imac garmin hisense philips panasonic lenovo huawei xiaomi "
  + "nokia motorola google pixel nintendo switch xbox playstation dyson bosch siemens whirlpool kelvinator smeg russell hobbs kenwood "
  + "breville delonghi nespresso krups tefal sunbeam salton logitech razer corsair steelseries hyperx asus acer dell lenovo "
  + "hewlett packard canon nikon fujifilm gopro bose sennheiser beats marshall sonos skullcandy fitbit amazfit polar coros suunto "
  + "forerunner fenix venu vivoactive instinct realme honor tecno infinix alcatel nothing toshiba sharp microsoft surface "
  + "kindle amazon chromecast roku lego barbie mattel hasbro adidas puma reebok asics salomon brooks saucony converse skechers "
  + "crocs levis weber cadac makita dewalt ryobi stanley karcher hoover morphy richards ninja instant cuisinart nutribullet "
  + "oneplus galaxy redmi seagate sandisk kingston crucial intel ryzen radeon nvidia geforce epson brother netgear linksys "
  + "anker baseus ugreen volkano defy telefunken skyworth sinotec jameson johnnie walker heineken castle hennessy "
  + "phone phones smartphone cellphone tablet tablets laptop laptops notebook computer desktop monitor monitors keyboard mouse "
  + "router printer speaker speakers soundbar headphones headset earbuds earphones charger chargers cable cables adapter battery "
  + "batteries camera cameras drone console consoles controller watch watches smartwatch tracker television screen projector "
  + "fridge fridges freezer refrigerator kettle kettles toaster microwave stove blender mixer juicer airfryer fryer fryers vacuum "
  + "cleaner washing machine washer dryer tumble dishwasher heater aircon steamer coffee espresso grinder shaver trimmer clipper "
  + "clippers toothbrush hairdryer straightener curler purifier humidifier dehumidifier mattress pillow pillows duvet towel towels "
  + "bedding couch chair chairs table tables desk curtain curtains cooker frying knife knives cutlery glass glasses braai grill "
  + "cooler bicycle helmet scooter skateboard treadmill dumbbell dumbbells weights tent tents sleeping camping backpack luggage "
  + "suitcase handbag wallet shoes sneaker sneakers trainer trainers boots sandals slippers jacket hoodie shirt shirts tshirt jeans "
  + "dress shorts short socks perfume cologne fragrance lipstick mascara shampoo conditioner sunscreen moisturiser serum diapers "
  + "nappies stroller formula puzzle games gaming books novel guitar piano drums ukulele microphone tripod lenses memory storage "
  + "drive flash graphics processor motherboard powerbank solar inverter generator torch flashlight bulbs extension plug socket "
  + "smart wireless bluetooth portable electric cordless digital analog stainless steel black white silver large small ultra "
  + "lite slim edition series model version running fitness sport sports outdoor indoor kitchen bathroom bedroom garden office "
  + "school children unisex water bottle flask house match stand stands cover covers cases charging station hdmi gold green "
  + "brown purple orange yellow pink beige grey gray cream sleep power plate plates bowls bowl spoon spoons boxes paper "
  + "bread butter cheese chicken coca cola juice drinks energy chips chocolate biscuits cereal sugar flour pasta sauce "
  + "infant toddler womens girls ladies baby kids cycling bikes ebike mountain gravel tyres tubes pedals saddle "
  + "light lights lamp lamps clock clocks frame frames mirror mirrors brush brushes razor razors blade blades oven ovens "
  + "charge sync cooking baking travel music video photo gift gifts party "
  + "airtag homepod echo ereader reader print prints inkjet laser toner office chair gamer racing wheel wheels pro max plus mini").split(" ").filter(Boolean));
// One letter away: one letter more, less or changed, or two letters next to each other in the wrong order.
function srchEd1(a, b) {
  if (a === b) return false;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0; while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
// Search review: everyday words are never "fixed" into a product word ("start cycling" stayed "smart cycling").
const SRCH_PLAIN = new Set(("start started starting stuff thing things going weekend weekends trip trips people person party parties their there "
  + "where which about after again before every everything something anything house home family friend friends "
  + "first second third little great small large month months night nights summer winter spring autumn holiday "
  + "christmas birthday wedding school student students would could should while still never always other others "
  + "start beach sport sports place point quick quiet heavy light lights clean fresh dried frozen plain sweet").split(" "));
// Everyday English words one letter away from a known word ("swaddle" -> "saddle", "right" -> "light", "place" ->
// "plate", "while" -> "white"): never "fixed". Made by scripts/spelling/common_words.py from a word-frequency list
// (common words only, so real typos like "samsng" are still fixed); run it again after a change to SRCH_KNOWN.
const SRCH_COMMON = new Set(("adapted aight airbag alight alton ample ander anger apply archer arden armin asher asleep aversion ayres "
  + "backing bakes ballet banker banking barge baring barking barrie bashing basics basing basking batches batter "
  + "batters battle beads beaks beams bears beast beasts beater beets bellow belts bender bending bests better "
  + "betts bidding bight biker bikers biking bites bitter bladed blake blame blames blank blaze blazes bleep "
  + "blended blige blight blocks blown blunder blush blushes bodes boils bolts boner bones booker booking boost "
  + "boosts booth booths booty bores bosco bother bouts bowel bower boxed boxer boxers bracing brainer braking "
  + "brash brats brawn break breed breen bridge bridges brill broad brooke brookes brooms brothel brows brushed "
  + "budding bulls bumble busch bushes buster butler butted buttery cafes cages cakes calle camps canes cannon "
  + "canoe canton canyon caper capes capping cares carle caron casas cased casey cashing casks caste castes "
  + "castile casts catches cater cates cattle causes caves ceases cents certain chaim chain chains change changer "
  + "changers changing chaps charged charing charmer charming chars charter charters charting chases cheater "
  + "cheesy chimps chins chipper chock choir choirs choker choking chops clair clamping clamps clapper clash class "
  + "classes cleaned cleanser clearer cleaver cleese click clicks clipped clips cloak cloaks clover coach coaster "
  + "cocker cocking cocos coder coders coffey coking comer comers commuter computed computes conch conditioned "
  + "conor consoled controlled converge cooked cooks cooled cooley cooling coors cords cores corker corks corps "
  + "corso cough coven covert covet covey cracker cramping creak croker crone crooks crops cross crouch crown "
  + "crows crush crushes crying cubes cunning curled curley curtail curtin cutler cutter dalton dames damping "
  + "darden dashing dealt deans dents derive dikes dobbs docket docks donor dover dowel dowels dread dream dregs "
  + "drier drill drown drugs drunks drying dunning duress dwyer eames eases ebooks edson eight elvis emory enfant "
  + "epsom esports evens facing faking famer feats felix fellow fight fights fixer flame flames flank flesh fleur "
  + "flight flights flipper flock flocks floor flush flyer flyers flying foodie fountain foxes foyer framed "
  + "framers frazer freer freezes fringe fringes frome frown fumble gales gaping garvin gasses gates gating gavel "
  + "gazes gazing gents gills girly glade glades glaser glock gloss glosses gomes goodie googly gower gracing "
  + "grander grange grass grasses graves greed greek greer greet grindr grown gunning gutter hairs hamer harden "
  + "hashing hasta hatches healer heated heather heats heels heights helmed helmer helmut helter hester hideo "
  + "hikes hobbes hobby hodor honour hooking hooks hooper hooves horse hovers howls humble inter inverted jacked "
  + "james jamieson jamison jocks juiced juicy jumble keats kindly kmart krill lacing lager laker lamas lambs "
  + "lange largo larue lashing latches lauer laver layer leader leaner leans leases lender levies levin lewis "
  + "lifts likes locket loner looker looking looks loser lover lovers lower lumps making mallet manon mantel march "
  + "marge marshals martel marty mashing mater matted matteo matter means meats medals mellow mettle might mikes "
  + "miler miner miser mitch mixed mixes mocks modal modem modes moose morel morphs morse motel mousse mover "
  + "movers mower mumble murphy musik mutter muzzle names naming navel nettle nettles nevis night nights nihon "
  + "nikos nixon nobel nooks noting notting nutter opens outer owens pacer pacing packet paddle pager paint "
  + "painter paints palate paler pallet pamper panty papier parity parry parte parti partly parts pasha paste "
  + "pasts patches patty pauper payer petals phoned phoney phony pikes pilar pilate pilates pinter pints piper "
  + "place places plane planes plano plata plated plath plato platt platte plight pocket point pointer points "
  + "poker poplar porch ports poser potable pouch powder press printed professor protector proto prying pubes "
  + "purified putter racer racine racket racking radon raging rainer ramping ramps range raping rarer rasta rating "
  + "raving razed realms reaper redding render rents revis rhone ridge ridges rifts right rights rimmer rinks "
  + "roaster rocket rocks roots roster routed routes rover rovers rower ruining rumble rushes rutter sacks sagar "
  + "salon sandbag sands sarge saucy saute saver saxton scandals scream scrum seater seats sedition seeping senses "
  + "serves settle settles shader shafer shaker shall shaper shard share shari shark shaved shaven shaves sheep "
  + "shift shifts shippers ships shire shirk shiro shite shits shiver shocks shone shoot shooter shoots shops "
  + "shore shorn shorty shout shouts shove shoves shows sight sights skippers skirt skirts slack slade slash slate "
  + "slates sleek sleet slender slight slipper slippery sliver smell sneaked snitch soaks solomon solos solver "
  + "sonar songs spoof spook spooks spool spore spores sporty spots spout spouts sprint sprinter sprints spurt "
  + "spurts stable stables staid staley stall stank start statin stave steal stealer steamed steed steen steer "
  + "steve stitch stocks stoke stole stone stoner store stowe straightened strainer strand strands streamer "
  + "strolled strove stumble sucks sutter swaddle swaddles swatches sweep sweeping swoon taking tales talker tamer "
  + "taming tanker taper taser taster tater techno tends tenets tenses tenth tenths tests texts theater thicken "
  + "tight tights tints tireless tires toasted toffee toned tones toots torah towed towers tracer tracing tracked "
  + "trailer trailers trained trainee trainees trainor tread trill trimmed trowel trucker trying tubbs tuber "
  + "tubers tumblr tuner tunes twitch types tyson utter vamps vandals vases vents vimeo volcano vouch vowel vowels "
  + "waddle wafer wager waite waiter waking walked walken walled walton warden washed washes wasting watched "
  + "watcher watchers waver webber wedding weighs weighty welker while whine whips whyte wight willow willows "
  + "wishing witches witness womans wordless write yeats yikes zillow zircon ").split(" ").filter(Boolean));
const srchKnown = (w) => SRCH_KNOWN.has(w) || SRCH_SKIP.has(w) || SRCH_PLAIN.has(w) || SRCH_COMMON.has(w) || (w.endsWith("s") && SRCH_KNOWN.has(w.slice(0, -1))) || (w.endsWith("es") && SRCH_KNOWN.has(w.slice(0, -2)));
const SRCH_KNOWN_LONG = [...SRCH_KNOWN].filter((w) => w.length >= 5);
// The known word for a search word with a small spelling mistake, or the word itself.
// A real typo whose only near known word is the wrong one ("hight": "light" is one letter away, "height" is meant).
const SRCH_TYPO = { hight: "height" };
function srchFixWord(w) {
  if (w.length < 5 || !/^[a-z]+$/.test(w) || srchKnown(w)) return w;
  if (SRCH_TYPO[w]) return SRCH_TYPO[w];
  let hit = null;
  // a letter more or less at the end is another form of the word, not a mistake ("charge", "charger")
  for (const k of SRCH_KNOWN_LONG) if (srchEd1(w, k) && !k.startsWith(w) && !w.startsWith(k)) { if (hit && hit !== k) return w; hit = k; }
  return hit || w;
}
const srchFix = (t) => String(t).replace(/[a-z]+/g, (w) => srchFixWord(w));
// The search as we read it: short names, one-word forms, spelling fixed ("samsng airfryer" -> "samsung airfryer").
const srchRead = (q) => srchFix(srchAlias(q));
// The search words to send to a shop: the shops' own name when the search uses a short name ("coke" -> "coca cola"),
// the spelling fixed ("samsng" -> "samsung"), and the words most shops use ("airfryer" -> "air fryer").
function srchShopQ(q) {
  let a = srchRead(q);
  for (const [, one, shop] of SRCH_COMPOUND) a = a.replace(new RegExp("\\b" + one + "\\b", "g"), shop);
  a = a.replace(/\s+/g, " ").trim();
  return a === String(q).toLowerCase().replace(/\s+/g, " ").trim() ? q : a;
}
// The spelling we used instead of the search, when a word was changed ("samsung galaxy" for "samsng galaxy"), or null.
function srchFixed(q) {
  const a = srchAlias(q), b = srchFix(a);
  return a === b ? null : srchShopQ(q);
}
// Search review: the same thing written another way, read the same in a search and in a product name. For
// matching only: never sent to a shop (the shops' own search knows its own words).
//   "2-Person", "2P", "2-Man", "2 man tent", "2 People", "2 Sleeper" -> "2 person"; "2-3 Person" -> "2 3 person"
//   "30 Litre", "30lt", "30-Ltr", "30L"   -> "30l";   "4-Slice", "3-Seater" -> "4 slice", "3 seater";   gray -> grey
// ("Air Max 90 Men" stays: "man"/"men" is a number of people only as "2-man" or before a tent, boat…)
function srchCanon(s) {
  return String(s == null ? "" : s).toLowerCase()
    .replace(/\b(\d{1,2})\s*-?\s*(?:persons?|people|pax|sleepers?|berths?)\b/g, "$1 person")
    // "2P" is a number of people only next to a tent, boat or camping word ("2P electrical plug" is not): PR #73
    .replace(/\b(\d{1,2})\s*-?\s*p\b(?=[^]*\b(?:tents?|domes?|camping|hik\w*|swags?|bivvy|bivy|gazebos?|boats?|kayaks?|canoes?|rafts?)\b)|(?<=\b(?:tents?|domes?|camping|hik\w*|swags?|bivvy|bivy|gazebos?|boats?|kayaks?|canoes?|rafts?)\b[^]*)\b(\d{1,2})\s*-?\s*p\b/g, (m, a, b) => (a || b) + " person")
    .replace(/\b(\d{1,2})\s*-\s*(?:man|men)\b(?!')/g, "$1 person")
    .replace(/\b(\d{1,2})\s+(?:man|men)\s+(?=(?:tents?|domes?|hik\w*|camping|boats?|kayaks?|canoes?|rafts?|swags?|bivvy)\b)/g, "$1 person ")
    .replace(/\b(\d{1,2})\s*-\s*(\d{1,2}) person\b/g, "$1 $2 person")
    .replace(/(\d)\s*-\s*(?=[a-z])/g, "$1 ").replace(/([a-z])-(?=\d)/g, "$1 ")
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(?:litres?|liters?|ltrs?|lt)\b/g, "$1l")
    .replace(/\bgray\b/g, "grey");
}
// The words that must be in a product's name (normalised the same way as compare: "PlayStation 5" = "ps5").
const srchWords = (q) => [...new Set(cmpWords(srchCanon(srchRead(q))).filter((w) => !SRCH_SKIP.has(w) && w !== "-" && w !== "+"))];
// The cache key is the search as the shop gets it (PR #73): "case for switch" and "case switch" are different searches
// at a shop, so they must not share an answer.
const srchKey = (q) => srchShopQ(q).toLowerCase().replace(/\s+/g, " ").trim();

// Which shops to search: same currency, not off (robots.txt or no search), shops that sell this kind of product.
function srchPlan(q, country) {
  const cur = SRCH_CC[country];
  // In-store flyer deals (src/flyer.js): a flyer is a searched shop only when one of its live deals has these words.
  const hits = cur === "ZAR" ? flyerHits(q) : [], flyers = hits.map((h) => h.f);
  // a flyer deal names a grocery ("chicken wings", "watermelons"): search the grocery shops too
  const fq = srchShopQ(q);
  const cat = cmpCatOf(fq) || cmpCatOf(q) || (flyersGrocery(hits) ? "groceries" : null);
  const words = new Set(srchWords(q));
  const broad = !cat && srchDeviceMaker(words);
  const want = (s) => s.sells.includes("*") || (cat ? s.sells.includes(cat) : broad && s.sells.some((x) => SRCH_BROAD.includes(x)));
  const shops = [], notSearched = [];
  for (const s of CMP_SHOPS) {
    if (s.cur !== cur || s.flyer) continue;
    if (s.brands && !s.brands.some((b) => words.has(b))) continue;
    if (!want(s) && !s.brands) continue;
    if (s.off === "robots") { notSearched.push({ name: s.name, why: "robots" }); continue; }
    if (s.off || !CMP_SEARCH[s.kind]) continue;
    if (s.index && !outIsLive(s.id)) continue;      // the shop index has no links yet: not searched, not listed (src/outdoor.js)
    shops.push({ id: s.id, name: s.name, general: s.sells.includes("*"), index: !!s.index });
  }
  // general shops first (they answer for most searches), then specialists; slow shops last
  const slow = (id) => (cmpShopById(id) || {}).slow ? 1 : 0;
  shops.sort((a, b) => slow(a.id) - slow(b.id) || b.general - a.general);
  // the flyer answers from memory at once: first, so it is never cut off by SRCH_MAX_SHOPS
  shops.unshift(...flyers.map((x) => { const f = cmpShopById(x.id); return { id: f.id, name: f.name, general: false, flyer: true }; }));
  for (const x of CMP_NOT_SEARCHED[cur] || []) {
    const cats = x.cats || CMP_NOT_SEARCHED_CATS;
    // shops that sell everything (Makro, Game) are named for any search
    if (x.general || (cat ? cats.includes(cat) : broad && cats.some((c) => SRCH_BROAD.includes(c)))) notSearched.push({ name: x.name, why: x.why });
  }
  const dev = srchDevice(fq);
  return { category: cat, noun: cat ? CMP_CAT_NOUN[cat] || null : null, currency: cur, device: dev ? dev.label : null, accessory_example: dev ? q + " " + dev.ex : null, shops: shops.slice(0, SRCH_MAX_SHOPS).map(({ id, name, flyer, index }) => (flyer ? { id, name, flyer: true } : index ? { id, name, index: true } : { id, name })), notSearched };
}

// Does this product name have every search word? Short words must be whole words; a word with digits
// can also be part of a joined word ("buds3"); a long word can be plural or singular ("kettle", "kettles").
// The words of a name, and the same words joined in twos and threes ("buds 3" = "buds3"; "ps5" does not match "ps500").
function srchTokens(title) {
  const tw = cmpWords(srchCanon(srchAlias(title))), set = new Set(tw);
  for (let i = 0; i < tw.length; i++) { set.add(tw[i] + (tw[i + 1] || "")); if (tw[i + 2]) set.add(tw[i] + tw[i + 1] + tw[i + 2]); }
  return { tw, set };
}
const srchHas = (words, title) => srchHasTok(words, srchTokens(title));
// Search review: two search words the name writes as one ("cooler box" = "Coolerbox", "back pack" = "Backpack"),
// and plurals of short words too ("bag" = "bags", "box" = "boxes", "battery" = "batteries").
const srchPlural = (w, t) => Math.min(w.length, t.length) >= 3 && /[a-z]$/.test(w) && /[a-z]$/.test(t) && (t === w + "s" || t === w + "es" || w === t + "s" || w === t + "es" || (w.length > 3 && /[^aeiou]y$/.test(w) && t === w.slice(0, -1) + "ies") || (t.length > 3 && /[^aeiou]y$/.test(t) && w === t.slice(0, -1) + "ies"));
function srchHasTok(words, { tw, set }) {
  const joined = new Set();
  for (let i = 0; i + 1 < words.length; i++) {
    const j = words[i] + words[i + 1];
    if (/^[a-z]+$/.test(j) && tw.some((t) => t === j || srchPlural(j, t))) { joined.add(i); joined.add(i + 1); }
  }
  return words.every((w, i) => {
    if (set.has(w) || joined.has(i)) return true;
    // a number: the number, "16th", and (search review) a size written with it: 29" ("29in"), "29x2.1", "29er"
    if (/^\d+$/.test(w)) return tw.some((t) => t === w || new RegExp("^" + w + "(st|nd|rd|th|in|er|x\\d[\\d./]*)$").test(t));
    if (w.length >= 3 && /[a-z]$/.test(w) && tw.some((t) => srchPlural(w, t))) return true;
    // AB-43: a long search word we do not know, with one letter wrong in the search or in the shop's name
    // ("forrunner" = "forerunner"). Known words must match ("cable" never finds "table").
    if (w.length >= 6 && /^[a-z]+$/.test(w) && !srchKnown(w)) return tw.some((t) => t.length >= 5 && srchEd1(w, t));
    return false;
  });
}
// ---------- Main products before accessories ----------
// A search for a main product ("PS5", "iPhone 16", "Dyson V15") without an accessory word: the products
// themselves come first, and clear accessories (controllers, covers, cables, games…) are left out, so a
// R120 cable never comes before a R13,499 console. "PS5 controller" or "iPhone 16 case" still finds them.
// Text is in cmpNorm form ("PlayStation 5" = "ps5", "disc edition" = "disc").
const SRCH_ACC_WORDS = "accessor(?:y|ies)|controllers?|gamepads?|joy-?cons?|dualsense|dualshock|headsets?|remotes?|cables?|cords?|leads?|adapters?|adaptors?|chargers?|charging (?:stand|station|dock|pad|cable)|docks?|docking|stands?|holders?|mounts?|cases?|covers?|faceplates?|shells?|sleeves?|pouch(?:es)?|bags?|backpacks?|skins?|decals?|stickers?|protectors?|tempered|screen guard|glass protector|straps?|bands?|wristbands?|loops?|filters?|grips?|thumb ?grips?|ear ?tips|ear ?hooks|batter(?:y|ies) pack|power ?banks?|replacement|spare|refills?|attachments?|tools?|brush(?:es)? heads?|nozzles?|steering wheels?|racing wheels?|wheel base|pedals?|joysticks?|arcade sticks?|fight(?:ing)? sticks?|headphones? stand|cooling fans?|fans? for|vouchers?|gift cards?|subscriptions?|psn|game ?pass|membership|games?|wall mounts?";
const SRCH_ACC = new RegExp("\\b(?:" + SRCH_ACC_WORDS + ")\\b");
// Families of main products: the search words that name one, what its main product looks like, and extra accessory words.
const SRCH_DEVICES = [
  { id: "console", ex: "controller", label: "consoles", q: /\b(ps5|ps4|xbox|nintendo switch|switch 2|switch oled|switch lite|steam deck|rog ally|legion go|playstation portal)\b/,
    main: /\b(consoles?|slim|pro|digital|disc|oled model|lite|series [xs]|steam deck|rog ally|legion go|portal)\b/,
    acc: /\b(earbuds|headphones|pulse (?:elite|explore|3d)|camera|vr2? (?:charging|cover)|(?:media|tv) remote|charging station|game titles?)\b|\((?:ps[45]|xbox[^)]*|nintendo switch|switch)\)\s*$|\b(?:ea sports|fc ?2\d|fifa|call of duty|spider-?man|god of war|astro bot|mario|zelda|pokemon|minecraft|hogwarts|gta|grand theft auto|ghost of|battlefield|elden ring|assassins creed|resident evil|final fantasy|gran turismo|lego [a-z]+ game)\b/ },
  { id: "phone", ex: "case", label: "phones", q: /\b(iphone|galaxy [saz]\d+|galaxy note|pixel \d|redmi|xiaomi \d|oppo (?:a|reno|find)|huawei (?:p|nova|mate)|nothing phone|honor \d|vivo [vxy]\d)\b/,
    main: /\b(smartphones?|cellphones?|mobile phones?|\d+(?:gb|tb)|dual sim|5g|unlocked)\b/, acc: /\b(magsafe (?:wallet|charger)|wallet|stylus|s pen)\b/ },
  { id: "tablet", ex: "case", label: "tablets", q: /\b(ipad|galaxy tab|tab s\d+|surface pro|kindle)\b/, main: /\b(tablets?|wi-?fi|cellular|lte|\d+(?:gb|tb)|e-?reader)\b/, acc: /\b(folio|keyboards?|apple pencil|pencils?|stylus|s pen)\b/ },
  { id: "laptop", ex: "sleeve", label: "laptops", q: /\b(macbook|macbook air|macbook pro|chromebook|thinkpad|zenbook|vivobook|ideapad|xps \d+|surface laptop|galaxy book)\b/, main: /\b(laptops?|notebooks?|\d+(?:gb|tb)|m[1-5]\b|core i\d|ryzen|chip)\b/, acc: /\b(sleeve|hub|docking station)\b/ },
  { id: "earbuds", ex: "case", label: "earbuds and headphones", q: /\b(airpods|galaxy buds|buds\d|pixel buds|wh-?1000xm\d|wf-?1000xm\d|bose quietcomfort|beats (?:studio|solo|fit|powerbeats))\b/,
    main: /\b(earbuds|earphones|headphones|wireless|anc|bluetooth|true wireless|airpods (?:pro|max|\d)|galaxy buds|pixel buds|wh-?1000xm\d|wf-?1000xm\d)\b/, acc: /\b(silicone|protective|keychain|carabiner|ear ?tips|ear ?hooks|anti-?lost|cleaning kit)\b/, strip: /\b(?:with|w|and)\s+(?:magsafe\s+|wireless\s+|usbc\s+|lightning\s+)*charging case\b|\bcharging case\b/g },
  { id: "watch", ex: "strap", label: "watches", q: /\b(garmin|apple watch|galaxy watch|fitbit|amazfit|huawei watch|forerunner|fenix|venu|vivoactive|instinct|coros)\b/, main: /\b(watch(?:es)?|smartwatch|gps|forerunner|fenix|venu|vivoactive|instinct|epix|enduro|approach|edge \d+|tracker|series \d+|ultra)\b/, acc: /\b(quickfit|charging (?:clip|cable)|bumper)\b/,
    strip: /\b(?:aluminium|aluminum|titanium|stainless steel|steel|ceramic|fibre-reinforced polymer|polymer|\d+mm)\s+(?:[a-z]+\s+){0,2}case\b/g },
  { id: "dyson", ex: "filter", label: "Dyson products", q: /\bdyson\b/, main: /\b(vacuums?|cordless|stick|airwrap|supersonic|corrale|purifiers?|fans? heater|hot\s?\+\s?cool|humidifier|airstrait|v\d+|gen5|detect|absolute)\b/, acc: /\b(wand|crevice|soft roller|cleaner head|battery|batteries)\b/ },
  { id: "camera", ex: "case", label: "cameras", q: /\b(gopro|dji (?:osmo|mini|air|avata|pocket)|insta360|sony a\d+|canon eos|nikon z)\b/, main: /\b(cameras?|drones?|action cam|mirrorless|body|kit|hero ?\d+)\b/, acc: /\b(lens(?:es)? (?:cap|hood)|tripod|selfie stick|memory card|sd card|propellers?|nd filters?)\b/ },
];
// The family of a search for a main product, or null (no family, or the search has an accessory word in it).
function srchDevice(q) {
  const nq = cmpNorm(q);
  const d = SRCH_DEVICES.find((x) => x.q.test(nq));
  if (!d) return null;
  if (SRCH_ACC.test(nq) || d.acc.test(nq) || CMP_ACCESSORY.test(nq)) return null;
  return d;
}
// "main" (the product itself), "acc" (an accessory, a game, a cover…) or "other" (can't tell).
// The words after "+", "with" or "bundle" are the extras in a bundle ("PS5 Slim Console + DualSense Controller").
function srchKind(dev, title) {
  let t = cmpNorm(title);
  if (dev.strip) t = t.replace(dev.strip, " ");
  const head = t.split(/\s\+\s|\s&\s|\b(?:with|incl(?:udes?|uding)?|bundle|plus|and free|\+)\b/)[0] || t;
  // a console or a console bundle: the game in its name ("Switch 2 Mario Kart World Bundle") does not make it a game
  if (dev.id === "console" && /\b(consoles?|bundle)\b/.test(t) && !SRCH_ACC.test(head)) return "main";
  if (SRCH_ACC.test(head) || dev.acc.test(head) || CMP_ACCESSORY.test(t)) return "acc";
  if (dev.main.test(head)) return "main";
  return "other";
}
const SRCH_RANK = { main: 0, other: 1, acc: 2 };
// AB-43b: every search (not only the device families above): clear accessories and parts come after the products
// themselves, so "airfryer" shows air fryers before R57 liners and "samsung" shows phones and TVs before cases and
// cables. They still show (we can't be sure for every kind of product), and a search for one ("airfryer liner",
// "samsung case") is not changed. Products whose name has such a word but are main products ("stand mixer",
// "sleeping bag", "board game", "tower fan") are not moved.
const SRCH_GEN_ACC = new RegExp("\\b(?:" + SRCH_ACC_WORDS + "|liners?|baking paper|parchment|silicone|skewers?|pegs?|spare parts?|(?:pots?|baskets?|racks?|trays?|pans?) for|suction cups?|clips?|hooks?|buckles?|anchors?|castors?|casters?|repair kits?|patch(?:es)?)\\b");
const SRCH_NOT_ACC = /\b(?:stand mixers?|bean ?bags?|sleeping bags?|duffel bags?|board games?|card games?|power tools?|tool ?(?:box|boxes|kits?|sets?)|garment steamers?|(?:stand|pedestal|tower|desk|ceiling|wall) fans?|tv stands?|mic(?:rophone)? stands?|laptop stands?|plant stands?|gaming chairs?|gaming headsets?|wireless headsets?|bluetooth headsets?|vr headsets?|headsets? with)\b/g;
function srchGenAcc(text) {
  const t = cmpNorm(text).replace(SRCH_NOT_ACC, " ");
  const head = t.split(/\s\+\s|\s&\s|\b(?:with|incl(?:udes?|uding)?|bundle|plus|\+)\b/)[0] || t;
  return SRCH_GEN_ACC.test(head);
}

// ---------- AB-49: soft words, sizes, model variants, parts and toys ----------
// A search word for a colour, a size or amount ("30l", "2 person", "128gb") or a feature ("waterproof") is a
// soft word: a product without it still shows, after the products that have it (a "close match", row.near).
// The other words (the core words: the kind of product, the maker, the model) must all be in the name.
// Basic colours only: "cream", "rose", "mint", "olive", "gold" and "charcoal" are also foods, drinks and products ("full cream milk", "olive oil", "charcoal").
const SRCH_COLOURS = new Set(["black", "white", "grey", "gray", "silver", "red", "blue", "green", "yellow", "orange", "pink", "purple", "navy", "beige", "brown", "khaki", "teal", "maroon", "burgundy", "camo", "camouflage"]);
const SRCH_SPEC = new Set(["waterproof", "water-resistant", "rechargeable", "portable", "lightweight", "ultralight", "large", "small", "medium", "foldable", "folding", "collapsible", "wireless", "ergonomic", "adjustable", "compact", "durable", "insulated", "padded", "breathable", "self", "inflating", "inflatable", "automatic", "xl", "xxl"]);
// Units: [pattern, kind, multiplier to one base unit]
const SRCH_UNITS = [
  [/^(ml)$/, "vol", 1], [/^(cl)$/, "vol", 10], [/^(l|lt|ltr|litres?|liters?)$/, "vol", 1000],
  [/^(g|gr|grams?)$/, "mass", 1], [/^(kg|kgs|kilos?)$/, "mass", 1000],
  [/^(mm)$/, "len", 1], [/^(cm)$/, "len", 10], [/^(m)$/, "len", 1000], [/^(in)$/, "in", 1],
  [/^(mah)$/, "mah", 1], [/^(w)$/, "w", 1], [/^(gb)$/, "mem", 1], [/^(tb)$/, "mem", 1024], [/^(hz)$/, "hz", 1],
  [/^(person)$/, "person", 1], [/^(pk|pack|pcs|pieces?|rolls?)$/, "pack", 1],
  // a temperature ("sleeping bag 0°C"): only with the degree sign ("iPhone 5c" is a model, not a temperature)
  [/^(\u00b0c?)$/, "temp", 1],
];
// A size or amount word: { kind, n } in the base unit, or null ("30l" -> { vol, 30000 })
function srchUnit(w) {
  const m = /^(\d+(?:\.\d+)?)([a-z]+|\u00b0c?)$/.exec(String(w));
  if (!m) return null;
  for (const [re, kind, k] of SRCH_UNITS) if (re.test(m[2])) return { kind, n: Number(m[1]) * k };
  return null;
}
const srchIsSoft = (w) => SRCH_COLOURS.has(w) || SRCH_SPEC.has(w) || !!srchUnit(w);
// The core words (must be in the name) and the soft words of a search. A number before "person" ("2 person",
// srchCanon reads "2P", "2-Man" and "2 People" the same way) is one soft word: "2person".
function srchSplit(q) {
  const words = srchWords(q), core = [], soft = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d{1,2}$/.test(w) && words[i + 1] === "person") { soft.push(w + "person"); i++; }
    else if (srchIsSoft(w)) soft.push(w);
    else core.push(w);
  }
  return core.length ? { core, soft } : { core: words, soft: [] };
}
// Words that mean the same thing in a product name (the search word, or one of the others)
const SRCH_SYN = [
  ["bike", "bicycle"], ["bikes", "bicycles"], ["stroller", "pram", "pushchair"], ["nappy", "nappies", "diaper", "diapers"],
  ["mat", "pad", "mattress"], ["firelighter", "firelighters", "firestarter", "firestarters"], ["headlamp", "headtorch"],
  ["grey", "gray"], ["cooler", "cool"], ["coolerbox", "coolbox"],
];
const SRCH_SYN_OF = new Map(); for (const g of SRCH_SYN) for (const w of g) SRCH_SYN_OF.set(w, g);
// Words that name the kind of product a specialist shop sells: at that shop they need not be in the name
// (Olympic Cycles calls a gravel bike "Giant Revolt Advanced 2").
const SRCH_CAT_WORDS = { cycling: ["bike", "bikes", "bicycle", "bicycles", "cycling"], books: ["book", "books"] };
// Has the name every core word (or a word that means the same)?
function srchHasCore(core, tok) {
  const one = (w) => srchHasTok([w], tok) || (SRCH_SYN_OF.get(w) || []).some((x) => x !== w && srchHasTok([x], tok));
  return core.every(one) || srchHasTok(core, tok);   // the second: two search words that the name writes as one ("cooler box" = "Coolerbox")
}
// How far a name is from the soft words: 0 = it has all of them. A missing word adds 1; a size of the same kind
// adds less when it is near ("cooler box 30l": a 25l box is nearer than a 60l box).
function srchNear(soft, tok) {
  let d = 0;
  for (const w of soft) {
    const pp = /^(\d+)person$/.exec(w);
    if (pp) {   // "2 person": the numbers just before "person" in the name ("2 3 person", "2/4 person", "2 to 3 people")
      const n = Number(pp[1]), seen = [];
      tok.tw.forEach((t, i) => {
        if (t !== "person") return;
        for (let k = i - 1; k >= 0 && k >= i - 3; k--) { if (/^\d{1,2}$/.test(tok.tw[k])) seen.push(Number(tok.tw[k])); else if (!/^(to|or)$/.test(tok.tw[k])) break; }
      });
      // the number of people is more than a feature word: the exact number first (0), then a range with it
      // ("2/4 person": 1.5, after a 2 person tent with no "waterproof"), then no number (2), then another number (2.5 to 3)
      const other = seen.filter((x) => x !== n);
      if (seen.includes(n)) { if (other.length) d += 1.5; continue; }
      d += seen.length ? 2 + Math.min(1, Math.min(...other.map((x) => Math.abs(x - n) / n))) / 2 : 2;
      continue;
    }
    if (srchHasTok([w], tok) || (SRCH_SYN_OF.get(w) || []).some((x) => tok.set.has(x))) continue;
    const u = srchUnit(w);
    if (u && u.kind === "temp") {   // degrees: nearer by a difference, not a ratio (0°C is a temperature too)
      const ts = tok.tw.map(srchUnit).filter((x) => x && x.kind === "temp");
      if (ts.some((x) => x.n === u.n)) continue;
      d += ts.length ? Math.min(1, Math.min(...ts.map((x) => Math.abs(x.n - u.n))) / 20) : 1;
    } else if (u) {
      const same = tok.tw.map(srchUnit).filter((x) => x && x.kind === u.kind && x.n > 0);
      if (same.some((x) => Math.abs(x.n - u.n) / u.n < 0.02)) continue;
      d += same.length ? Math.min(1, Math.min(...same.map((x) => Math.abs(Math.log(x.n / u.n))))) : 1;
    } else d += 1;
  }
  return Math.round(d * 100) / 100;
}
// Another model of the same line: "iPhone 16 Pro" or "Galaxy S24 FE" is not "iPhone 16" or "Galaxy S24".
// A word after a model word with digits, that is not in the search.
const SRCH_VARIANTS = new Set(["pro", "max", "plus", "ultra", "mini", "lite", "fe"]);
// srchOtherName: the other model's name, for the close-match label ("Galaxy S24 FE"), or null.
function srchOtherName(words, tw) {
  const ws = new Set(words);
  for (let i = 0; i + 1 < tw.length; i++) {
    if (!ws.has(tw[i]) || !/\d/.test(tw[i]) || srchUnit(tw[i])) continue;
    if (SRCH_VARIANTS.has(tw[i + 1]) && !ws.has(tw[i + 1])) {
      let a = i; while (a > 0 && ws.has(tw[a - 1]) && i - a < 2) a--;
      const cap = (w) => (w === "fe" ? "FE" : w.charAt(0).toUpperCase() + w.slice(1));
      return tw.slice(a, i + 2).map(cap).join(" ");
    }
  }
  return null;
}
const srchOtherModel = (words, tw) => !!srchOtherName(words, tw);
// LATER-5: an accessory word in an other model's name: never a close match ("Galaxy S24 FE Screen Film")
const SRCH_OTHER_ACC = /\b(?:screen|film|protectors?|tempered|glass|cases?|covers?|chargers?|charging|cables?|skins?|straps?|bands?|holders?|mounts?|stands?|adapters?|pouch(?:es)?|lens(?:es)?|wallets?|flip|bumpers?|stylus|pens?|docks?|earphones?|headphones?)\b/;
// A part or an add-on for the product: a part word just after the main word ("Office Chair Castors", "Tent Pegs").
// (The main word only after "for", "fits" or "compatible" is srchForOnly, from the search review.)
const SRCH_PART = new Set(["guy", "rope", "ropes", "arm", "arms", "armrest", "armrests", "castor", "castors", "caster", "casters", "wheel", "wheels", "cushion", "cushions", "pillow", "pad", "pads", "peg", "pegs", "pole", "poles", "cover", "covers", "liner", "liners", "strap", "straps", "mount", "bracket", "holder", "lid", "lids", "refill", "refills", "replacement", "part", "parts", "spare", "spares", "cable", "charger", "filter", "filters", "tube", "tubes", "tyre", "tyres", "tire", "tires", "brake", "brakes", "sheet", "footprint", "groundsheet", "repair", "regulator", "hose", "tarp", "tarps", "tarpaulin", "tarpaulins", "rocks", "bricks", "grid", "grate", "skewers", "accessory", "accessories", "case", "bag", "bags", "net", "netting", "seat", "base", "mat", "mats", "light", "lights", "hook", "hooks", "clip", "clips", "screws", "bolts", "kit"]);
function srchPartOf(head, tw, q) {
  const qs = new Set(q);
  const at = (w) => w === head || w === head + "s" || w === head + "es" || head === w + "s" || (SRCH_SYN_OF.get(head) || []).includes(w);
  const h = tw.findIndex(at);
  if (h < 0) return false;
  // a cushion or cover before the main word is a part too ("Gel Seat Cushion ... Office Chair"), not "with a cushion"
  for (let i = 0; i < h; i++) if (/^(?:cushions?|covers?)$/.test(tw[i]) && !qs.has(tw[i]) && !qs.has(tw[i].replace(/s$/, "")) && !tw.slice(i, h).some((w) => /^(?:with|incl|includes?|including|and|plus|free)$/.test(w))) return true;
  const nx = tw[h + 1];
  return !!nx && SRCH_PART.has(nx) && !qs.has(nx) && !qs.has(nx.replace(/s$/, ""));
}
// Toys and novelties with the search words ("Kids Play Tent"). Pet products: petLast in srchFilter (search review).
const SRCH_TOY = /\b(?:toys?|(?:kids?|children s|childrens?|toddlers?) tents?|play ?(?:tents?|house|houses|set|sets|mat)|playhouse|teepee|tipi|wigwam|pretend play|doll|dolls|dollhouse|miniature|keychain|keyring|key ring|novelty|costume|figurine|ornament|plush)\b/;
const srchToy = (q, title) => { const t = cmpNorm(title).replace(/\bhot dogs?\b/g, " "); const m = t.match(SRCH_TOY); return !!m && !cmpNorm(q).includes(m[0].replace(/s$/, "")); };
// A "Generic" (no maker) marketplace listing has many search words in a long name: keep it only when it has
// the core words together, in order ("Generic ... Camping Tent ..." for "camping tent").
function srchGenericOk(core, title, brand) {
  if (!/^\s*generic\b/i.test(title) && !/^generic$/i.test(String(brand || "").trim())) return true;
  if (core.length < 2) return true;
  const tw = srchTokens(title).tw.join(" ");
  return tw.includes(core.join(" ")) || tw.includes(core.map((w) => w.replace(/s$/, "")).join(" "));
}
// The order of the products: main products, then close matches (nearest first), then by price.
const SRCH_OUTDOORISH = /\b(?:camp\w*|hik\w*|outdoors?|folding|fold ?up|picnic)\b/;
const srchOrder = (a, b) => (a.rank || 0) - (b.rank || 0) || (a.near || 0) - (b.near || 0) || a.price - b.price;

// AB-46: books, films and music (a paperback, a cookbook, a DVD…) come after the products themselves for every
// search ("airfryer": air fryers before air fryer cookbooks; "samsung": devices before a book about Samsung),
// unless the search asks for a book or media. Players, drives and laptops with "book" in the name are products.
const SRCH_MEDIA = /\b(?:paperbacks?|hardcovers?|hardbacks?|cook ?books?|recipes?|recipe books?|books?|ebooks?|dvds?(?![-\w])|blu-?rays?(?![-\w])|(?<![-\w])cds?(?![-\w])|audio ?books?|kindle editions?|novels?|guide ?books?|magazines?|vinyl records?|box sets?|colouring books?|coloring books?)\b/;
const SRCH_NOT_MEDIA = /\b(?:(?:dvd|blu-?ray|cd)s? ?(?:players?|drives?|writers?|burners?|recorders?|rom)|(?:galaxy|surface|mate|zen|idea|yoga|swift|expert|elite|pro|chrome|vivo|travel|mac|net|note) ?books?|book ?(?:shelf|shelves|case|cases|ends?|stands?|lights?|lamps?)|bookshelf|bookcase|recipes? (?:app|programs?|programmes?)|(?:with|incl\w*|plus|\+)\s.*$)/g;
const SRCH_MEDIA_ASK = /\b(?:books?|ebooks?|cook ?books?|recipes?|novels?|paperbacks?|hardcovers?|dvds?|blu-?rays?|cds?|audio ?books?|kindle editions?|magazines?|vinyl|films?|movies?|albums?|box sets?|guide ?books?|colou?ring)\b/;
const srchMedia = (title) => SRCH_MEDIA.test(String(title).toLowerCase().replace(SRCH_NOT_MEDIA, " "));
const srchMediaAsk = (q) => SRCH_MEDIA_ASK.test(String(q).toLowerCase());
// AB-46: a search for a maker alone ("samsung", "philips"): its devices before small items (memory cards, flash
// drives, earbuds, tags, power banks), which still show after them.
const SRCH_MINOR = /\b(?:memory cards?|micro ?sd(?:xc|hc)?|sd ?(?:xc|hc)? cards?|sd cards?|flash ?drives?|usb (?:drives?|sticks?|flash)|pen ?drives?|earbuds?|earphones?|in-ear|buds\d*|galaxy buds|smart ?tags?|galaxy tags?|trackers?|power ?banks?|batter(?:y|ies)|bulbs?|globes?|toothbrush heads?)\b/;
// Search review: things for pets ("Pet Sleeping Bag", "Dog Tent", "Cat Bed") come after the products themselves,
// unless the search is for a pet. ("Cat 6 cable" and CAT boots are not pet items.)
const SRCH_PET = /\b(?:pets?|dogs?|puppy|puppies|kitty|kittens?|(?:cat|dog) tents?|cat (?:beds?|litter|food|toys?|trees?|houses?|caves?|scratch\w*)|for cats?)\b/;
// The main word of a search: its last naming word before "for"/"with" ("camping tent" -> tent, "office chair" ->
// chair, "sleeping bag for kids" -> bag). Not a number, size, colour or filler word.
function srchHead(q) {
  const pre = srchCanon(srchRead(q)).split(/\s(?:for|with|to fit)\s/)[0];
  const ws = cmpWords(pre).filter((w) => /^[a-z]{3,}$/.test(w) && !SRCH_SKIP.has(w) && w !== "person" && !CMP_COLOUR_SET.has(w));
  return ws.length ? ws[ws.length - 1] : null;
}
// A name that has the search's main word only after "for", "fits" or "compatible": made for it, not it
// ("Suction Cups for Tarp", "Rain Cover for Pram", "Pump for Air Mattress"). "Tent for 2 People" is a tent.
function srchForOnly(head, title) {
  if (!head) return false;
  const tw = srchTokens(title).tw;
  const at = tw.findIndex((t) => t === "for" || t === "fits" || t === "compatible");
  if (at < 1) return false;
  const has = (t) => t === head || srchPlural(head, t);
  return !tw.slice(0, at).some(has) && tw.slice(at + 1).some(has);
}
function srchBrandOnly(q) {
  const w = srchWords(q);
  if (w.length !== 1 || typeof AS_BRANDS === "undefined") return false;
  return AS_BRANDS.some((b) => b.k === "m" && b.w.length === 1 && b.w[0] === w[0]);
}

// Keep real, in-stock products with an exact price that match the search; no accessories or used stock
// unless the search asks for them. A search for a main product: the products themselves first, then
// products we can't tell, cheapest first in each; clear accessories are left out (counted in "hidden").
function srchFilter(q, shop, list, info) {
  const words = srchWords(q), fq = srchShopQ(q), nq = cmpNorm(fq);
  // the search names a thing that CMP_ACCESSORY reads as "… for": a bag, holder, lens, remote… is what the shopper
  // wants ("laptop bag" finds "Laptop Bag for 15.6 inch"; "sleeping bag" finds "Sleeping Bag for Kids")
  const wantAcc = CMP_ACCESSORY.test(nq) || /\b(cases?|covers?|chargers?|cables?|stands?|straps?|controllers?|skins?|protectors?|sleeves?|pouch(?:es)?|bands?|holders?|mounts?|docks?|adapters?|remotes?|lens(?:es)?|filters?|bags?)\b/.test(nq);
  const wantUsed = CMP_CONDITION.test(nq);
  const dev = srchDevice(fq);
  const genAcc = !dev && !wantAcc && !srchGenAcc(fq);   // AB-43b: accessories after the products for this search
  const mediaLast = !srchMediaAsk(fq) && !srchMediaAsk(q);  // AB-46: books and media after the products
  // LATER-4: a search for a kind of product we know ("baby formula", "air fryer"): no books or media at all (a
  // paperback about formula feeding is not formula). A search we can't place ("harry potter") keeps them, last.
  const mediaCat = cmpCatOf(fq) || cmpCatOf(q), mediaOut = mediaLast && !!mediaCat && mediaCat !== "books";
  const brandOnly = !dev && !wantAcc && srchBrandOnly(fq) && !SRCH_MINOR.test(cmpNorm(fq));   // AB-46: devices before small items
  const petLast = !SRCH_PET.test(cmpNorm(fq)) && !SRCH_PET.test(cmpNorm(q));   // search review: pet items after the products
  const head = dev ? null : srchHead(q);                                        // search review: "… for <it>" after the products
  // AB-49: core words must be in the name; soft words (colour, size, feature) make a close match when missing.
  // At a shop that sells one kind of product, the word for that kind need not be in the name.
  let { core, soft } = srchSplit(q);
  // (an outdoor shop with a shop index names its own kind words: "camping chair" is a "folding chair" there)
  const catWords = shop && shop.catWords ? shop.catWords : shop && shop.sells && shop.sells.length === 1 ? SRCH_CAT_WORDS[shop.sells[0]] || [] : [];
  // At such a shop a product that does not say "camping" (or a camping word) is a close match, after the ones that do
  // ("Patio Chair" is not a "camping chair"); a folding or picnic chair is one, a beach or patio chair is not.
  let dropCat = [];
  if (catWords.length && core.some((w) => !catWords.includes(w))) { if (shop && shop.catWords) dropCat = core.filter((w) => catWords.includes(w)); core = core.filter((w) => !catWords.includes(w)); }
  // AB-49: a second search with fewer core words (info.loose: the main word only, "k-way tent" -> "tent") gives close matches
  const loose = info && info.loose ? new Set(info.loose) : null;
  const humanSleepingBag = /\bsleeping[ -]bags?\b/.test(nq) && !/\b(?:pet|cat|dog|kitten|puppy|puppies)s?\b/.test(nq);
  const seen = new Set(), out = [], others = [];
  let hidden = 0;
  for (const c of list || []) {
    if (!c || !c.title || !c.url || !(c.price > 0) || c.in_stock === false) continue;
    let u; try { u = new URL(c.url); } catch { continue; }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    const host = cmpShopForHost(u.hostname);
    if (!host || host.id !== shop.id) continue;           // only links on this shop's own site
    if (seen.has(u.href)) continue;
    const same = cmpNorm(c.title) + "|" + c.price;          // colour versions with the same name and price: show one
    if (seen.has(same)) continue;
    // some shops keep the brand apart from the name ("KLF03 Kettle", brand Smeg): show and match both
    const brand = c.brand ? decodeEntities(String(c.brand)).replace(/\s+/g, " ").trim() : "";
    const low = String(c.title).toLowerCase();
    const title = brand && brand.length < 40 && !brand.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.length > 1 && low.includes(w)) ? brand + " " + c.title : String(c.title);
    const t = cmpNorm(title);
    const tok = srchTokens(title);
    let miss = 0;
    if (!srchHasCore(core, tok)) {
      if (!loose) continue;
      const lost = core.filter((w) => !srchHasCore([w], tok));
      if (lost.some((w) => !loose.has(w))) continue;
      miss = lost.length;
    }
    // a pet bed or a pet sleeping bag is not a sleeping bag for people, even with the words in its name (#73)
    if (humanSleepingBag && /\b(?:(?:cat|dog|pet) beds?|(?:pet|dog|cat) sleeping bags?)\b/.test(t)) continue;
    // AB-49: "iPhone 16 Pro" for "iPhone 16" is left out. LATER-5: kept apart, and shown as a close match only when
    // no exact model is left (the shop sells only the S24 FE): better than an empty page.
    const otherName = srchOtherName(words, tok.tw);
    if (otherName && SRCH_OTHER_ACC.test(t)) continue;
    if (!srchGenericOk(core, title, brand)) continue;      // AB-49: a keyword-stuffed "Generic" listing
    if (!wantAcc && CMP_ACCESSORY.test(t)) { if (dev) hidden++; continue; }
    if (!wantUsed && CMP_CONDITION.test(t)) continue;
    const kind = dev ? srchKind(dev, title) : null;
    if (kind === "acc") { hidden++; seen.add(u.href); seen.add(same); continue; }
    seen.add(u.href); seen.add(same);
    const row = { title: title.replace(/\s+/g, " ").trim().slice(0, 200), price: Math.round(c.price * 100) / 100, was: c.was && c.was > c.price ? Math.round(c.was * 100) / 100 : null, from: !!c.range, currency: shop.cur, url: u.href };
    if (dev) row.rank = SRCH_RANK[kind];
    else if (genAcc && srchGenAcc(title)) row.rank = 1;
    else if (brandOnly && SRCH_MINOR.test(cmpNorm(title))) row.rank = 1;
    if ((petLast && SRCH_PET.test(t)) || srchForOnly(head, title)) row.rank = 2;
    // a motorcycle part is not a part for the thing searched ("Headlamp ... Motorcycle ... Honda Harley"); a stove is not a gas canister (AB-49)
    if (!row.rank && /\b(?:motorcycles?|motorbikes?|harley|honda|yamaha|suzuki|kawasaki|automotive)\b/.test(t) && !/\b(?:motorcycles?|motorbikes?|harley|honda|yamaha|suzuki|kawasaki|automotive)\b/.test(nq)) row.rank = 2;
    if (!row.rank && /^(?:canisters?|cartridges?)$/.test(head || "") && /\b(?:stoves?|burners?|cookers?|heaters?|lanterns?)\b/.test(t) && !/\b(?:stoves?|burners?|cookers?|heaters?|lanterns?)\b/.test(nq)) row.rank = 2;
    // a baby sleeping bag is after the sleeping bags for people, unless the search says baby (AB-49)
    if (humanSleepingBag && !row.rank && /\b(?:baby|babies|infant|newborn|toddler)\b|\b\d+ ?- ?\d+ ?months?\b/.test(t) && !/\b(?:baby|babies|infant|newborn|toddler)\b/.test(nq)) row.rank = 2;
    // AB-49: a part word right after the main word ("Tent Pegs", "Office Chair Castors"), and toys (pets: see petLast above)
    const part = !dev && !wantAcc && head && srchPartOf(head, tok.tw, words), toy = !dev && srchToy(q, title);
    if (part) row.rank = Math.max(row.rank || 0, 1);
    if (toy) row.rank = Math.max(row.rank || 0, 2);
    // QUALITY-4: a pet item, a part (a tent cover, a tarp, pegs), a toy or a thing made for it
    const notIt = (petLast && SRCH_PET.test(t)) || srchForOnly(head, title) || part || toy;
    // Loot says itself when a product is a Book (#73): its title may not have a book word
    if (mediaLast && (c.isBook || srchMedia(title))) { if (mediaOut) continue; row.rank = 3; }
    const catMiss = dropCat.length && !dropCat.some((w) => srchHasCore([w], tok)) && !SRCH_OUTDOORISH.test(t) ? 1 : 0;
    const near = srchNear(soft, tok) + (miss ? 2 + miss : 0) + catMiss;
    if (near > 0) row.near = Math.round(near * 100) / 100;
    // QUALITY-4: a pet item, a part (a cover, a tarp), a toy or a thing made for it that also misses words of the
    // search is not a close match ("2 person tent": no pet tents, cat tents, dog houses, kids' teepees or tent covers
    // after the tents). With every word in the name it stays, after the products (rank). Not for device searches.
    if (!dev && !wantAcc && near > 0 && notIt) { hidden++; continue; }
    if (otherName) { if (!row.rank) others.push({ ...row, near: Math.round((near + 5) * 100) / 100, other: otherName + ": other model" }); continue; }
    out.push(row);
  }
  if (info) info.hidden = hidden;
  // LATER-5: no main product of the exact model: the other models of the line, as labelled close matches (the page
  // also leaves them out when another shop has the exact model)
  if (others.length && !out.some((r) => !r.rank)) out.push(...others);
  return out.sort(srchOrder).slice(0, SRCH_PER_SHOP);
}

// AB-49: the second shop search when fewer than 3 products have every word, or null. With soft words: the core
// words only ("grey tent" -> "tent"). No product with every core word, for a kind of product we know: the main
// word only ("k-way tent" -> "tent"), and the other words may be missing (loose). Only when the main word alone names the
// kind of product (tent, bike): "toilet paper" or "baby formula" must keep both words.
function srchMoreQ(q, items) {
  const full = (items || []).filter((i) => !i.near && !((i.rank || 0) >= 2)).length;
  if (full >= 3) return null;
  const { core, soft } = srchSplit(q), fq = srchShopQ(q);
  const head = srchDevice(fq) ? null : srchHead(q);
  if (!full && core.length >= 2 && head && cmpCatOf(head)) return { q: srchShopQ(head), loose: core.filter((w) => w !== head) };
  if (soft.length) return { q: srchShopQ(core.join(" ")), loose: null };
  return null;
}

// Cloudflare cache (per data centre). Not on workers.dev or in tests: then every search goes to the shop
// (each shop fetch is also kept 10 minutes by cmpFetch).
const srchCacheUrl = (shop, country, q) => `https://search-cache.eish.veldwire.com/${SRCH_VER}/${country}/${shop}/${encodeURIComponent(srchKey(q))}`;
async function srchCacheGet(key) {
  try { if (typeof caches === "undefined" || !caches.default) return null; const r = await caches.default.match(key); return r ? await r.json() : null; } catch { return null; }
}
async function srchCachePut(key, v, ttl) {
  try { if (typeof caches === "undefined" || !caches.default) return; await caches.default.put(key, new Response(JSON.stringify(v), { headers: { "content-type": "application/json", "cache-control": "public, max-age=" + ttl } })); } catch {}
}
const srchIp = (req) => req.headers.get("cf-connecting-ip") || "0";

// GET /api/search?q=&c=  -> { q, country, currency, category, shops, notSearched }
async function apiSearch(req, env) {
  const sp = new URL(req.url).searchParams;
  const v = srchClean(sp.get("q")); if (v.error) return json({ error: v.error }, 400);
  const country = srchCountry(sp.get("c") || srchVisitorCc(req)); if (!country) return json({ error: "Choose South Africa or the UK." }, 400);
  // the same policy as Ask AI and the planner, so the words get the same answer whichever way the page sends them
  const stop = gdTriage(v.q, country);
  if (stop) { console.log(JSON.stringify({ guard: { route: "search", kind: stop.kind } })); return json({ error: stop.message, blocked: stop.kind }, 400); }
  if (!isE2E(req, env) && await rateLimit(env, srchIp(req), "search")) return json({ error: "Too many searches. Wait a minute and try again." }, 429);
  const plan = srchPlan(v.q, country);
  // a plan with flyer deals is never kept past the end of any of their deals
  const age = Math.min(300, ...plan.shops.filter((s) => s.flyer).map((s) => flyerSecondsLeft(flyerById(s.id))));
  const fixed = srchFixed(v.q);
  return json({ q: v.q, country, ...plan, ...(fixed ? { fixed } : {}), ai_fallback: srchAiOk(v.q), ...(srchRerankOn(env) ? { rerank: true } : {}) }, 200, { "cache-control": "public, max-age=" + age });
}

// GET /api/search/shop?q=&c=&shop=  -> { shop, name, status, items }
// status: ok (items found), none, robots, blocked, busy, error
async function apiSearchShop(req, env, ctx) {
  const sp = new URL(req.url).searchParams;
  const v = srchClean(sp.get("q")); if (v.error) return json({ error: v.error }, 400);
  const country = srchCountry(sp.get("c") || srchVisitorCc(req)); if (!country) return json({ error: "Choose South Africa or the UK." }, 400);
  const shop = cmpShopById(sp.get("shop") || "");
  // Flyer deals: from memory, no shop fetch, no cache (so nothing shows after the flyer ends).
  if (shop && shop.flyer) {
    if (country !== "ZA") return json({ error: "unknown shop" }, 400);
    const f = flyerById(shop.id);
    if (!flyerActive(f)) return json({ shop: shop.id, name: shop.name, status: "ended", items: [], flyer: true }, 200, { "cache-control": "no-store" });
    const items = flyerSearch(f, v.q);
    return json({ shop: shop.id, name: shop.name, status: items.length ? "ok" : "none", items, flyer: true, label: f.label, fine: f.fine, checked_at: now() }, 200, { "cache-control": "public, max-age=" + Math.min(300, flyerSecondsLeft(f)) });
  }
  if (!shop || !srchPlan(v.q, country).shops.some((s) => s.id === shop.id)) return json({ error: "unknown shop" }, 400);
  const base = { shop: shop.id, name: shop.name };
  const key = srchCacheUrl(shop.id, country, v.q);
  const hit = await srchCacheGet(key);
  // A short "pending" entry means another visitor already started this shop: treat it as slow so we do not stampede.
  if (hit) return json(hit.status === "pending" ? { ...base, status: "slow", items: [], cached: true } : { ...hit, cached: true });
  if (!isE2E(req, env) && await cmpIpLimited(env, srchIp(req))) return json({ ...base, status: "busy", items: [] }, 429);
  const rb = await cmpRobotsOk(env, shop);
  if (rb === false) { const out = { ...base, status: "robots", items: [], checked_at: now() }; await srchCachePut(key, out, 6 * 3600); return json(out); }
  if (rb === "retry") return json({ ...base, status: "error", items: [] });
  if (await cmpShopBusy(env, shop)) return json({ ...base, status: "busy", items: [] });
  let list, status = "ok", timer = null;
  // AB-43: the page waits SRCH_TIMEOUT at most. A slower shop goes on in the background (ctx.waitUntil) and its
  // answer is kept in the cache, so the next search (or Search again) shows it at once.
  const t0 = Date.now();
  const run = CMP_SEARCH[shop.kind](shop, srchShopQ(v.q));
  try {
    list = await Promise.race([run, new Promise((_, no) => { timer = setTimeout(() => no(new CmpError("timeout", "slow")), SRCH_TIMEOUT); })]);
  } catch (e) { status = e instanceof CmpError && e.kind === "blocked" ? "blocked" : e instanceof CmpError && e.kind === "slow" ? "slow" : "error"; }
  finally { clearTimeout(timer); }
  if (status === "slow") {
    // Write pending first, then fill: a concurrent Promise.all let fill finish before pending and
    // overwrite ok/none/error with pending for 20 s when run settled just after the timeout.
    const fill = (async () => {
      await srchCachePut(key, { ...base, status: "pending", items: [], checked_at: now() }, 20);
      try {
        const l = await run;
        const items = srchFilter(v.q, shop, l, {});
        await srchCachePut(key, { ...base, status: items.length ? "ok" : "none", items, checked_at: now() }, SRCH_TTL);
      } catch { await srchCachePut(key, { ...base, status: "error", items: [], checked_at: now() }, 60); }
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(fill); else fill.catch(() => {});
    return json({ ...base, status: "slow", items: [] });
  }
  if (status !== "ok") return json({ ...base, status, items: [] });
  const info = {};
  let items = srchFilter(v.q, shop, list, info);
  // AB-49: few products with every word: ask the shop once more with fewer words (not a slow shop, only with
  // time left, and only when the shop limit allows it). Those products show as close matches.
  const more = shop.slow ? null : srchMoreQ(v.q, items);
  if (more && Date.now() - t0 < SRCH_TIMEOUT - 3000 && !(await cmpShopBusy(env, shop))) {
    let t2 = null;
    try {
      const l2 = await Promise.race([CMP_SEARCH[shop.kind](shop, more.q).catch(() => []), new Promise((_, no) => { t2 = setTimeout(() => no(new CmpError("timeout", "slow")), Math.max(1000, SRCH_TIMEOUT - (Date.now() - t0))); })]);
      items = srchFilter(v.q, shop, list.concat(l2 || []), Object.assign(info, { loose: more.loose }));
    } catch {} finally { clearTimeout(t2); }
  }
  const out = { ...base, status: items.length ? "ok" : "none", items, checked_at: now() };
  if (info.hidden) out.hidden = info.hidden;
  const put = srchCachePut(key, out, SRCH_TTL);
  if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  return json(out);
}

// ---------- AB-49: optional AI order for a search with low rule confidence ----------
// POST /api/search/rerank { q, c, items: [{ t, p, s }] }  -> { order: [indexes, best first], by, ms }
// Off unless SEARCH_RERANK = "on". Free models only: the OpenRouter free models (at most SRCH_RR_OR_DAILY of the
// shared AS_OR_DAILY answers a day), then Workers AI (at most SRCH_RR_AI_DAILY of AS_AI_DAILY). The AI only puts
// the products in a new order: it never adds, removes or changes a product or a price. No answer: the rules' order.
const SRCH_RR_N = 30, SRCH_RR_MS = 4000;
const SRCH_RR_OR_DAILY = 15, SRCH_RR_AI_DAILY = 150;
const SRCH_RR_SYSTEM = "You sort shop search results. You get a search and a numbered list of products (name | price | shop). "
  + "Put first the products that ARE the thing the person searched for, best match first. Put last parts, spare parts, add-ons, accessories, "
  + "toys, pet products, books and other kinds of products. Reply with only one JSON object: {\"order\":[numbers]} with every number once.";
const srchRerankOn = (env) => String((env && env.SEARCH_RERANK) || "").toLowerCase() === "on";
let srchRrMem = { day: "", or: 0, ai: 0 };
const srchRrKey = (day) => `https://search-cache.eish.veldwire.com/rerank-day/${day}`;
async function srchRrBudget() {
  const day = new Date(now()).toISOString().slice(0, 10);
  if (srchRrMem.day !== day) srchRrMem = { day, or: 0, ai: 0 };
  const c = await srchCacheGet(srchRrKey(day));
  if (c) { srchRrMem.or = Math.max(srchRrMem.or, Number(c.or) || 0); srchRrMem.ai = Math.max(srchRrMem.ai, Number(c.ai) || 0); }
  return srchRrMem;
}
async function srchRrUse(kind) { srchRrMem[kind]++; await srchCachePut(srchRrKey(srchRrMem.day), { or: srchRrMem.or, ai: srchRrMem.ai }, 2 * 86400); }
function srchRrReset() { srchRrMem = { day: "", or: 0, ai: 0 }; }   // tests
// The AI answer as a full order of 0..n-1 (numbers from 1 in the answer), or null
function srchRrOrder(obj, n) {
  if (!obj || !Array.isArray(obj.order)) return null;
  const out = [], seen = new Set();
  for (const x of obj.order) { const i = Number(x) - 1; if (Number.isInteger(i) && i >= 0 && i < n && !seen.has(i)) { seen.add(i); out.push(i); } }
  if (out.length < Math.min(3, n)) return null;
  for (let i = 0; i < n; i++) if (!seen.has(i)) out.push(i);
  return out;
}
async function apiSearchRerank(req, env) {
  if (!srchRerankOn(env)) return json({ error: "off" }, 404);
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body; try { const t = await req.text(); if (t.length > 32768) return json({ error: "too large" }, 413); body = JSON.parse(t || "{}"); } catch { return json({ error: "bad request" }, 400); }
  const v = srchClean(body && body.q); if (v.error) return json({ error: v.error }, 400);
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, SRCH_RR_N)
    .map((x) => ({ t: String((x && x.t) || "").replace(/[\u0000-\u001f|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160), p: Number(x && x.p) || 0, s: String((x && x.s) || "").replace(/[\u0000-\u001f|]/g, " ").slice(0, 40) }));
  if (items.length < 3 || items.some((x) => !x.t)) return json({ error: "bad request" }, 400);
  if (!isE2E(req, env)) { const lim = await asRateLimited(env, srchIp(req)); if (lim) return json({ error: AS_RL_MSG[lim], limited: lim }, 429); }
  const user = "Search: " + asAiText(v.q) + "\nProducts:\n" + items.map((x, i) => `${i + 1}. ${x.t} | ${x.p} | ${x.s}`).join("\n");
  const key = `https://search-cache.eish.veldwire.com/${SRCH_VER}/rerank/${encodeURIComponent(srchKey(v.q))}/${await sha256(user)}`;
  const hit = await srchCacheGet(key);
  if (hit) return json({ ...hit, cached: true });
  const t0 = now(), keys = (o) => Array.isArray(o.order) && o.order.length <= 60;
  const b = await srchRrBudget();
  let res = { obj: null, why: "sub-cap" };
  if (b.or < SRCH_RR_OR_DAILY) { res = await asOrCall(env, SRCH_RR_SYSTEM, user, 140, keys, SRCH_RR_MS - 1200); if (res.obj) await srchRrUse("or"); }
  if (!res.obj && b.ai < SRCH_RR_AI_DAILY && now() - t0 < SRCH_RR_MS - 700) { res = await asCfCall(env, SRCH_RR_SYSTEM, user, 140, keys, SRCH_RR_MS - (now() - t0), SRCH_RR_MS); if (res.obj) await srchRrUse("ai"); }
  const order = srchRrOrder(res.obj, items.length);
  const out = { order: order || items.map((_, i) => i), by: order ? res.model : "rules", why: order ? "ok" : res.why || "bad answer", ms: now() - t0 };
  if (order) await srchCachePut(key, out, SRCH_TTL);
  return json(out);
}
