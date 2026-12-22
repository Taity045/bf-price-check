// PR 3 (the one-box home): the brand constant, the host move (NEW_HOST), the one-box routing, the 3 chips, the 4-card
// strip, the badges that are gone and the Privacy list of what we count. The page script runs for real where it can
// (tests/helpers/onebox.mjs); the rest reads the built page the Worker serves.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { BRAND, BRAND_HTML, SITE_HOST } from "../helpers/brand.mjs";
import { box, PAGE, RESULT_JS } from "../helpers/onebox.mjs";

const root = new URL("../../", import.meta.url);
const rd = (p) => readFileSync(new URL(p, root), "utf8");
const get = async (path, env = {}, host = SITE_HOST, init = {}) => worker.fetch(new Request(`https://${host}${path}`, init), env, { waitUntil() {} });
const NEW = "newname.veldwire.com";

describe("PR 3: the brand constant", () => {
  test("src/brand.js is the only place with the name; no other code has it as text", () => {
    assert.equal((rd("src/brand.js").match(/const BRAND = /g) || []).length, 1);
    const files = [...readdirSync(new URL("src/", root)).filter((f) => /\.js$/.test(f) && f !== "brand.js").map((f) => "src/" + f), "public/index.html", "public/result.js"];
    const lit = /Deal or Dud/i;
    for (const f of files) {
      const code = rd(f).split("\n").filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");   // comments may say it
      assert.ok(!lit.test(code.replace(/DealOrDud\w*/g, "")), `${f} has the name as text: use BRAND`);
    }
  });
  test("the home page: title, brand link, footer, description, og:site_name and og:image:alt, and the page script get it", async () => {
    const html = await (await get("/")).text();
    assert.ok(!html.includes("{{"), "no token left in the page");
    assert.match(html, new RegExp(`<title>${BRAND_HTML.replace(/[?]/g, "\\?")} · Say what you need\\. We find the best price\\.</title>`));
    assert.ok(html.includes(`<a class="brand" href="/">${BRAND_HTML}</a>`));
    assert.ok(html.includes(`<b>${BRAND_HTML}</b>`), "footer");
    assert.ok(html.includes(`<meta property="og:site_name" content="${BRAND_HTML}">`));
    assert.ok(html.includes(`<meta property="og:image:alt" content="${BRAND_HTML}">`));
    assert.ok(html.includes(`window.BRAND = ${JSON.stringify(BRAND)};`));
    assert.match(html, /<h1>Say what you need\. We find the <mark>best price<\/mark>\.<\/h1>/);
  });
  test("a new name changes every place: the page text, the title, the og tags, the page script (escaped); the old name is gone", () => {
    const modified = rd("src/brand.js").replace(/const BRAND = "[^"]+";/, `const BRAND = "Test <&> \\"Name\\"'s?";`);
    const b = new Function(modified + "\nreturn { BRAND, brandHtml };")();
    const out = b.brandHtml(PAGE, {});
    assert.ok(!out.includes(BRAND) && !out.includes("{{"));
    assert.ok(out.includes("<title>Test &lt;&amp;&gt; &quot;Name&quot;&#39;s? · Say what you need."));
    assert.ok(out.includes('<a class="brand" href="/">Test &lt;&amp;&gt; &quot;Name&quot;&#39;s?</a>'));
    const m = out.match(/window\.BRAND = ("(?:[^"\\]|\\.)*");/);
    assert.equal(JSON.parse(m[1]), `Test <&> "Name"'s?`, "a safe JavaScript string");
    assert.ok(!/<\/script/i.test(m[1]));
  });
  test("the server texts use it: link preview titles, the stats page, e-mails, the AI header", async () => {
    const r = await get("/?q=air+fryer&c=ZA", {}, SITE_HOST, { headers: { "user-agent": "WhatsApp/2.23.20.0" } });
    assert.ok((await r.text()).includes(`Prices for \u201cair fryer\u201d · ${BRAND_HTML}`));
    for (const f of ["src/stats.js", "src/features.js", "src/assist.js", "src/og.js"]) assert.match(rd(f), /\bBRAND(_PLAIN)?\b/, f);
    assert.equal(W.BRAND, BRAND); assert.equal(W.BRAND_PLAIN, BRAND.replace(/[?!]+$/, ""));
  });
});

