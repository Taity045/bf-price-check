// PR 2 (home page faults): F7 shared plan link, F8 /privacy/, the home weight helper.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { worker } from "../helpers/load-worker.mjs";
import { testDb } from "../helpers/db.mjs";
import { BRAND_HTML } from "../helpers/brand.mjs";
import { HOME_BUDGET, homeAssets, homeWeight } from "../helpers/home-weight.mjs";

const get = (env, path, headers = {}, method = "GET") => worker.fetch(new Request("https://site.test" + path, { method, headers }), env, { waitUntil() {} });
const metas = (html, prop) => [...html.matchAll(new RegExp(`<meta property="${prop}" content="([^"]*)">`, "g"))].map((m) => m[1]);

describe("PR2 home faults", () => {
  test("F7: a shared plan link (m=plan) has a shopping-list title and description, and keeps m=plan in og:url", async (t) => {
    const { env } = testDb(t);
    const head = (await (await get(env, "/?q=braai+for+20&c=ZA&m=plan", { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.deepEqual(metas(head, "og:title"), ["Shopping list: \u201cbraai for 20\u201d · " + BRAND_HTML]);
    assert.match(metas(head, "og:description")[0], /^A shopping list for \u201cbraai for 20\u201d, with today&#39;s prices at shops in South Africa\. Tap to see it\.$/);
    assert.deepEqual(metas(head, "og:url"), ["https://site.test/?q=braai+for+20&amp;c=ZA&amp;m=plan"]);
    const uk = (await (await get(env, "/?q=garden+party&c=GB&m=plan", { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.match(metas(uk, "og:description")[0], /in the UK\./);
    // the other kinds are not changed
    const find = (await (await get(env, "/?q=air+fryer&c=ZA", { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.deepEqual(metas(find, "og:title"), ["Prices for \u201cair fryer\u201d · " + BRAND_HTML]);
    const ai = (await (await get(env, "/?q=air+fryer&c=ZA&m=ai", { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.deepEqual(metas(ai, "og:title"), ["Ask AI: \u201cair fryer\u201d · " + BRAND_HTML]);
  });
  test("F7: the words of a plan link are escaped", async (t) => {
    const { env } = testDb(t);
    const head = (await (await get(env, "/?q=" + encodeURIComponent('"><script>x</script>') + "&c=ZA&m=plan", { "user-agent": "WhatsApp/2.23.20.0" })).text()).split("</head>")[0];
    assert.ok(!/<script>x/.test(head));
  });
  test("F8: /privacy/ goes to /privacy (301); /privacy still answers 200", async (t) => {
    const { env } = testDb(t);
    const r = await get(env, "/privacy/");
    assert.equal(r.status, 301);
    assert.equal(r.headers.get("location"), "https://site.test/privacy");
    assert.equal((await get(env, "/privacy")).status, 200);
    assert.equal((await get(env, "/privacy/", {}, "POST")).status === 301, false);
  });
  test("weight helper: finds the app script and the fonts, and adds the bytes", async () => {
    const html = '<style>@font-face{src:url(/fonts/display.89b49c6f98.woff2)}@font-face{src:url(/fonts/mono.0eb6f95889.woff2)}</style><script src="/app.5a29c01b0b.js" defer></script>';
    assert.deepEqual(homeAssets(html), { app: "/app.5a29c01b0b.js", fonts: ["/fonts/display.89b49c6f98.woff2", "/fonts/mono.0eb6f95889.woff2"] });
    const sizes = { "/app.5a29c01b0b.js": 100, "/fonts/display.89b49c6f98.woff2": 20, "/fonts/mono.0eb6f95889.woff2": 5, "/api/config": 7 };
    const w = await homeWeight(1000, html, async (p) => sizes[p] ?? null);
    assert.equal(w.total, 1132); assert.deepEqual(w.missing, []);
    const bad = await homeWeight(1000, html, async (p) => (p === "/api/config" ? null : sizes[p]));
    assert.deepEqual(bad.missing, ["/api/config"]);
    assert.deepEqual((await homeWeight(1, "<html></html>", async () => 1)).missing, ["app script (not in the HTML)"]);
    assert.equal(HOME_BUDGET, 139264);
  });
});
