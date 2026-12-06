# Deal or Dud product search review

Deal or Dud helps a South African shopper identify the product they mean, find stores that can sell it and use price history to decide whether to buy. A parent searching for a sleeping bag and a shopper checking a Takealot link enter at different stages of that decision. A low price is persuasive only when the item, variant, seller coverage and comparison period are clear.

Reviewed the public Worker and commit `d12482a` on 6 December 2026 SAST. The live results below describe production before this PR. I used the public plan and per-shop endpoints, sampled every enabled SA and UK adapter, inspected Loot’s public listing data, and used Chrome at 320, 390 and 1440 CSS pixels. Timings are individual observations. The regression suite uses fixed listings and makes no retailer calls. S is a small isolated change, M spans components or needs catalogue validation, L needs a new integration or ongoing data collection.

## 1. Category detection and shop routing

| Finding and location | Cause and shopper impact | Fix and effort |
|---|---|---|
| Unknown means electronics. `src/search.js · srchPlan` and `src/compare.js · CMP_SHOPS, cmpCatOf` | Both `2 person tent` and the invented model `zorbix 3000` produced a null category and nine ZA shops. The “broad” test accepted any retailer selling electronics, appliances or homeware. Evetech, Computer Mania, Matrix and First Shop qualified. | **Quick win, fixed (S).** Search recognises tent, tarp, sleeping bag, cooler box and camping chair/stove/lantern queries. Outdoor gear goes to Takealot and Loot in ZA. Unknown queries use these marketplaces plus Bash, or Fenwick in GB. Brand gates remain. “Computer” itself now reaches computer shops. A UK outdoor search currently has no configured seller. |
| A flat first-match rule confuses product and modifier. `src/compare.js · cmpCatOf`, `src/assist.js · asRules, asPairs` | “Baby monitor” matches computer gear before the baby department, “kettle braai” matches appliances, and “first aid kit” has no health route. Ask AI has its own category vocabulary and inherits shop choices for its expanded queries. | **Follow-up (M).** Add phrase-level product types and explicit competing-intent cases before changing the shared classifier. Route a first-aid kit to pharmacies with enabled adapters, preserve baby vs adult sleeping bags, and distinguish a kettle braai from an electric kettle. Measure shop recall alongside top-three relevance. |