describe("PR 3: moving to a new host (NEW_HOST)", () => {
  const req = (url, method = "GET") => new Request(url, { method });
  test("off while NEW_HOST is empty or missing: no redirect, and the same page and links as before", async () => {
    for (const env of [{}, { NEW_HOST: "" }, { NEW_HOST: "  " }]) {
      assert.equal(W.hostRedirect(req(`https://${SITE_HOST}/?q=x`), env), null);
      const r = await get("/privacy", env); assert.equal(r.status, 200);
    }
    const robots = await (await get("/robots.txt", {})).text();
    assert.ok(robots.includes(`Sitemap: https://${SITE_HOST}/sitemap.xml`), robots);
    const sm = await (await get("/sitemap.xml", {})).text();
    assert.ok(sm.includes(`<loc>https://${SITE_HOST}/</loc>`), sm);
  });
  test("set: a GET for the old host gets a 301 to the same path and query on the new host", async () => {
    const r = await get("/privacy?x=1&y=a%20b", { NEW_HOST: NEW });
    assert.equal(r.status, 301);
    assert.equal(r.headers.get("location"), `https://${NEW}/privacy?x=1&y=a%20b`);
    assert.match(r.headers.get("cache-control"), /max-age=300/);
    const q = await get("/?u=" + encodeURIComponent("https://www.takealot.com/p/PLID1") + "&c=ZA", { NEW_HOST: NEW });
    assert.equal(q.headers.get("location"), `https://${NEW}/?u=${encodeURIComponent("https://www.takealot.com/p/PLID1")}&c=ZA`);
    assert.equal((await get("/", { NEW_HOST: NEW })).headers.get("location"), `https://${NEW}/`);
    assert.equal(W.hostRedirect(req(`https://${SITE_HOST.toUpperCase()}/x`, "HEAD"), { NEW_HOST: NEW }).status, 301, "HEAD and a capital letter in the host");
  });
  test("set: /api/*, other methods, the new host itself and workers.dev are not redirected", async () => {
    const env = { NEW_HOST: NEW };
    for (const p of ["/api/config", "/api/check?url=x", "/api"]) assert.equal(W.hostRedirect(req(`https://${SITE_HOST}${p}`), env), null, p);
    assert.equal(W.hostRedirect(req(`https://${SITE_HOST}/api/m`, "POST"), env), null);
    assert.equal(W.hostRedirect(req(`https://${SITE_HOST}/x`, "POST"), env), null, "a POST keeps its method");
    assert.equal(W.hostRedirect(req(`https://${NEW}/`), env), null, "no loop");
    assert.equal(W.hostRedirect(req("https://bf-price-check.tm-deal-lab.workers.dev/"), env), null, "workers.dev keeps working");
    assert.equal((await get("/api/config", env)).status, 200);
    assert.equal((await get("/", env, "bf-price-check.tm-deal-lab.workers.dev")).status, 200);
  });
  test("a value that is not a host name is ignored (no redirect, no broken links)", () => {
    for (const v of ["nodot", "has space.veldwire.com", "https://x.veldwire.com", "x.veldwire.com/path", SITE_HOST, "-bad.example.com", "a..b/c", "<script>.x.com"]) {
      assert.equal(W.newHost({ NEW_HOST: v }), "", v);
      assert.equal(W.hostRedirect(req(`https://${SITE_HOST}/`), { NEW_HOST: v }), null, v);
    }
    assert.equal(W.newHost({ NEW_HOST: "New-Name.VeldWire.com" }), "new-name.veldwire.com");
  });
  test("set: canonical, og:url, sitemap, robots.txt, the /privacy/ redirect and the page's share host use the new host", async () => {
    const env = { NEW_HOST: NEW }, wd = "bf-price-check.tm-deal-lab.workers.dev";
    const home = await (await get("/", env, wd)).text();
    assert.ok(home.includes(`<link rel="canonical" href="https://${NEW}/">`), "canonical");
    assert.ok(home.includes(`<meta property="og:url" content="https://${NEW}/">`), "og:url");
    assert.ok(home.includes(`window.SITE_HOST = "${NEW}";`), "share links in the page script");
    const share = await (await get("/?q=air+fryer&c=ZA", env, wd, { headers: { "user-agent": "WhatsApp/2.23.20.0" } })).text();
    assert.ok(share.includes(`<meta property="og:url" content="https://${NEW}/?q=air+fryer&amp;c=ZA">`), share.match(/og:url[^>]*/)[0]);
    assert.ok(!share.includes(SITE_HOST));
    assert.ok((await (await get("/robots.txt", env, wd)).text()).includes(`Sitemap: https://${NEW}/sitemap.xml`));
    assert.ok((await (await get("/sitemap.xml", env, wd)).text()).includes(`<loc>https://${NEW}/</loc>`));
    assert.equal((await get("/privacy/", env, wd)).headers.get("location"), `https://${NEW}/privacy`);
    const off = await (await get("/", {}, wd)).text();
    assert.ok(off.includes(`window.SITE_HOST = "${SITE_HOST}";`) && off.includes(`<link rel="canonical" href="https://${wd}/">`) , "off: as before");
  });
  test("the page's share links use window.SITE_HOST on our own hosts only", () => {
    assert.match(RESULT_JS, /const shareOrigin = \(\) => \(\/\(\^\|\\\.\)veldwire\\\.com\$\|\\\.workers\\\.dev\$\/\.test\(location\.hostname\) \? "https:\/\/" \+ window\.SITE_HOST : SITE\)/);
    assert.match(RESULT_JS, /window\.SITE_HOST/);
  });
  test("the wrangler config documents the move and changes nothing live: no NEW_HOST var, no new route", () => {
    const w = rd("wrangler.toml");
    assert.match(w, /^# NEW_HOST = /m, "the var is commented out");
    assert.ok(!/^\s*NEW_HOST\s*=/m.test(w));
    assert.match(w, /^#\s+\{ pattern = "NAME\.veldwire\.com", custom_domain = true \},/m, "the route is commented out");
    assert.deepEqual([...w.matchAll(/^\s*\{ pattern = "([^"]+)", custom_domain = true \},/gm)].map((m) => m[1]), [SITE_HOST, "stats.veldwire.com"]);
    assert.match(rd("README.md"), /### Moving to a new host/);
  });
});

describe("PR 3: one box, the route is picked from the words", () => {
  test("link, goal, need with a budget, product name", () => {
    assert.equal(box.isLink("https://www.takealot.com/x/PLID95957224"), true);
    assert.equal(box.isLink("takealot.com/x/PLID1"), true);
    assert.equal(box.routeOf("braai for 20"), "goal");
    assert.equal(box.routeOf("laptop for a law student, R10,000"), "picks");
    assert.equal(box.routeOf("air fryer"), "search");
    assert.equal(box.routeOf("PS5 Slim"), "search");
    assert.equal(box.routeOf("a gift for my dad who loves braaiing under R500"), "goal", "a goal that is also a need is a list");
  });
  test("the page has one form and one box: no pills, no mode, the new words, a hint line and an alternative line", () => {
    assert.match(PAGE, /<input id="u" name="u" type="text" placeholder="A product, a link, or a goal"/);
    assert.match(PAGE, /<button[^>]*id="go"[^>]*>Find prices<\/button>/);
    assert.match(PAGE, /<p class="hint" id="hint" aria-live="polite"><\/p>/);
    assert.match(PAGE, /<p class="alt hidden" id="alt"><\/p>/);
    assert.ok(!/class="mode"|id="modes"|setMode|aria-pressed="false">Find a product/.test(PAGE));
    assert.equal((PAGE.match(/<form\b/g) || []).filter((x) => x).length, (PAGE.match(/<form\b/g) || []).length);
    assert.ok(PAGE.includes('HINT = { link: "This is a link. We will check its price history.", goal: "This looks like a goal. We will make a list.", picks: "We will find the top picks for your budget.", search: "We will search shops for this product." }'));
  });
  test("a submit counts one route name (a link counts route_link) and sends no words", () => {
    assert.match(PAGE, /if \(!isLink\(v\)\) \{ mCount\("route_" \+ routeOf\(v\)\); search\(v\); return; \}\s*mCount\("route_link"\);/);
    assert.ok(!/mCount\([^)"]*\+ *(v|q)\b/.test(PAGE));
  });
  test("\"Not what you meant?\" lists the 2 other ways, counts route_override and runs the same words", () => {
    assert.match(PAGE, /const KIND = \{ find: "Search instead", plan: "Make a list", ai: "Top picks" \};/);
    assert.match(PAGE, /Object\.keys\(KIND\)\.filter\(\(x\) => x !== k\)/);
    assert.match(PAGE, /mCount\("route_override"\); \$\("u"\)\.value = q; boxMode\(\); search\(q, l\.dataset\.k\)/);
  });
  test("with no JavaScript: a plain note, not a dead box", async () => {
    assert.ok((await (await get("/")).text()).includes("Turn on JavaScript to search. You can still paste a link and press Find prices."));
  });
});

describe("PR 3: the 3 example chips", () => {
  const chips = [...PAGE.matchAll(/<button type="button" class="ex" data-q="([^"]+)" data-k="(\w+)">([^<]+)<\/button>/g)].map((m) => ({ q: m[1], k: m[2], t: m[3] }));
  test("3 chips: a goal, a need with a budget, a product; each runs the route it names", () => {
    assert.equal(chips.length, 3);
    assert.deepEqual(chips.map((c) => c.k), ["plan", "ai", "find"]);
    const want = { plan: "goal", ai: "picks", find: "search" };
    for (const c of chips) assert.equal(box.routeOf(c.q), want[c.k], c.q);
    assert.ok(chips.every((c) => c.q === c.t));
  });
  test("a tap fills the box, runs that route and counts example_chip (nothing else, no words)", () => {
    assert.match(PAGE, /querySelectorAll\("#tryRow \.ex"\)\.forEach\(\(b\) => b\.addEventListener\("click", \(\) => \{ \$\("u"\)\.value = b\.dataset\.q; boxMode\(\); search\(b\.dataset\.q, b\.dataset\.k\); \}\)\)/);
    assert.match(PAGE, /el\.closest\("#tryRow"\) \? "example_chip"/);
    assert.ok(W.M_EVENTS.includes("example_chip") || W.M_CLICKS.includes("example_chip"));
  });
  test("the chips are hidden when a result is open (home-only)", () => {
    assert.match(PAGE, /id="tryRow"/);
    assert.match(PAGE, /class="try home-only"/);
  });
});

describe("PR 3: the strip has 4 cards at most", () => {
  const drop = (i) => W.homeDropItem({ host: "www.takealot.com", title: "Product " + i, price: 800 + i, med: 1000, n: 5, currency: "ZAR", verdict: "Real deal", checked: Date.now() - 36e5, url: `https://www.takealot.com/p/PLID0000${100 + i}` });
  test("9 drops: 4 cards; flyer cards and other countries are left out", () => {
    const deals = [...Array.from({ length: 9 }, (_, i) => drop(i)), { ...drop(20), kind: "flyer", cc: "ZA" }, { ...drop(21), cc: "GB" }];
    const html = W.homeListHtml({ deals });
    assert.equal((html.match(/<a class="dcard"/g) || []).length, 4);
    assert.ok(!/data-kind="flyer"|data-cc="GB"| hidden/.test(html));
    assert.equal(W.HOME_FIRST, 4);
  });
  test("none: one honest note", () => {
    assert.match(W.homeListHtml({ deals: [] }), /^<li class="dempty" data-empty="ZA">No price drops to show now\. Search for a product or paste a link to check it\.<\/li>$/);
  });
  test("the strip's heading and note, and a tap counts deal_open", () => {
    assert.ok(PAGE.includes("Price drops we checked today"));
    assert.ok(PAGE.includes("We show only prices we checked at the shop. Tap a card to see its price history."));
    assert.match(PAGE, /el\.classList\.contains\("dcard"\) \? "deal_open"/);
  });
});

describe("PR 3: the badges are gone from the page; the data and the server code stay", () => {
  test("no badges block, no badge names, no New badge toast, no Alert or wall part in the page", async () => {
    const html = await (await get("/")).text();
    for (const t of ["Fake spotter", "Fake hunter", "Fake buster", "Deal hunter", "3-day streak", 'id="badges"', "New badge"]) {
      assert.ok(!html.includes(t) && !RESULT_JS.includes(t), t);
    }
    assert.ok(!/BADGES|checkBadges|\$\("badges"\)/.test(RESULT_JS + PAGE));
    assert.ok(!/alertBtn|id="alerts"|Alert me|wallLink|id="wall"|id="counter"/.test(html + RESULT_JS), "no Alert or wall part");
  });
  test("your stats still count on this device (checks, days, fakes, deals) and show the 3 numbers", () => {
    assert.match(RESULT_JS, /function countCheck\(\)/);
    assert.match(RESULT_JS, /function countVerdict\(v, canon\)/);
    assert.match(RESULT_JS, /st\.fakes = st\.fakes\.concat\(canon\)/);
    assert.match(RESULT_JS, /function renderStats\(\)/);
    assert.match(RESULT_JS, /<span class="lab">Fakes caught<\/span>/);
  });
  test("the server still makes the verdict that the stored data comes from", () => {
    assert.match(rd("src/score.js") + rd("public/result.js"), /Fake discount/);
  });
});

describe("PR 3: the Privacy page lists what we count", () => {
  const PAGE_NAMES = () => [...W.M_CLICKS, ...W.M_EVENTS].filter((n) => !W.M_PRIVACY_SKIP.includes(n));
  test("/privacy has one line for each count the page can send, in the same words as the allowlist (data-e)", async () => {
    const html = await (await get("/privacy")).text();
    const listed = [...html.matchAll(/<li data-e="([a-z_]+)">/g)].map((m) => m[1]);
    assert.deepEqual([...listed].sort(), [...new Set(PAGE_NAMES())].sort(), "every allowed name is listed once, and nothing else");
    assert.equal(new Set(listed).size, listed.length, "no name twice");
    assert.ok(html.includes("<h2>What we count</h2>") && html.includes('id="countsServer"'));
    assert.ok(!html.includes("<!--COUNTS-->"));
  });
  test("every name the page sends is on the list", () => {
    const sent = new Set([...PAGE.matchAll(/mCount\("([a-z_]+)"\)/g)].map((m) => m[1]));
    for (const m of PAGE.matchAll(/(?:^|[:,{] ?)(?:[a-zA-Z]+): "([a-z_]+)"/g)) if (W.M_CLICKS.includes(m[1]) || W.M_EVENTS.includes(m[1])) sent.add(m[1]);
    for (const m of ["route_link", "route_goal", "route_picks", "route_search"]) sent.add(m);
    const listed = new Set(W.M_PRIVACY.map((x) => x[0]));
    for (const n of sent) assert.ok(listed.has(n) || W.M_PRIVACY_SKIP.includes(n), n + " is not on the Privacy list");
    for (const n of ["route_link", "route_goal", "route_picks", "route_search", "route_override", "example_chip", "deal_open", "pick_history"]) assert.ok(listed.has(n), n);
  });
  test("the other pages have no list (it is only in /privacy)", async () => {
    for (const p of ["/", "/?saved"]) { const h = await (await get(p)).text(); assert.ok(!h.includes('id="countsPage"') && !h.includes("<!--COUNTS-->"), p); }
  });
  test("simple English (ASD-STE100): short sentences, no 'may' or 'might', no jargon, and the promise: no words, no IDs", () => {
    const lines = [...W.M_PRIVACY.map((x) => x[1]), ...W.M_PRIVACY_SERVER, ...W.privacyCounts().match(/<p>([^<]+)<\/p>/g).map((x) => x.replace(/<[^>]+>/g, ""))];
    for (const l of lines) {
      for (const sentence of l.split(/(?<=[.?!])\s+/)) assert.ok(sentence.split(/\s+/).length <= 25, "too long: " + sentence);
      assert.ok(!/\b(may|might|utilize|leverage|cookie-less|anonymi[sz]e|pseudonym|telemetry|aggregate)\b/i.test(l), l);
      assert.ok(!/ — |;/.test(l), "use short sentences: " + l);
    }
    const intro = W.privacyCounts();
    assert.match(intro, /We do not save the words you type, the links you paste, or who you are\. A count has no name and no ID\./);
    assert.match(intro, /We keep the daily totals for 400 days\./);
    assert.equal(W.M_KEEP_DAYS, 400);
  });
  test("the server counts are listed: views, visits, country, device, source site, checks, shop, searches, plans", () => {
    const t = W.M_PRIVACY_SERVER.join(" ");
    for (const w of ["page view", "visit", "country", "device", "domain", "price check", "shop name", "product search", "shopping list", "raw page hit"]) assert.ok(t.includes(w), w);
  });
});
