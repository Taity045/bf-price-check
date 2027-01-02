// Loads the worker the same way build.py assembles it (shops.js + worker.js + features.js + daily.js +
// og.js + og_font.js), with small stand-ins for the build-time constants, and adds named exports so unit
// tests can call the pure functions. Nothing here touches the network.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

export const NAMES = [
  "gdTriage", "gdPrivate", "gdLimits", "gdAllowed", "gdAge", "gdAgeRange", "gdGrounded", "gdWhy", "gdSafetyNote", "GD_MSG",
  "SHOP_LIST", "RL", "MAX_TRACKED", "LIVE_CACHE_PREFIX",
  "parsePrice", "parseTextPrice", "readerFor", "readerTarget", "readApi", "readPage", "vtexProduct", "mrpProduct", "pnpProduct", "wooProduct", "sfccRsc", "netflorist", "clicksPage", "absolutePets", "decodeEntities", "symbolCurrency", "tldCurrency",
  "isPrivateIPv4", "isPrivateIPv6", "validateUrl", "resolvesPublic", "canonicalize",
  "parseJsonLd", "parseMeta", "parseAmazon", "parseDataLayer", "parseMainPriceBlock", "parseFallback",
  "pageAmount", "detectBlock", "extractFromHtml", "takealotBarcode", "takealotApi", "getCurrent",
  "sameProduct", "matchShop", "shopFor", "blockedShopFor", "archivedGeoCheck", "ukArchiveShop",
  "rateLimit", "overLimit", "softWrite", "cacheGet", "cachePut", "cacheGetMany", "cacheDel", "cachePurgeProduct", "memCacheReset", "keepGet", "keepPut", "recordCheck", "checkStmt", "EDGE_CACHE_BASE", "CHECK_TTL_MS", "cmpAiReset", "cmpAiBudget", "cmpAiCount", "cmpAiDay",
  "median", "historyPoints", "judge", "sparseEvidence", "cdxQueries", "publicVerdict",
  "priceSignals", "low90Signal", "fakeSpecialSignal", "publicPriceSignals", "psClean",
  "escHtml", "apiGuard", "verdictStmt", "shopScore", "track", "cron",
  "turnstileOn", "turnstileSiteKey", "turnstileSecretKey",
  "laneFor", "hostKey", "nextCheckAt", "pickBatch", "savedDays", "parseRobots", "robotsAllows", "takealotSeeds",
  "ensureDailySchema", "backfillLanes", "runDaily", "dueSeedDept", "refreshSeeds", "dailyHousekeeping", "apiDailyStatus",
  "DAILY_MS", "DAILY_CAPS", "SEED_CAPS", "MAX_FAILS", "MAX_SEEDS", "BOT_UA", "STALE_MS", "CLAIM_MS", "isE2E", "verifyTurnstile", "notifyOwnerOfRequest",
  "mDay", "mHuman", "mClassify", "mCfBot", "mDevice", "mRefDomain", "mTeam", "verifyAccess", "statsData", "statsHtml", "M_CLICKS", "M_MEASURE", "AGG_MEASURE_START", "AGG_BOT_START",
  "archiveKey", "apiPriceFix", "PRICE_FIX_BEFORE", "archiveLookupKeys", "archiveBatchStmt", "archiveRowsFor", "archiveProbe", "archiveRows", "archivePoints", "ccIndexLink", "cleanArchiveRow", "apiArchiveLoad", "apiArchiveStats", "ensureArchiveTables", "ARCHIVE_DAILY_CAP", "storedHistory", "historyUrlKeys", "apiCheck", "archivedCopyBlocked", "visibleTextLength", "pickSnaps", "fetchSnapshot", "getSnapshots", "historyLevel", "historyProductKey", "computeShopHistory", "shopHistory", "apiShops", "historyNote", "relabelOldSnaps", "SNAP_DETECT_SINCE",
  "CMP_SHOPS", "CMP_SEARCH", "CMP_DETAIL", "cmpNorm", "cmpWords", "cmpCodes", "cmpCodesMatch", "cmpGtin", "cmpAttrs", "cmpIdentity", "cmpIdentityFromCurrent", "cmpApplyDetail", "cmpCodesConflict", "cmpCategory", "cmpCatOf", "cmpWooItem", "cmpPlan", "cmpQuery", "cmpCoreQuery", "cmpMatch", "cmpSearchShop", "cmpShopForHost", "takealotAttr", "cmpShortQuery", "cmpOwnBrand", "cmpGroceryCheck", "cmpGroceryClose", "cmpGtinCheck", "cmpPnpItem", "cmpPnpMember", "cmpMorrisonsItem", "CMP_NOT_SEARCHED", "pnpFacts",
  "cmpAiKind", "cmpAiPick", "cmpAiParse", "cmpAiJudge", "cmpAiText", "CMP_AI_MODEL", "CMP_AI_DAILY", "CMP_AI_TIMEOUT", "CMP_AI_SYSTEM", "CMP_VER", "CMP_CLEF_MODEL", "CMP_CLEF_TIMEOUT", "CMP_CLEF_MIN", "cmpClefInput", "cmpClefParse", "cmpShopById",
  "FLM_FLYER", "FLM_FROM", "FLM_UNTIL", "FLM_LABEL", "FLM_HOME", "flmActive", "flmSecondsLeft", "flmDealText", "flmItem", "flmSearch", "flmMatchWhy", "flmCompare", "flmCompareAnswer", "flmVariants", "flmValidText", "FLYERS", "PNP_FLYER", "SPAR_FLYER", "SHOPRITE_FLYER", "flyerById", "flyerActive", "flyerSecondsLeft", "flyerSearch", "flyerCompare", "flyerCompareAnswer", "flyItem", "flyDealLive", "flyLimit", "flyBadges", "flyRegular", "flyNote", "flyersFor", "flyersGrocery", "flyerHits", "srchTokens", "srchHasTok",
  "srchIsLink", "srchClean", "srchCountry", "srchAiOk", "srchFix", "srchFixWord", "SRCH_COMMON", "srchFixed", "srchEd1", "srchRead", "srchVisitorCc", "SRCH_TIMEOUT", "srchWords", "srchKey", "srchPlan", "srchHas", "srchFilter", "srchCacheUrl", "srchCachePut", "srchCacheGet", "apiSearch", "apiSearchShop", "SRCH_TTL", "SRCH_MIN", "SRCH_MAX", "srchDevice", "srchKind",
  "asIsAssist", "AS_VER", "asClean", "asBudget", "asRules", "asMerge", "asAiJson", "asIntent", "asPairs", "asFits", "asCandidates", "asPick", "asScore", "asRuleReason", "asReasonOk", "asReasons", "asValidate", "asUnderstanding", "asModelKey", "asSameModel", "asTail", "asHasTerm", "apiAssist", "AS_REASON_SYSTEM", "asFeats", "asUse", "asBudgetLine", "asNoBudget", "AS_AI_DAILY", "AS_AI_TIMEOUT", "AS_TTL", "AS_ASK_RE", "asAiReset", "asOffTopic", "AS_OFF_MSG", "AS_RL_MSG", "AS_RL_MIN", "AS_RL_HOUR", "asRateLimited", "asRlReset", "asOrCall", "asOrReset", "asAiCall", "AS_OR_MODELS", "AS_OR_URL", "AS_OR_TIMEOUT", "AS_OR_DEADLINE", "AS_OR_DAILY", "AS_INTENT_KEYS", "AS_REASON_KEYS", "AS_SHOP_SOFT", "AS_SHOP_TIMEOUT", "AS_ENOUGH", "AS_INTENT_MS", "AS_REASON_MS", "AS_REASON_SKIP", "asSearchAll", "srchAlias", "srchShopQ", "asBulk", "asPackN", "asFixQueries", "asFlyerCands", "asGroceryFits", "asStripBulk", "AS_PARTS", "AS_FLOOR", "asAiList", "asAiPick", "asPickParse", "asPickShape", "asPickLine", "asDedupe", "asRank", "asRel", "AS_PICK_SYSTEM", "AS_AI_N", "AS_PICK_MS", "AS_PICK_END",
  "srchMedia", "srchMediaAsk", "srchBrandOnly", "renderOg", "ogMeta", "ogSearchMeta", "asJunkName", "asHeadNouns", "asHasNoun", "asNoTopTier", "asPlainAsk",
  "cmpRobotsOk", "plNorm", "plAttr", "plAttrOk", "plMatch", "PL_MOTOR", "plPick", "plFacts", "plHard", "plRules", "plValidate", "plShortQ", "PL_FILLER", "plScale", "plKinds", "plSpecOut", "PL_SPEC", "plQty", "plPackN", "plPhraseAt", "plEssentials", "plParty", "PL_PP_CAP", "plCacheKey", "PL_KEY", "PL_SRC", "PL_VER", "PL_QTY_MAX", "plJson", "plAi", "plMake", "plAttach", "apiPlan", "apiPlanVerdicts", "apiPlanShop", "plShops", "plHead", "plFit", "plIsFood", "plSimpler", "plCheck", "plTotal", "plRun", "plContext", "plFoodShops", "plGoalFit", "apiPlanFix", "PL_CONTEXT", "PL_BLOCK_WAIT", "PL_BUSY_WAIT", "PL_SHOP_GAP", "PL_SHOP_PER_MIN", "PL_GOALS", "PL_SYSTEM", "PL_TRIES",
  "dealScore", "dsRaw", "dsCompare", "publicDeal",
  "outParseSitemap", "outSlugTitle", "outTokens", "outLiveCheck", "outIsLive", "outLiveReset", "outDelete", "outCandSql", "outProductUrl", "outRobotsAllows", "outRobotsSitemaps", "outProductPage", "OUT_SITES", "outWordGroups", "outSearch", "cmpIdxBind", "apiOutdoorIndex", "ensureOutdoorTables", "OUT_FRESH_MS",
  "plBandShown", "plNotes", "plStatusText", "plCutleryOnly", "plGrillSize", "PL_GRILL_CM", "asCpuTier", "asNoWeakChip", "srchSplit", "srchNear", "srchUnit", "srchOtherModel", "srchOtherName", "srchPartOf", "srchToy", "srchGenericOk", "srchMoreQ", "srchOrder", "srchHead", "srchRrOrder", "srchRrReset", "SRCH_RR_OR_DAILY", "SRCH_VER",
  "BRAND", "BRAND_PLAIN", "SITE_HOST", "newHost", "siteUrl", "hostRedirect", "brandHtml", "M_PRIVACY", "M_PRIVACY_SKIP", "privacyCounts", "M_EVENTS", "statsTap", "AGG_FIELDS", "homeHeart", "homeKey", "homeDedupe",
  "apiHome", "homeDeals", "homeListHtml", "homeCard", "homeBar", "homeInPage", "homeMoney", "homeDrops", "homeFlyer", "homeDropItem", "homeMemReset", "HOME_TTL", "HOME_FRESH", "HOME_LABEL", "M_KEEP_DAYS", "HOME_FIRST", "M_PRIVACY_SERVER"];

