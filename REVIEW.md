# Search review: shopping by name and by goal

Branch `review/search-logic`, 6 Dec 2026. This is an independent review of product search (`src/search.js`), the shop searches it uses (`src/compare.js`) and the AI Shopping Assistant (`src/assist.js`). The PR fixes only the clear quick wins (marked **Fixed in this PR**). Everything else is listed here with a fix and an effort size: **S** is under a day, **M** is 1 to 3 days, **L** is a week or more. **Quick win** marks something small and safe that hasn't been done yet.

Evidence comes from the code, from live searches on Takealot, Loot and the specialist shops (recorded in `tests/fixtures/search-queries.json`), and from robots.txt and platform checks on the shops we can't search. The live checks ran from a home connection, not from Cloudflare, so some shops may answer differently to the Worker.

---

## 0. What we're trying to do, and the main gap

**The aim.** A shopper in South Africa (or the UK) should be able to say what they want to *achieve*, not only name a product, and get real products at real prices from shops we're allowed to search. "A weekend camping trip for two", "set up a home office for under R10,000", "we have a baby on the way", "a braai for 20 people": each one should become the handful of products it needs, found at the right shops, with the right kind of product first and the budget respected. Search by product name ("PS5 Slim", "cooler box") is the base that all of this rests on.

**What we have.** Two separate paths:

| Path | What it handles | How |
|---|---|---|
| Search (`/api/search`, `src/search.js`) | A product name | Guesses one category (`cmpCatOf`), picks shops (`srchPlan`), asks each shop's own search, keeps names that contain *every* query word (`srchHasTok`), sorts by rank, then **price** |
| Assistant (`/api/assist`, `src/assist.js`) | One product with a need and a budget ("laptop for coding under R15k") | An AI (or rules) reads it as **one** category out of 10, at most **2** searches, then picks the top 3 of one kind |