The public plan and per-shop results can be inspected directly. [Tent plan](https://eish.veldwire.com/api/search?q=2+person+tent&c=ZA) · [Loot sleeping bags](https://eish.veldwire.com/api/search/shop?q=sleeping+bag&c=ZA&shop=loot) · [Takealot coolers](https://eish.veldwire.com/api/search/shop?q=cooler+box+30l&c=ZA&shop=takealot)

## 2. Shop coverage

**19 SA adapters and nine UK adapters are enabled.** All 19 SA adapters and eight UK adapters returned listings in at least one sample. Robert Dyas returned `blocked`. “Returned listings” measures a working name-search path at that time. Loot’s successful response illustrates why relevance must be measured separately. A later batch of Takealot requests also returned `blocked`.

`src/shops.js · SHOP_LIST` and `src/features.js · apiShops` describe pasted-link price readers. `src/compare.js · CMP_SHOPS, CMP_SEARCH, CMP_NOT_SEARCHED` and `src/search.js · srchPlan` control name search. The shop dialog previously showed history coverage alone. **Quick win, fixed (S)** in `apiShops` and `public/index.html · openShops`. Each listed shop now explains how to use it, including searches via Bash. Outdoor searches name Outdoor Warehouse and Sportsmans Warehouse as link-only and identify blocked general retailers. **Follow-up (M)** for a directory covering both registries with independently dated health per capability. **Follow-up (L)** for an agreed outdoor catalogue feed or approved search integration. Preserve retailer opt-outs.

### Enabled name-search adapters

The query in each row produced listings through `/api/search/shop` unless an exception is shown. “MTB” was a useful control after “bike helmet” returned `none` at several bike shops.

| Country | Shop | Query sampled |
|---|---|---|
| ZA | Takealot | 2 person tent |
| ZA | Loot | sleeping bag, first aid kit, tarp (irrelevant listings included) |
| ZA | Evetech | RTX 5060 (laptop returned none) |
| ZA | Computer Mania, Matrix Warehouse, First Shop | laptop |
| ZA | Hirsch’s | kettle |
| ZA | Bash (TFG) | sneakers |
| ZA | PUMA ZA | puma shoes (brand-gated) |
| ZA | Edgars | dress |
| ZA | Exclusive Books | paperback |
| ZA | Norman Goodfellows | whisky |
| ZA | Olympic Cycles, Mellow Velo, Dville Cyclery | MTB |
| ZA | Bicycle Power | smart trainer |
| ZA | Evo Bikes | bike helmet |
| ZA | Pick n Pay | Coca Cola |
| ZA | Clicks | toothpaste |
| UK | allbeauty | perfume |
| UK | Escentual | eau de parfum |
| UK | Fenwick | kettle |
| UK | Robert Dyas | kettle — blocked in the sample |
| UK | Peter Tyson | speaker |
| UK | Morrisons | cheese |
| UK | Cyclestore | MTB |
| UK | Biketart, 99 Bikes UK | bike helmet |

### Remaining shops and channels

These rows cover every remaining entry in the 75 working-link and 53 blocked-link registries, plus the flyers, aliases and additional reviewed shops. Link status comes from the repository’s reader inventory. This audit did not recheck all 128 product-page readers. Fenwick, Escentual and allbeauty have name-search adapters outside the 75-shop link directory.

| Country and capability | Shops |
|---|---|
| ZA · shared Bash catalogue, no independent adapter | Sportscene, Totalsports, Markham, Foschini, American Swiss. Zando, Volpes and hi-online are also Bash host aliases. A Bash result can be from another brand in that catalogue. |
| ZA · pasted links work, no name adapter | **Outdoor Warehouse, Sportsmans Warehouse**, Cape Union Mart, OneDayOnly, Bob Shop, Mr Price, Cotton On ZA, Faithful to Nature, @home, Mr Price Home, Coricraft, NetFlorist, Sheet Street, Absolute Pets, Miladys, Bargain Books, Poetry, Mr Price Sport. @home has a Bash-powered price reader on its own domain. |
| ZA · pasted links work, search unavailable or disabled | Cycle Lab (search redirects), Woolworths, Yuppiechef and Cashbuild (search restrictions), Checkers / Sixty60 and Shoprite (browser search), Superbalist, Ackermans, Pep, Studio 88, Toys R Us ZA, Babies R Us ZA and OK Furniture (adapters disabled for robots rules). |
| ZA · blocked-link inventory, no enabled name search | **Makro, Game**, Amazon South Africa, Temu South Africa, Shein South Africa, Truworths, Zara ZA, Dis-Chem, Incredible, HiFi Corp, Wootware, iStore, Titan Ice, Samsung ZA, Builders, Leroy Merlin ZA, Lewis, Russells, Bradlows, Baby City, Petheaven, Weylandts, adidas ZA, Chamberlains. |
| ZA · printed offers only during validity | Food Lover’s Market, SPAR & TOPS, Shoprite flyer, Pick n Pay flyer. Matching happens in memory for region/date-limited stock. Pick n Pay also has the online adapter above. |
| UK · pasted links work, no enabled name adapter | M&S, JD Sports, Overclockers UK, Wickes, Lookfantastic, IKEA UK, Dunelm, Apple UK, Samsung UK, Richer Sounds, Box.co.uk, Cult Beauty, Lakeland (configured adapter disabled for robots rules). |
| UK · blocked-link inventory, no enabled name search | Amazon UK, Argos, Currys, John Lewis, AO, Very, Boots, Superdrug, Tesco, Sainsbury’s, Asda / George, ASOS, Selfridges, Ebuyer, Scan, Halfords, B&Q, Screwfix, GAME UK, Smyths, Sports Direct, Wiggle, Waterstones, Ocado, eBay UK, Debenhams, Wayfair UK, Notino UK, Kurt Geiger. |
| Germany · pasted link only | MediaMarkt Germany. Name search supports ZA and GB. |
| Previously investigated, no enabled name search | ZA: Cajees. UK: Waitrose, Iceland, Sigma Sports, Merlin, Tweeks, Tredz, Leisure Lakes, Pedal On, Westbrook, Mantel, Hughes, Appliances Direct, Marks Electrical, Electricshop, Hamleys, The Toy Shop, Sevenoaks. |

## 3. Matching

| Finding and location | Cause and evidence | Fix and effort |
|---|---|---|
| Equivalent capacities and spelling diverge. `src/search.js · srchWords, srchTokens, srchHasTok`, `src/compare.js · cmpNorm, cmpWords` | Digit-letter hyphens survived tokenisation. `2-man`, `2P`, `30-litre` and `30L` could describe the same listing with different tokens. Takealot returned one row for “dome tent 2 person”, four for “2 person tent”, and none for “cooler box 30l”. | **Quick win, fixed (S).** Compare common litre spellings, grey/gray and numeric occupant forms symmetrically. Interpret “2P” as people only alongside “tent”. Tests keep 3L, 30ml and 300L distinct from 30L. |
| Retrieval and ranking have separate limits. `srchShopQ, srchHasTok`, `src/compare.js · CMP_SEARCH` | All unique query words must survive. Order is already free locally, but each retailer sees one ordered phrase and returns a short prefix (e.g. 12 at Loot, 10 Shopify suggestions). Local improvements cannot recover rows outside that pool. Plural handling covers simple s/es with a length gate, missing short nouns and changes such as “battery/batteries”. Tech aliases outnumber local-language and household synonyms. | **Follow-up (M).** On zero relevant candidates try one simpler query, e.g. “cooler box” or “dome tent”, at searchable shops. Reapply original capacity, brand, model and pack constraints. Try a small curated dictionary (“pram/stroller”, “tarp/tarpaulin”) before paying for expansion. Cache the raw pool by shop and exact upstream query. |
| A warm result could answer a different query. `src/search.js · srchKey, srchCacheUrl` | The cache discarded stopwords and repeats even though shops received them. “case for switch” and “case switch” shared a key. More aggressive unit aliases would worsen collisions. | **Quick win, fixed (S).** Key normal search by the case/space-normalised outbound phrase and version the filtered cache. Preserve spelling-fix reuse. |

## 4. Wrong products and ranking

| Finding and location | Cause and evidence | Fix and effort |
|---|---|---|
| Pet beds, books and suction cups pass title matching. `src/compare.js · CMP_SEARCH.loot`, `src/search.js · srchFilter, srchGenAcc` | All three reported failures reproduced. Loot’s `cat=b` means “All Departments”. It marks the first-aid book/card listings as `Book` even when the title has no book word. Cat beds arrive in “Blankets”, suction cups in “Jacks & Stands”. A real tarp came back under “Furniture Sets/Marketplace”. A strict department whitelist would discard it. | **Quick wins, fixed (S).** Carry Loot’s book type into existing media ranking. Recognise suction cups as accessories and exclude explicitly named pet beds/pet sleeping bags for a human sleeping-bag query. Explicit pet and fitting searches still work. Books and fittings can still appear when the shop has no better item. |
| A rank group sorts purely by price. `srchFilter`, `public/result.js · search/render`, `src/assist.js · asHeadNouns, asAiPick` | Tokens anywhere in a title qualify. A brush can match “braai grid”. The generic accessory gate differs from device detection. The assistant’s stray check works on a separate candidate path and uses the last meaningful token as a noun, which can be “person”. Normal search caps eight per shop before global sorting; displaying 30 cannot restore discarded candidates. | **Follow-up (M).** Identify the requested object separately from use or compatibility (“grid” vs “brush for grid”), then rank same-type listings by verified constraints, availability and price. Separate related items behind a disclosure. Keep explicit accessories discoverable and bundle heads intact. |

## 5. Slow shops, partial coverage and caching

| Finding and location | Cause and evidence | Fix and effort |
|---|---|---|
| An outage read like an inventory claim. `public/result.js · search/render` | The API has distinct slow/busy/blocked/error/robots statuses. The UI names slow shops, but below up to 30 cards. With every shop unavailable it said “no products in stock”. Zero planned shops also qualified as “answered”. Automatic AI fallback could return before the final coverage line was rendered. | **Quick win, fixed (S).** Build coverage text before fallback, require an actual inventory answer for automatic AI, and show a retry/link message when no shop finished. **Follow-up (S).** Put “2 shops answered · 1 timed out” above results, with a disclosure and a retry for the incomplete shop. |
| Several deadlines, no automatic re-read of late results. `src/search.js · apiSearchShop, srchCachePut`, `src/compare.js · cmpFetch, cmpRobotsOk`, `public/result.js · search, rcPut` | The 8s timer starts **after** robots/rate-limit work. Loot allows a 15s fetch. Late success can populate the 20-minute edge cache via `waitUntil`; the current page never consumes it automatically. The session cache keeps completed answers for 8 minutes. Transient failures retry on the next search. Fast and empty results are cached alike. In this sample Loot answered in 3.1–3.4s; the existing delayed-adapter test exercises the slow path. | **Follow-up (M).** Use an end-to-end deadline, retain checked time and hidden counts on late success, distinguish timeout from upstream rejection, and offer one bounded re-read of missing shops. Expose last-checked time on cached results. Avoid raising everybody’s wait time. |
| A parser failure can look like no stock. `CMP_SEARCH.loot`, Magento and Shopify adapters | An absent or changed product-array path defaults to an empty array. The normal endpoint then caches `none`. A legitimately empty array and a changed upstream response need different outcomes. | **Follow-up (S per adapter).** Validate the expected envelope, return `error` on schema drift and reserve `none` for successful empty/filtered lists. Add one empty and one malformed fixture per adapter. |
| Request pacing and redirects can consume the time budget. `cmpRobotsRules, cmpShopBusy, cmpFetch` | Loot’s published robots file requested a 10s crawl delay at review time. Loot lacks the slow flag, and even the slow limiter allows a burst within its minute bucket. Same-host redirects recurse without the one-hop limit in the comment. | **Follow-up (M for pacing, S for redirects).** Space outbound requests per origin, reuse cached raw responses across search modes, honour an advertised retry interval, and pass a redirect/deadline budget through the reader. [Loot’s published rules](https://www.loot.co.za/robots.txt) |

## 6. Colour, size and specifications

`src/search.js · srchFilter` treats “grey”, “waterproof” and “2000mm” as required title tokens. The PR handles grey/gray spelling, and the existing numeric normaliser joins “2000 mm”. A blue item can still match through an unrelated grey accessory in the title. A grey tent whose waterproof rating appears only in specifications still disappears. `src/compare.js · cmpAttrs` extracts some colour/size attributes for same-product comparison. `src/assist.js · asRules, asCandidates, asModelKey` favours electronic specs and removes colours when grouping models. Neither path proves a tent’s hydrostatic-head rating from a generic dimension.

**Follow-up (M).** Extract exact colour/variant and unit-bearing values from structured retailer fields with their labels. Separate exact size from a requested minimum and a preferred colour from a required one. Display “2-person · grey · waterproof rating unlisted” when the value is unknown. Count a minimum as met only when a compatible measurement is available. Preserve explicit variants through assistant deduplication.

## Phone, desktop and reasons to return

| Surface and location | Observation | Suggested change and validation |
|---|---|---|
| First result on a phone. `public/index.html · .hero, #f, #search` | No horizontal page overflow at 320, 390 or 1440px. At 390×844 the stacked field and CTA were each 358×50px. While three of nine shops had answered, the first card began at y=592; at 320px it began at y=659 and was 232px tall. The home introduction remained above the editable search. | **Quick win, fixed (S).** Reclaim the promotional heading and introduction on phone name-results pages. Keep query editing, mode controls and progress visible. Desktop retains the wide field and side-by-side CTA. |
| Results change under the shopper. `public/result.js · search/render` | Every response sorts again and replaces `#sList.innerHTML`. The low-price label waits for completion but a focused Save/History button can disappear mid-interaction. Footer coverage can move below the fold. | **Follow-up (M).** Key rows by offer URL, preserve focus, announce a concise status, and offer “Show 2 new offers” when inserting above the item being used. Test keyboard focus and touch on a throttled phone as a slower, cheaper shop answers. |
| Ambiguous first action. `public/index.html · boxMode, setMode` | One field accepts a link, a product name and a shopping question, followed by three modes and further AI/search examples. The strongest proof of value, an actual saving against observed history, is below this choice. | **Follow-up (S).** Try “Search a product or paste a shop link”, keep automatic routing, and show one example with a familiar SA item. Compare successful search-to-history visits and abandoned searches on mobile. |
| Give people a reason to reopen a saved item. `public/index.html · renderFavs, recheckFavs`; `src/features.js · apiAlert` | Saved items, daily observations, share links and one-time email target-price alerts already exist. A shopper can have a budget in mind before they have chosen a store. | **Follow-up (M).** Put “Tell me when it drops below R…” on a saved item, prefill a target from observed history, and reuse the existing alert/opt-in flow. A model-level watch across stores needs verified variant identity first (L). Measure alert-to-recheck visits. |
| SA shopping decisions often depend on pack size and fulfilment. `srchFilter`, `public/result.js · search/render`, `src/flyer.js · flyItem` | A lower sticker price can represent fewer nappies, a smaller cooler, a loyalty offer or collection in another region. The flyer cards already show conditions. The ordinary results list offers little help comparing units or location. | **Follow-up (M for unit prices, L for fulfilment).** Show R/100g, R/litre or R/nappy beside the total where pack data is verified. Offer collection/delivery comparisons for a selected area only where a retailer supplies cost and availability. Validate with a grocery pack, a bulky braai and a regional flyer. |

## Plain logic, AI and regression evidence

Keep routing, store capabilities, units, price, stock, pack count, timeouts and cache identity deterministic. A small model is most useful **after** retrieval leaves ambiguous language or several plausible product types. `src/assist.js · asIntent, asAiPick` already expands queries and ranks real listings by ID. Reuse that path in an experiment with one alternate phrase or a bounded rerank of existing candidates. Preserve capacities and must-haves, allow abstention, accept IDs only, and fall back to the deterministic order on delay or invalid output. It cannot create outdoor catalogue coverage. Compare top-three relevance, rejection of cheap confusers, latency and calls per successful search against the rules-only baseline.

`tests/fixtures/search-discovery.json` and `tests/unit/search-discovery.test.mjs` contain 30 shopper queries across camping/first aid, home office, baby, braai, groceries, electronics and cycling. The fixed candidate pools mix public catalogue titles with curated variants and cheaper distractors. Product-type judgements use independent fixture IDs. Each case goes through ZA routing, per-shop filtering/truncation and the same rank/price merge order as the web page. The acceptance criterion is at least one relevant product in the first three. **24/30 at the baseline commit, 30/30 on this branch.** This measures matching on available candidates. It does not predict whether a retailer will supply those candidates today. Track all-three precision and live retrieval coverage separately when comparing larger changes.

Run `node --test tests/unit/search-discovery.test.mjs` for the corpus and its guards. The browser suite also exercises all-slow responses, mobile results, and the existing empty-to-assistant path.

The concurrent review in [PR #72](https://github.com/Taity045/bf-price-check/pull/72) also touches routing, normalisation and slow shops. This branch evaluates those behaviours independently against the same main commit. If combining the work, reconcile the fallback policy and capacity tokens before regenerating the Worker, and run both query sets. This review adds a public-Worker capability census, labelled cross-shop ranking cases, explicit Loot book metadata, an outage state, and measured mobile layout changes.
