// PR 4 (planner parity): a heart on each plan pick, Share this list (plan_share), Save this list (plan_save) shown in Saved,
// one verdict wording, the og title of a shared plan link, the line under the box after "Not what you meant?", the Privacy
// list and the agg-stats notes. The browser side (clicks, storage, share) is in tests/e2e/ci.e2e.mjs ("PR4 ...").
import assert from "node:assert/strict";
import vm from "node:vm";
import { describe, test } from "node:test";
import { W, worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";
import { BRAND_HTML } from "../helpers/brand.mjs";
import { PAGE, RESULT_JS } from "../helpers/onebox.mjs";

const get = (env, path, headers = {}) => worker.fetch(new Request("https://site.test" + path, { headers }), env, { waitUntil() {} });
const metas = (html, prop) => [...html.matchAll(new RegExp(`<meta property="${prop}" content="([^"]*)">`, "g"))].map((m) => m[1]);
const line = (src, start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf("\n", i)); };

describe("PR4: one verdict wording", () => {
  const fns = vm.runInNewContext(`${line(RESULT_JS, "const realVerdict = ")}\n${line(RESULT_JS, "const verdictLine = ")}\n({ realVerdict, verdictLine })`);
  const verdictLine = fns.verdictLine;
  test("a saved verdict reads \"Price history: <verdict>\"; none reads \"Price history: not enough history yet\"; not asked yet reads nothing", () => {
    assert.equal(verdictLine({ verdict: "Seen cheaper before" }), "Price history: Seen cheaper before");
    assert.equal(verdictLine({ verdict: "Real deal" }), "Price history: Real deal");
    assert.equal(verdictLine(null), "Price history: not enough history yet");
    assert.equal(verdictLine({}), "Price history: not enough history yet");
    assert.equal(verdictLine(undefined), "");
  });
  test("plans, search and picks all use that one function (no other verdict text in the page code)", () => {
    assert.match(RESULT_JS, /const verdictTxt = \(x\) => verdictLine\(x\.verdict\);/);
    assert.match(RESULT_JS, /paintVerdicts\(\$\("sList"\)\)/);
    assert.match(RESULT_JS, /paintVerdicts\(\$\("asPicks"\)\)/);
    assert.ok(!/Deal or Dud: |BRAND\.replace\(\/\[\?!\]\+\$\/, ""\)\}: \$\{/.test(RESULT_JS), "the old plan wording is gone");
    const code = RESULT_JS.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
    assert.equal((code.match(/not enough history yet/g) || []).length, 1, "the words are written once");
    assert.equal((code.match(/"Price history: "/g) || []).length, 1, "the prefix is written once");
  });
  test("search and picks send at most 12 saved prices to the verdict lookup, no shop is asked", () => {
    assert.match(RESULT_JS, /querySelectorAll\("button\.fav"\)\]\.slice\(0, 12\)/);
    assert.match(RESULT_JS, /fetch\("\/api\/plan\/verdicts", \{ method: "POST"/);
  });
});

describe("PR4: hearts, Share this list, Save this list", () => {
  test("each plan pick has the heart of the Saved store (same P.heart as search); the favourite_add count is the store's own", () => {
    assert.match(RESULT_JS, /<a href="\$\{esc\(p\.url\)\}" target="_blank" rel="noopener nofollow">Open at shop ↗<\/a>\$\{P\.heart\(\{ url: p\.url, name: p\.title, shop: p\.shop, p: p\.price, cur: p\.currency \|\| cur, cc: c \}, false, fk\)\}<\/div><\/div>`;/);
    assert.match(PAGE, /navigator\.sendBeacon\("\/api\/m", "favourite_add"\)/);
    assert.equal((PAGE.match(/sendBeacon\("\/api\/m", "favourite_add"\)/g) || []).length, 1, "one place sends it: search, picks and plans share it");
  });
  test("the buttons are on the plan card and hidden until the plan has a pick", () => {
    assert.match(PAGE, /<div class="asact hidden" id="plAct"><button type="button" id="plShare">Share this list<\/button><button type="button" id="plSave" aria-pressed="false">Save this list<\/button><\/div>/);
    assert.match(RESULT_JS, /planCur = null; \$\("plAct"\)\.classList\.add\("hidden"\);/);
    assert.match(RESULT_JS, /planCur = got\.length \? \{ q, c, n: got\.length, tot: total, cur \} : null;\n\s+\$\("plAct"\)\.classList\.toggle\("hidden", !planCur\)/);
  });
  test("Share this list shares the m=plan link (native share on a phone, else copy); the tap sends plan_share through the page's button counter", () => {
    assert.match(RESULT_JS, /const link = shareUrl\(planCur\.q, planCur\.c\) \+ "&m=plan";/);
    assert.match(RESULT_JS, /navigator\.share\(\{ title: "Shopping list \\u00b7 " \+ BRAND, url: link \}\)/);
    assert.match(PAGE, /plShare: "plan_share" \}/);
    assert.ok(!/plSave: "plan_save"/.test(PAGE), "plan_save is sent only when a list is saved, never when it is taken out");
  });
  test("Save this list keeps goal, country, picks, total and time in this browser (dod:plans, 20 at most); only the save sends plan_save", () => {
    assert.match(RESULT_JS, /l\.unshift\(\{ q: planCur\.q, c: planCur\.c, n: planCur\.n, tot: planCur\.tot, cur: planCur\.cur, t: Date\.now\(\) \}\);/);
    assert.match(RESULT_JS, /P\.set\("plans", l\.slice\(0, 20\)\)/);
    assert.equal((RESULT_JS.match(/sendBeacon\("\/api\/m", "plan_save"\)/g) || []).length, 1);
    const save = RESULT_JS.slice(RESULT_JS.indexOf('$("plSave").addEventListener'), RESULT_JS.indexOf("async function plan("));
    assert.ok(save.indexOf("l.splice(i, 1)") < save.indexOf("l.unshift") && save.indexOf('"plan_save"') > save.indexOf("l.unshift"), "the count is after the save, the remove path has none");
    assert.ok(!/q: planCur\.q[^}]*(url|title|picks)/.test(save));
  });
  test("Saved shows the lists; a list opens as a plan link; Clear my data removes them", () => {
    assert.match(PAGE, /<h2 id="plansH" class="hidden">Your lists<\/h2>\s*<ul class="favlist" id="planList"><\/ul>/);
    assert.match(PAGE, /href="\/\?q=\$\{encodeURIComponent\(x\.q\)\.replace\(\/%20\/g, "\+"\)\}&amp;m=plan&amp;c=/);
    assert.match(PAGE, /function renderFavs\(\) \{\n  renderPlans\(\);/);
    assert.match(PAGE, /clearAll: clearAll/);
    assert.match(PAGE, /if \(k && k\.indexOf\(K\) === 0\) st\.removeItem\(k\)/, "every dod: key goes, dod:plans too");
    assert.match(PAGE, /<li>We do not save who you are:[^<]*Saved products, saved lists and recent searches stay on your phone or computer\./);
  });
});

describe("PR4: the og title of a shared plan (done in PR 2 F7), checked with the link the page builds", () => {
  test("the Share this list link gives the shopping-list og title, description and og:url with m=plan", async (t) => {
    const ctx = { location: { hostname: "eish.veldwire.com", origin: "https://eish.veldwire.com" }, window: { SITE_HOST: "eish.veldwire.com" } };
    vm.createContext(ctx);
    vm.runInContext(`const SITE = location.origin; ${line(RESULT_JS, "const shareOrigin = ")}\n${line(RESULT_JS, "const shareUrl = ")}\nthis.link = shareUrl("braai for 20", "ZA") + "&m=plan";`, ctx);
    assert.equal(ctx.link, "https://eish.veldwire.com/?q=braai+for+20&c=ZA&m=plan");
    const { env } = testDb(t);
    const u = new URL(ctx.link);
    const head = (await (await get(env, u.pathname + u.search, { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.deepEqual(metas(head, "og:title"), ["Shopping list: \u201cbraai for 20\u201d · " + BRAND_HTML]);
    assert.match(metas(head, "og:description")[0], /^A shopping list for \u201cbraai for 20\u201d, with today&#39;s prices at shops in South Africa\. Tap to see it\.$/);
    assert.match(metas(head, "og:url")[0], /\?q=braai\+for\+20&amp;c=ZA&amp;m=plan$/);
    const uk = await (await get(env, "/?q=garden+party&c=GB&m=plan", { "user-agent": "WhatsApp/2.23.20.0" })).text();
    assert.deepEqual(metas(uk.split("</head>")[0], "og:title"), ["Shopping list: \u201cgarden party\u201d · " + BRAND_HTML]);
  });
});

describe("PR4: the line under the box describes the route that ran", () => {
  // The page's own boxMode, run with a fake box. `ran` is set by search(q, kind) in the page.
  const code = PAGE.slice(PAGE.indexOf("const isLink = "), PAGE.indexOf("\n", PAGE.indexOf("const routeOf = "))) + "\n"
    + PAGE.slice(PAGE.indexOf("const HINT = "), PAGE.indexOf("\n", PAGE.indexOf("const HINT = "))) + "\n"
    + PAGE.slice(PAGE.indexOf("let ran = null;"), PAGE.indexOf('$("u").addEventListener("input", boxMode);'));
  const mk = () => {
    const el = { u: { value: "" }, hint: { textContent: "" }, go: { textContent: "", getAttribute: () => null } };
    const ctx = { $: (id) => el[id] }; vm.createContext(ctx);
    vm.runInContext(code + "\n;this.api = { boxMode, ROUTE_OF, HINT, setRan: (v) => { ran = v; } };", ctx);
    return { el, api: ctx.api };
  };
  test("a switch to another route: the line follows the route shown, for each of the 3 routes", () => {
    const { el, api } = mk();
    const H = api.HINT;
    el.u.value = "PS5 Slim"; api.boxMode(); assert.equal(el.hint.textContent, H.search);
    for (const [k, r] of [["plan", "goal"], ["ai", "picks"], ["find", "search"]]) {
      assert.equal(api.ROUTE_OF[k], r);
      api.setRan({ q: "PS5 Slim", r: api.ROUTE_OF[k] }); api.boxMode();
      assert.equal(el.hint.textContent, H[r], k);
    }
    el.u.value = "braai for 20"; api.setRan({ q: "braai for 20", r: "search" }); api.boxMode();
    assert.equal(el.hint.textContent, H.search, "a goal switched to Search says Search");
  });
  test("other words, or an empty box: the line follows the words again; a link is always a link", () => {
    const { el, api } = mk();
    api.setRan({ q: "PS5 Slim", r: "goal" });
    el.u.value = "PS5 Slim 2"; api.boxMode(); assert.equal(el.hint.textContent, api.HINT.search);
    el.u.value = "braai for 20"; api.boxMode(); assert.equal(el.hint.textContent, api.HINT.goal);
    el.u.value = ""; api.boxMode(); assert.equal(el.hint.textContent, "");
    api.setRan({ q: "https://www.takealot.com/x/PLID1", r: "goal" });
    el.u.value = "https://www.takealot.com/x/PLID1"; api.boxMode(); assert.equal(el.hint.textContent, api.HINT.link);
  });
  test("search() sets the route that runs (chips, the box and the switch all go through it) before it shows busy", () => {
    assert.match(PAGE, /const k = kind \|\| \(wantPlan\(q\) \? "plan" : wantAsk\(q\) \? "ai" : "find"\);\n  ran = \{ q: q\.trim\(\), r: ROUTE_OF\[k\] \};\n  boxMode\(\);/);
    assert.match(PAGE, /\$\("alt"\)\.addEventListener\("click"[^\n]*search\(q, l\.dataset\.k\)/);
  });
});

describe("PR4: Privacy list and agg-stats notes", () => {
  test("plan_share and plan_save are on the Privacy page in plain words, and no name is skipped any more except example", async (t) => {
    assert.deepEqual(W.M_PRIVACY_SKIP, ["example"]);
    const { env } = testDb(t);
    const html = await (await get(env, "/privacy")).text();
    const listed = [...html.matchAll(/<li data-e="([a-z_]+)">([^<]*)<\/li>/g)].map((m) => [m[1], m[2]]);
    const by = Object.fromEntries(listed);
    assert.equal(by.plan_share, "You tap \u201cShare this list\u201d on a shopping list.");
    assert.match(by.plan_save, /Save this list/); assert.match(by.plan_save, /stays on your phone or computer\. We do not get it\.$/);
    for (const n of ["plan_share", "plan_save"]) assert.ok(W.M_EVENTS.includes(n), n + " is allowed by the worker");
  });
  test("the agg-stats notes say what the page sends (no \"not sent yet\")", async (t) => {
    const { env } = testDb(t); env.AGG_STATS_KEY = "k".repeat(32);
    const d = await (await worker.fetch(new Request("https://site.test/api/agg-stats?days=2", { headers: { authorization: "Bearer " + "k".repeat(32) } }), env, { waitUntil() {} })).json();
    assert.match(d.notes.plan_share, /One count each time someone taps .Share this list. on a plan\.$/);
    assert.match(d.notes.plan_save, /One count each time someone saves a plan with .Save this list.\. The list stays in the browser\. No words are sent\.$/);
    for (const k of ["plan_share", "plan_save"]) assert.ok(!/not send this yet|starts when/.test(d.notes[k]));
  });
});

describe("PR4b: a stored verdict \"Not enough history\" is no verdict", () => {
  const fns = vm.runInNewContext(`${line(RESULT_JS, "const realVerdict = ")}\n${line(RESULT_JS, "const verdictLine = ")}\n({ realVerdict, verdictLine })`);
  const NOT = ["Not enough history", "not enough history", "NOT ENOUGH HISTORY", "Not Enough History", "  Not enough history  ", "\tnot ENOUGH history\n"];
  test("verdictLine: every case and spacing of it reads \"Price history: not enough history yet\" (the plan wording), never the stored name", () => {
    for (const t of NOT) {
      assert.equal(fns.verdictLine({ verdict: t, n: 1, price: 10, currency: "ZAR" }), "Price history: not enough history yet", JSON.stringify(t));
      assert.equal(fns.realVerdict({ verdict: t }), "", JSON.stringify(t));
    }
  });
  test("real verdicts, no verdict and not asked yet are unchanged", () => {
    assert.equal(fns.verdictLine({ verdict: "Seen cheaper before" }), "Price history: Seen cheaper before");
    assert.equal(fns.verdictLine({ verdict: "  Real deal " }), "Price history: Real deal");
    assert.equal(fns.verdictLine({ verdict: "Not enough history for a deal score" }), "Price history: Not enough history for a deal score", "only the exact stored name is treated as none");
    for (const v of [null, {}, { verdict: "" }, { verdict: null }, { verdict: 5 }, { verdict: "   " }]) assert.equal(fns.verdictLine(v), "Price history: not enough history yet", JSON.stringify(v));
    assert.equal(fns.verdictLine(undefined), "");
  });
  test("a plan never has both wordings: for any stored value the line is one of two exact strings", () => {
    const seen = new Set();
    for (const t of [...NOT, "Seen cheaper before", "", null]) seen.add(fns.verdictLine(t === null ? null : { verdict: t }));
    assert.ok(!seen.has("Price history: Not enough history") && !seen.has("Price history: NOT ENOUGH HISTORY"));
    assert.deepEqual([...seen].filter((x) => /not enough history/i.test(x)), ["Price history: not enough history yet"]);
  });
  test("search rows and picks (paintVerdicts) show nothing for it, and the real verdict next to it still shows", async () => {
    const start = RESULT_JS.indexOf("const vdCache = "), end = RESULT_JS.indexOf("\n}\n", RESULT_JS.indexOf("async function paintVerdicts")) + 3;
    const asked = [];
    const row = (url, price) => { const html = []; const sm = { insertAdjacentHTML: (_w, h) => html.push(h), querySelector: () => (html.length ? {} : null) }; const li = { querySelector: () => sm }; return { b: { dataset: { fu: url, fp: String(price) }, closest: () => li }, html }; };
    const rows = [row("https://a.test/1", 10), row("https://a.test/2", 20), row("https://a.test/3", 30), row("https://a.test/4", 40)];
    const stored = { "https://a.test/1": { verdict: "Not enough history" }, "https://a.test/2": { verdict: "not enough history" }, "https://a.test/3": { verdict: "Seen cheaper before" }, "https://a.test/4": null };
    const ctx = { esc: (x) => String(x), fetch: async (u, o) => { asked.push(u); return { ok: true, json: async () => ({ verdicts: stored }) }; }, Map };
    vm.createContext(ctx);
    vm.runInContext(`${line(RESULT_JS, "const realVerdict = ")}\n${line(RESULT_JS, "const verdictLine = ")}\n${RESULT_JS.slice(start, end)}\nthis.paintVerdicts = paintVerdicts;`, ctx);
    await ctx.paintVerdicts({ querySelectorAll: () => rows.map((r) => r.b) });
    assert.equal(asked.length, 1);
    assert.deepEqual(rows.map((r) => r.html.length), [0, 0, 1, 0]);
    assert.equal(rows[2].html[0], '<span class="vd">Price history: Seen cheaper before</span>');
  });
});