**The gap (L).** Nothing in the pipeline can turn a goal into several products. `asRules` ([assist.js:382](src/assist.js#L382)) and the AI prompt `AS_AI_SYSTEM` ([assist.js:466](src/assist.js#L466)) both ask for searches "for the main product", capped at 2. `AS_CATEGORIES` ([assist.js:74](src/assist.js#L74)) is a list of 10 device kinds, and anything else is "other". The picker returns 3 items of one kind. Here is what happens today with no AI, for example when the daily AI limits run out (`AS_OR_DAILY = 45`, `AS_AI_DAILY = 400`):

| Request | Taken by the assistant? | Search sent to shops |
|---|---|---|
| everything I need for a weekend camping trip for two | yes | `everything weekend camping trip` |
| setting up a home office under R10000 | yes | `setting home office` |
| we have a baby on the way, what do we need | **no** (plain search first) | `baby way` |
| braai for 20 people this saturday | **no** | `braai people saturday` |
| I want to start cycling to work | yes | `smart cycling work` (spelling "fix", see 7.1; **fixed in this PR**) |

With the AI on, the same requests become *one* product search ("camping tent"). The other things the goal needs are never searched.

**Proposed design (L, in steps):**
1. **Goal → shopping list.** One small LLM call reads the request into `{ items: [{ need: "tent", search: ["2 person tent", "dome tent"], qty: 1, share: 0.4, must: [], prefer: ["waterproof"] }, …], budget }`. Accept only short words (as `asWordList` already does) and at most about 6 items, and cache it per request. **Rule fallback (M):** a small table of common goals (camping, home office, new baby, braai, back to school, cycling to work, moving house) mapping to their usual items, used when the AI is off or out of its limit. That is cheap and predictable, and it covers the most common goals.
2. **Per item:** run the search path that already exists (routing, shop search, filter). This is why the search fixes below matter: every goal item depends on them.
3. **Per item, rank:** relevance first (section 4.1), then an optional LLM rerank of the top ~20 (the assistant's `asAiPick` already does this for one item).
4. **Basket view:** one best pick per item plus 2 alternatives, a running total against the budget, and the budget split by `share`. Show "we couldn't search X for this" per item.
5. **Detection:** `AS_ASK_RE` ([assist.js:78](src/assist.js#L78)) misses goal phrasing ("…on the way", "going camping this weekend", "for 20 people"). Add goal patterns so these skip the failed plain search and go straight to the assistant. Today they cost a failed search, then the AI fallback.

The regression set includes these four goals as `todo` tests (`tests/unit/search-queries.test.mjs`). They pass once goals are split into items.

---

## 1. Category detection and shop routing

### 1.1 An unknown category went to computer shops: **Fixed in this PR**
- **Where:** `srchPlan` ([search.js:208](src/search.js#L208)), `SRCH_BROAD` ([search.js:24](src/search.js#L24)).
- **Root cause:** when `cmpCatOf` found no category, the plan asked the general shops *and* every shop selling `electronics`, `appliances` or `home`. That meant Evetech, Computer Mania, Matrix, First Shop, Hirsch's, Bash and Edgars got "2 person tent", "acoustic guitar" and "yoga mat". The assistant inherits the same plan (`asPairs`), so 4 to 5 of its 10 shop searches were wasted.
- **Fix made:** an unknown category goes to the general shops (Takealot, Loot) only. The device shops are still asked when the query names a device maker from `AS_BRANDS` ("samsung", "russell hobbs"). Makro and Game sell everything, so they're now marked `general` in `CMP_NOT_SEARCHED` and named as "can't search" for any query.
- Two assistant tests mocked Computer Mania as the only shop that answers "camping tent" and "acoustic guitar", so they depended on the bug. They now also mock Takealot.

### 1.2 The category comes from the first keyword that matches; the other words are ignored (M)
- **Where:** `cmpCatOf` and `CMP_CATS` ([compare.js:272-307](src/compare.js#L272)), shared by search *and* the compare flow for pasted links.
- **Root cause:** the regexes are tried in a fixed order and the first match wins. "camping gas stove" matches `stove` (appliances) and goes to Computer Mania, First Shop and Hirsch's. "baby monitor" matched `monitor` (computer) before the baby pattern.
- **Fixed in this PR (part):** a later category wins when it names the *same words more exactly*. "baby monitor" ⊃ "monitor" now goes to baby, and the same goes for "camping cot" and "car seat cover". The rule only uses phrases that contain the first match, so "baby shampoo" and "coffee machine" are unchanged.
- **Still to do:** score every category and allow more than one ("camping gas stove" = outdoor + appliances), then ask the union of their shops. **LLM option:** one cheap classification per new query, cached by `srchKey`, with the regexes as fallback. Worth it because the category decides which shops are asked.

### 1.3 Missing categories (S each)
There's no category for outdoor/camping, sport, DIY and hardware, garden, pets, stationery, auto or party. These all count as unknown. With 1.1 fixed, an unknown query now goes to the general shops, which is the right fallback. Add a category once a searchable shop sells it (see section 2). Until then, a category would still help users: `notSearched` could name the relevant specialists we can't search (Cape Union Mart, Outdoor Warehouse and Sportsmans Warehouse for outdoor).

### 1.4 Shop slots are capped (S)
`SRCH_MAX_SHOPS = 12`, and the assistant gets `AS_PAIRS = 10` split 6/4 across 2 searches. Wrong routing (1.1, 1.2) used slots that should have gone to the right shops. Revisit the caps once goals produce several searches (section 0).

---

## 2. Shop coverage (South Africa)

**Root cause of the confusion:** the Shops dialog lists `SHOP_LIST.works` (from `src/shops.js`), which means "a pasted link can be checked". Users read it as "searchable". Outdoor Warehouse and Sportsmans Warehouse are on it but have no name search. **Quick win (S):** show two columns in the dialog, "Check a link" and "Search by name".

| Shop | Search by name | Sells (routing) | Pasted link works |
|---|---|---|---|
| Takealot | yes (public API) | everything | yes |
| Loot | yes (search page data) — weak results, see 4.4 / 5.1 | everything | yes |
| Evetech | yes | computer, electronics | yes |
| Computer Mania | yes (Shopify) | computer, electronics, appliances | yes |
| Matrix Warehouse | yes (Shopify) | computer, electronics | yes |
| First Shop | yes (Shopify) | computer, electronics, appliances | yes |
| Hirsch's | yes (Magento) | appliances, electronics | yes |
| Bash (TFG: Sportscene, Totalsports, Markham, Foschini…) | yes (VTEX) | fashion, beauty, electronics, home | yes |
| Edgars | yes (Shopify) | fashion, beauty, home | yes |
| PUMA ZA | yes (brand only) | fashion | yes |
| Exclusive Books | yes (Shopify) | books | yes |
| Norman Goodfellows | yes (Shopify) | liquor | yes |
| Olympic Cycles, Mellow Velo | yes (Shopify) | cycling | yes |
| Dville Cyclery, Bicycle Power, Evo Bikes | yes (WooCommerce) | cycling | yes |
| Pick n Pay | yes (slow: 10 s crawl delay) | groceries, beauty, baby, liquor | yes |
| Clicks | yes (slow: 10 s crawl delay) | groceries, beauty, baby | yes |
| Food Lover's, PnP, SPAR, Shoprite flyers | in-store flyer deals only (while valid) | groceries | n/a |
| OK Furniture, Toys R Us, Babies R Us, Superbalist, Studio 88, Ackermans, Pep | no: robots.txt disallows the search we'd use | | yes |
| Cycle Lab | no: its search doesn't work for tools | cycling | yes |
| Woolworths | no: robots.txt | | yes |
| Checkers, Shoprite | no: results only load in a browser behind a bot check | | yes |
| Makro | no: bot check (PerimeterX), robots.txt disallows `/search` | | no |
| Game | no: robots.txt `Disallow: /search*` | | no |
| Dis-Chem | no: refuses our requests (403) | | no |
| Amazon South Africa | no: captcha | | no |
| **Outdoor Warehouse** | **no.** Magento, but search runs in the browser through Algolia; robots.txt has no search rule | | yes |
| **Sportsmans Warehouse** | **no.** Same as Outdoor Warehouse (Algolia). The code comment says its robots.txt blocks search, which is no longer true | | yes |
| Cape Union Mart | no: answers 202 with an empty page (bot gate) | | yes |
| Yuppiechef | no: robots.txt `Disallow: /search*` | | yes |
| Cashbuild | no: robots.txt disallows search | | yes |
| Builders | no: robots.txt `Disallow: /search*` (not on the link list) | | no |
| Incredible, HiFi Corp | no: GraphQL 403, robots.txt disallows `/catalogsearch/` | | no |
| Faithful to Nature | no: GraphQL blocked | | yes |
| OneDayOnly, Bob Shop, Mr Price, Mr Price Home, @home, Coricraft, Cotton On, NetFlorist, Sheet Street, Absolute Pets, Miladys, Bargain Books, Poetry, Mr Price Sport | no: link only (no search adapter) | | yes |

**Candidates to add (verify from the Worker first, because these checks ran from a home IP):**
- **Baby City (S).** Magento GraphQL answers `products(search:)` with real products. robots.txt only disallows `/catalogsearch/`. Adds a baby specialist, which helps baby goals.
- **Leroy Merlin (S).** Same GraphQL behaviour, same robots rules. Adds DIY, garden, braai and outdoor.
- **Outdoor Warehouse and Sportsmans Warehouse (M).** Their pages query Algolia with a public search-only key. Calling it the way their own page does would work technically, but it's the shop's third-party search account, so check their terms or ask them first. This is the only way to get real outdoor coverage.
- Makro and Game: their robots.txt says no, so don't.

---

## 3. Matching

### 3.1 Same thing, written another way: **Fixed in this PR**
- **Where:** new `srchCanon` ([search.js:193](src/search.js#L193)), used by `srchWords` and `srchTokens` (matching only; the words sent to the shop are unchanged).
- **Root cause:** "2 person tent" required the tokens `2` and `person`. Real titles say "2-Person", "2P", "2 People", "2-Man" or "2-3 Person". "30l" needed the token `30l`, while titles say "30 Litre", "30lt" or "30-Ltr" (`cmpNorm` joins the number to the unit but keeps the unit's spelling).
- **Fix made:** people forms → `N person` ("man"/"men" only as "2-man" or before tent/boat words, so "Air Max 90 Men" stays men's); `N-M person` ranges match both numbers; litre spellings → `Nl`; number-hyphen-word is split ("4-Slice"); gray → grey. A bare number also matches a size written with it (`29"`, `29x2.1`, `29er`). Live result: Takealot's "2 person tent" went from 4 kept products to 9.

### 3.2 Plurals and joined words: **Fixed in this PR**
- **Where:** `srchHasTok` ([search.js:253](src/search.js#L253)).
- **Root cause:** plurals were only allowed for words of 4 or more letters (so "bag" didn't match "bags", and "box" didn't match "boxes"), with no y/ies. Joined words only worked one way: "coolerbox" found "Cooler Box", but "cooler box" didn't find "Coolerbox".
- **Fix made:** plurals for words of 3 or more letters, plus y↔ies. Two adjacent query words also match one joined title word.

### 3.3 Every word is required, including sizes and describing words (M)
- **Where:** `srchHasTok` / `srchFilter` ([search.js:367](src/search.js#L367)).
- **Root cause:** an AND over all query words. "cooler box 30l": Takealot returned 12 real cooler boxes (25, 26, 28 and 45 L) and all 12 were dropped. "29 inner tube" drops "Bicycle Tube 29 x 2.125" because it doesn't say "inner". Colours and specs behave the same way (section 6).
- **Fix:** two tiers. The *required* words are the main noun (the last naming word, `srchHead` added in this PR) plus any brand or model the user named. All other words *raise the rank* when present. Sizes rank by closeness (show "closest sizes to 30 L" when nothing is exact). Show an "exact matches" / "close matches" split in the UI. Tracked as a `todo` test ("cooler box 30l").
- **LLM option:** query expansion. One call (cached per query) returns 2 or 3 phrasings the shops use ("cooler box 30l" → "cooler box", "coolbox 30 litre", "ice chest"). Send the first to the shop and use all of them to match.

### 3.4 Synonyms (S logic / M with LLM)
There's no synonym table. Common South African pairs that miss today: braai/bbq/barbecue, nappies/diapers, pram/stroller/pushchair, torch/flashlight, takkies/sneakers, dummy/pacifier, cot/crib, cool box/cooler box/ice chest, gas bottle/gas cylinder. **Quick win:** a single-word synonym table checked in `srchHasTok` (like `srchPlural`). Longer tail: LLM query expansion (3.3).

### 3.5 Word order: fine
Matching uses a set of words, so "dome tent 2 person" and "2 person dome tent" match the same products.

### 3.6 Too few candidates per shop (S)
Each shop search keeps its first 12 results (`slice(0, 12)` in each `CMP_SEARCH` adapter), and the strict filter then removes most of them. `srchFilter` sorts the survivors by price and cuts them to `SRCH_PER_SHOP = 8`, which throws away the shop's own relevance order. **Fix:** ask for 24 where the API allows it, and use the shop's order as the tie-break instead of price.

---

## 4. Wrong matches, filters and ranking

### 4.1 Price is the main sort, so the cheapest wrong thing comes first (M): the biggest ranking issue
- **Where:** `srchFilter` ([search.js:410](src/search.js#L410)) and the page ([result.js:771](public/result.js#L771)) both sort by `rank`, then **price ascending**.
- **Root cause:** within a rank, the cheapest item wins. Parts, add-ons and mismatches are usually cheaper than the product itself, so they rise to the top. Examples: Loot's R539 "Car Tent Suction Cups … Side Tarps" against R859 tarps; R57 air fryer liners against air fryers. The `rank` system (main / other / accessory / media) is a set of hand-written exceptions on top of a price sort.
- **Fix:** a relevance score per product, *then* price. Score parts: main noun present and early in the title; query phrase contiguous; share of query words present; penalties for accessory, pet, toy and media words; title noise (marketplace keyword stuffing). Keep "lowest price we found" as a label on the cheapest *relevant* item, not as the sort order.
- **LLM option (worth it):** rerank the top ~20 merged results per search in one small call, cached 20 minutes per query, grounded by index only as `asAiPick` is ([assist.js:1079](src/assist.js#L1079)). The assistant already does this. For plain search, run it only when the first results are mixed (for example, more than 30% rank > 0).

### 4.2 An accessory check dropped the product itself: **Fixed in this PR**
- **Where:** `srchFilter` `wantAcc`.
- **Root cause:** `CMP_ACCESSORY` drops any title with "bag for", "holder for", "lens for", "remote for", "filter for" and similar, unless the query asks for an accessory. But `wantAcc` only knew case, cover, charger, cable, stand, strap, controller, skin and protector. So "laptop bag", "sleeping bag", "phone holder", "camera lens", "water filter" and "tv remote" silently dropped "Laptop Bag for 15.6\"", "Sleeping Bag for Kids" and so on.
- **Fix made:** `wantAcc` now knows every noun that `CMP_ACCESSORY` uses. Covered by a test.

### 4.3 Stray items: pets and "made for": **Fixed in this PR**; toys still to do (S)
- **Fixed:** pet items ("Pet Sleeping Bag", "Dog Tent", "Cat Bed") rank after the products unless the query is for a pet. A title naming the query's main noun only after "for/fits/compatible" ("Suction Cups for Tarp", "Rain Cover for Pram", "Pump for Air Mattress") is ranked as an add-on, while "Tent for 2 People" stays a tent. Suction cups, clips, hooks, buckles, anchors, castors and repair kits are added to the general add-on words.
- **Still to do (Quick win):** toy versions ("Toy Dog in Mini Pram", "Toy Kitchen") should rank after the real products unless the query is for a toy.
- Books and media already rank last (AB-46). "first aid kit" passes.

### 4.4 Loot's own search is weak, and marketplace variants flood its 12 slots (M)
- **Where:** `CMP_SEARCH.loot` ([compare.js:566](src/compare.js#L566)).
- **What we saw:** "2 person tent": Loot has no tents at all, and its own facets show only Books (32). "sleeping bag": 580 hits in Loot's *Outdoor* department, but the first 12 are one pet bed in 12 colour/size variants ("blue bear-L…", "brown bear-M…"). "camping tent": fairy lights and a folding pet tent.
- **Fix:** (a) group Loot marketplace variants (strip the leading `variant-` prefix, then compare the rest) so one product uses one slot. (b) When the category is known, search inside Loot's matching department. The page's facets give the codes: Outdoor `cat=bcwc`, Kitchen & Home `oiw`, DIY `bbqs`, Toys `jzz`, Books `qb`. Both work on `/search`, which robots.txt allows.

---

## 5. Timeouts and silent failures

### 5.1 Loot asks for 10 s between requests, but isn't treated as slow (S; needs a decision)
Loot's robots.txt says `Crawl-delay: 10`. Pick n Pay and Clicks have the same rule and are marked `slow: true` (6 searches a minute across all visitors). Loot isn't marked, so it gets 30 a minute. That's a compliance gap, and it's probably part of why Loot slows down or fails. During recording, Loot failed 2 of 32 searches outright ("wireless mouse", "gas braai"). **Decision needed:** mark it slow (expect more "busy"), or contact Loot.

### 5.2 A slow shop was dropped until the user searched again: **Fixed in this PR**
- **Where:** `apiSearchShop` ([search.js:439](src/search.js#L439)) and `search()` in [public/result.js](public/result.js#L838).
- **Root cause:** the server waits `SRCH_TIMEOUT = 8 s`. A slower shop keeps searching in the background (Loot's own timeout is 15 s) and its answer fills the cache, but the page never asked again. It showed "Too slow to answer now" in small text, and if every other shop had nothing, it went straight to the AI as if the slow shop had nothing either.
- **Fix made:** the page asks a slow shop once more after 7.5 s (by then the background search has finished and the answer is in the cache). It only decides "no results / ask the AI" after that.

### 5.3 No sharing of work in flight (M)
A "slow" answer isn't cached. Every visitor who searches while Loot is slow starts *another* live Loot search, which makes it slower. **Fix:** store a short-lived "pending" marker (about 20 s) in the cache. Later requests for the same shop and query then get "pending" (and retry) instead of starting a new fetch.

### 5.4 Errors aren't retried (S)
A network error or a 5xx from a shop becomes `error` straight away, with no retry. **Quick win:** one retry after about 500 ms for `error` (not for `blocked`/403, and not for robots).

### 5.5 The assistant waits less (S)
`AS_SHOP_TIMEOUT = 5000` ([assist.js:45](src/assist.js#L45)) marks Loot "slow" more often than search does. The background fill helps the *next* visitor. Once goal baskets run several searches, consider a per-item soft wait of 2.5 s plus a hard wait of 8 s for the general shops only.

---

## 6. Attributes: colour and specs

- **Colour.** It isn't parsed: "grey hoodie" requires the word `grey` in the title. Two problems. Shops often keep the colour in the *variant*, not the title, so this gives zero results. And spelling differs: gray/grey (**fixed in this PR**), charcoal/graphite. **Fix (S-M):** read colour words (`CMP_COLOURS` already exists) as a *preference*: rank colour matches first and never filter on colour. For Shopify shops, the variant titles are in the detail read (`CMP_DETAIL.shopify`).
- **Specs.** They aren't parsed: "waterproof 2000mm" requires the literal tokens `waterproof` and `2000mm`. So a 3000 mm tent (better) is dropped, and "PU2000" or "HH 2000mm" are missed. **Fix (M):** a small spec reader for numbers with a direction: "at least" for waterproof rating, mAh, capacity and wattage; "about" for sizes; "at most" for weight when the query says "lightweight". Score in the relevance rank, as in 4.1.
- **LLM option:** the assistant's intent step already returns `mustHave`/`prefer`. For plain searches longer than 3 words, the same step can give `{ colour, specs: [{ name, op, value, unit }] }` to drive the ranking.

---

## 7. Other problems in the logic

1. **The spelling fixer changed everyday words: Fixed in this PR (part).** `srchFixWord` ([search.js:165](src/search.js#L165)) rewrites any unknown word of 5 or more letters that is 1 edit from one of about 500 known words: "start" became "smart". This PR adds a list of everyday words that are never changed. Better (S): use a proper English word list (for example, the 10k most common words) as "known".
2. **Three accessory systems.** `CMP_ACCESSORY` (compare), `SRCH_ACC`/`SRCH_GEN_ACC`/`SRCH_DEVICES` (search) and `AS_CAT.acc`/`AS_PARTS` (assistant) express the same idea in different regex lists. New product kinds need edits in all three. Consolidate into one product-type module (M) before adding goal shopping.
3. **The category regex is shared with compare.** `cmpCatOf` changes affect the shops compared for a pasted link. That's a reason to add tests on both paths for every change (done here).
4. **`srchPlan` runs twice per shop call.** `apiSearchShop` rebuilds the whole plan (including flyer matching) to check the shop id. Cheap to replace with a check of category plus shop (S).
5. **The cache key is the normalised words, but the shop query is the raw form.** "PlayStation 5" and "ps5" share a key but send different words to the shop. Whichever comes first is kept for 20 minutes. Minor.
6. **Rules fallback for "other" requests.** `asRules` keeps the first 4 non-filler words (`everything weekend camping trip`), which is worse than sending the user's own words to the plain search. Until goals are supported (section 0), send the original words.

---

## 8. Where plain logic is enough, and where a small LLM step pays off

| Problem | Plain logic | Small LLM step |
|---|---|---|
| Goal → list of products (0) | A goal table for the top 6 to 8 goals | **Yes.** One call per request, cached. The only way to cover open-ended goals |
| Category and routing (1.2) | Scoring all categories plus the containment rule (done) | Optional classification for queries the rules can't place |
| Spelling, plural, units, people (3.1, 3.2) | **Logic** (done) | No |
| Synonyms (3.4) | A table for common South African pairs | Query expansion for the long tail |
| Hard AND, sizes (3.3) | Two-tier matching plus closest sizes | Expansion helps recall |
| Ranking the right kind first (4.1) | Relevance score | **Yes.** Rerank the top ~20 when results are mixed (as `asAiPick` does) |
| Colour and specs (6) | Colour as a preference; numeric spec reader | Extract structured specs from long queries |
| Timeouts and retries (5) | **Logic** | No |

Costs: the assistant already runs 2 AI calls per request on free OpenRouter models plus Workers AI, with daily limits of 45 and 400. A goal basket should use one plan call plus at most one rerank call *per basket* (all items in one prompt), not one per item.

---

## 9. Regression set

- `scripts/search/queries.json`: 32 real searches (camping, home office, baby, braai, groceries, electronics, cycling). For each, a pattern for "the right kind of product" and one for "the wrong kind".
- `tests/fixtures/search-queries.json`: the live answers from Takealot, Loot and one specialist shop per query, recorded 6 Dec 2026 by `node scripts/search/record.mjs` (it waits 10 s between Loot requests, per Loot's crawl delay). Re-record with the same command, or `node scripts/search/record.mjs "tarp"` for a single query.
- `tests/unit/search-queries.test.mjs` (offline, part of `npm test`). For each query, through the current `srchPlan` and `srchFilter`, merged in the page's order:
  1. the first k products are the right kind (k = 3, or fewer when fewer of the right kind are shown);
  2. when a shop sent a product of the right kind, at least one is shown;
  3. a camping, baby, braai, grocery or cycling query never goes to a computer shop.
- **Results:** 30 of 32 pass. To-do: "cooler box 30l" (3.3) and "camping gas stove" (1.2). Before this PR: "2 person tent", "dome tent 2 person", "sleeping bag", "baby monitor", "29 inner tube" and the routing of every camping, baby and braai query failed too.
- There are also unit tests for each quick win, plus 4 `todo` goal requests (section 0).

## 10. What this PR changes

| Change | Where |
|---|---|
| Unknown category → general shops only (device shops only for a device maker); Makro and Game named for every query | `srchPlan`, `srchDeviceMaker`, `CMP_NOT_SEARCHED` |
| "baby monitor" is baby, not computer: a longer phrase of a later category wins | `cmpCatOf` |
| People, litres, hyphenated sizes, gray/grey, number sizes (`29"`, `29x2.1`) | `srchCanon`, `srchHasTok` |
| Plurals of short words and y/ies; joined words both ways | `srchPlural`, `srchHasTok` |
| Searches for a bag, holder, lens, remote or filter no longer drop "… for …" products | `srchFilter` (`wantAcc`) |
| Pet items and "made for the product" items rank after the products; more add-on words | `SRCH_PET`, `srchHead`, `srchForOnly`, `SRCH_GEN_ACC` |
| Everyday words are not "fixed" ("start" stays "start") | `SRCH_PLAIN` |
| A slow shop is asked once more before the page gives up on it | `public/result.js` (`SLOW_RETRY_MS`) |
| Search cache version `v5` → `v6` | `SRCH_VER` |

Not deployed. Six tests in `tests/unit/price-fix.test.mjs` already fail on `main` (SQLite "column index out of range"). They're unrelated to search and left as they are.

## 11. Suggested order of work

1. Quick wins left: two-column Shops dialog (2), synonym table (3.4), toy ranking (4.3), retry on error (5.4), Loot marked slow or contacted (5.1).
2. Relevance ranking (4.1) and two-tier matching with closest sizes (3.3). These make every goal item better.
3. Loot variant grouping and department search (4.4); request sharing for slow shops (5.3).
4. Goal → shopping list, with the rule table first and the LLM plan second, and the basket view (0).
5. New shops: Baby City, Leroy Merlin; Outdoor Warehouse and Sportsmans Warehouse after checking their terms (2).