// PLAN-CACHE: the planner source hash, the same as build.py plan_src_hash (sha256 of the two files' names and bytes, first 8 hex)
export function planSrcHash(base = root) {
  const h = createHash("sha256");
  for (const f of ["src/planner.js", "src/plan_pick.js"]) h.update(Buffer.concat([Buffer.from(f + "\0"), readFileSync(new URL(f, base)), Buffer.from("\0")]));
  return h.digest("hex").slice(0, 8);
}
const source = [
  "const PL_SRC = " + JSON.stringify(planSrcHash()) + ";",
  "const FLM_FLYER = " + read("data/flm-flyer-2026-11-23.json") + ";",
  "const PNP_FLYER = " + read("data/pnp-flyer-2026-11-26.json") + ";",
  "const SPAR_FLYER = " + read("data/spar-flyer-2026-11-25.json") + ";",
  "const SHOPRITE_FLYER = " + read("data/shoprite-flyer-2026-11-26.json") + ";",
  "const FONTS = {};",
  "const STATIC_IMG = " + JSON.stringify(Object.fromEntries(["og-home.png", "og-home.jpg", "og-square.jpg", "favicon.ico", "apple-touch-icon.png"].map((n) => [n, readFileSync(new URL("public/" + n, root)).toString("base64")]))) + ";",
  'const APP = { name: "app.0123456789.js", js: "", lazy_name: "result.0123456789.js", lazy: "" };',
  read("src/brand.js"),
  read("src/shops.js"),
  read("src/worker.js"),
  read("src/readers.js"),
  read("src/price_signals.js"),
  read("src/features.js"),
  read("src/archive.js"),
  read("src/outdoor_sitemap.js").replace(/^export /gm, ""),
  read("src/outdoor.js"),
  read("src/daily.js"),
  read("src/compare.js"),
  read("src/guard.js"),
  read("src/search.js"),
  read("src/assist.js"),
  read("src/plan_pick.js"),
  read("src/planner.js"),
  read("src/score.js"),
  read("src/flyer.js"),
  read("src/home.js"),
  read("src/og.js"),
  read("src/stats.js"),
  read("src/og_font.js").replace("export const OG_FONT", "const OG_FONT"),
  "const HTML = " + JSON.stringify(read("public/index.html")) + ";",
  `export { ${NAMES.join(", ")} };`,
].join("\n");

const dir = new URL("tests/.tmp/", root);
mkdirSync(dir, { recursive: true });
// Test files run in parallel processes: name the file by its content and write it atomically.
const file = new URL(`worker.${createHash("sha1").update(source).digest("hex").slice(0, 12)}.mjs`, dir);
if (!existsSync(file)) {
  const tmp = new URL(`worker.${process.pid}.${Date.now()}.tmp`, dir);
  writeFileSync(tmp, source);
  renameSync(tmp, file);
}
const mod = await import(pathToFileURL(fileURLToPath(file)).href);
export const worker = mod.default;
export const W = mod;
// Each test starts with an empty memory cache (like a new D1 database had an empty cache table).
globalThis.__bfTestReset = () => { mod.memCacheReset(); mod.cmpAiReset(); };
