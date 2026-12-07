// The daily job for the outdoor shop index (scripts/outdoor/index.mjs): what it reads, what it sends, when it stops.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { planSync, readSite, sync, UA } from "../../scripts/outdoor/index.mjs";

const fx = (n) => readFileSync(new URL("../fixtures/outdoor/" + n, import.meta.url), "utf8");
const OW = { id: "ow", base: "https://www.outdoorwarehouse.co.za", host: "outdoorwarehouse.co.za", delay: 0 };
const bigSitemap = (n, base = OW.base) => `<urlset>${Array.from({ length: n }, (_, i) => `<url><loc>${base}/product/item-${i}/</loc><lastmod>2026-12-06</lastmod></url>`).join("")}<url><loc>${base}/category/tents</loc></url></urlset>`;
const xml = (b, status = 200) => new Response(b, { status, headers: { "content-type": "text/xml; charset=utf-8" } });
const txt = (b, status = 200) => new Response(b, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

describe("planSync", () => {
  const rows = (...s) => s.map((slug) => ({ slug, lastmod: "2026-12-06" }));
  test("new links are added, links that left the sitemap are removed", () => {
    assert.deepEqual(planSync(rows("a-a", "b-b", "c-c"), ["b-b", "d-d"]), { add: [["a-a", "2026-12-06"], ["c-c", "2026-12-06"]], del: ["d-d"], skippedDel: 0 });
    assert.deepEqual(planSync(rows("a-a"), []), { add: [["a-a", "2026-12-06"]], del: [], skippedDel: 0 });
  });
  test("a sitemap with less than 80% of our links removes nothing", () => {
    const cur = Array.from({ length: 100 }, (_, i) => "p-" + i);
    const p = planSync(rows(...cur.slice(0, 50)), cur);
    assert.deepEqual(p.del, []); assert.equal(p.skippedDel, 50);
    assert.equal(planSync(rows(...cur.slice(0, 85)), cur).del.length, 15);
  });
});

describe("readSite", () => {
  test("reads robots.txt, then the sitemap robots.txt names, and nothing else; our name in the header", async () => {
    const seen = [];
    const f = async (url, init) => { seen.push([url, init.headers["user-agent"]]); return url.endsWith("/robots.txt") ? txt(fx("robots-ow.txt")) : xml(bigSitemap(150)); };
    const r = await readSite(OW, f);
    assert.equal(r.ok, true); assert.equal(r.rows.length, 150);
    assert.deepEqual(seen.map((x) => x[0]), [OW.base + "/robots.txt", OW.base + "/sitemap.xml"]);
    assert.ok(seen.every((x) => x[1] === UA));
    const src = readFileSync(new URL("../../src/compare.js", import.meta.url), "utf8");
    const host = readFileSync(new URL("../../src/brand.js", import.meta.url), "utf8").match(/const SITE_HOST = "([^"]+)"/)[1];
    assert.equal(UA, src.match(/const CMP_UA = `([^`]+)`/)[1].replace("${SITE_HOST}", host), "the same name as the shop readers in the Worker");
  });
  test("a bot check on robots.txt (like Cape Union Mart: HTTP 202, x-amzn-waf-action) stops the shop; the sitemap is never asked", async () => {
    const seen = [];
    const f = async (url) => { seen.push(url); return new Response("", { status: 202, headers: { "content-type": "text/html", "x-amzn-waf-action": "challenge" } }); };
    const r = await readSite({ ...OW, id: "cum", base: "https://www.capeunionmart.co.za", host: "capeunionmart.co.za" }, f);
    assert.equal(r.ok, false); assert.match(r.why, /bot check|not readable/);
    assert.equal(seen.length, 1);
  });
  test("a robots.txt that is HTML, a captcha page, a 403 or a missing file stops the shop", async () => {
    for (const mk of [() => new Response("<html>hi</html>", { status: 200, headers: { "content-type": "text/html" } }), () => txt("captcha required"), () => txt("no", 403), () => txt("no", 404)]) {
      const r = await readSite(OW, async () => mk());
      assert.equal(r.ok, false);
    }
  });
  test("robots.txt that disallows the sitemap or the product pages stops the shop", async () => {
    let seen = 0;
    let r = await readSite(OW, async (u) => { seen++; return txt("User-agent: *\nDisallow: /sitemap.xml\n"); });
    assert.equal(r.ok, false); assert.match(r.why, /sitemap/); assert.equal(seen, 1);
    r = await readSite(OW, async () => txt("User-agent: *\nDisallow: /product/\n"));
    assert.equal(r.ok, false); assert.match(r.why, /product pages/);
  });
  test("a sitemap that shows a bot check, is not XML, or has too few products stops the shop", async () => {
    const robots = fx("robots-ow.txt");
    for (const sm of [() => new Response("", { status: 202, headers: { "content-type": "text/html", "x-amzn-waf-action": "challenge" } }), () => new Response("<html>x</html>", { status: 200, headers: { "content-type": "text/html" } }), () => xml(bigSitemap(5))]) {
      const r = await readSite(OW, async (u) => (u.endsWith("robots.txt") ? txt(robots) : sm()));
      assert.equal(r.ok, false);
    }
  });
  test("a sitemap named on another host is not followed", async () => {
    const seen = [];
    const f = async (u) => { seen.push(u); return u.endsWith("robots.txt") ? txt(fx("robots-ow.txt").replace("https://www.outdoorwarehouse.co.za/sitemap.xml", "https://evil.example.com/sitemap.xml")) : xml(bigSitemap(150)); };
    await readSite(OW, f);
    assert.ok(seen.every((u) => !u.includes("evil")), seen.join());
  });
});

describe("sync", () => {
  const run = async ({ current = [], sitemap = 150, dry = false, status = {} } = {}) => {
    const calls = [];
    const f = async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null, auth: (init.headers || {}).authorization });
      if (url.endsWith("/robots.txt")) return txt(fx("robots-ow.txt"));
      if (url.endsWith("/sitemap.xml")) return xml(bigSitemap(sitemap));
      if (url.includes("/api/admin/outdoor-index")) {
        if (init.method === "POST") return new Response(JSON.stringify({ written: 1 }), { status: status.post || 200 });
        return new Response(JSON.stringify({ slugs: current }), { status: status.get || 200 });
      }
      return new Response("x", { status: 599 });
    };
    const report = await sync({ endpoint: "https://eish.test/api/admin/outdoor-index", key: "k".repeat(40), shops: ["ow"], dry, fetchFn: f, pause: 0, delay: 0, log: () => {} });
    return { calls, report };
  };
  test("sends the new links in chunks of 300 and the removed links; the key goes only to the Worker", async () => {
    const current = ["gone-1", "gone-2", ...Array.from({ length: 100 }, (_, i) => "item-" + i)];
    const { calls, report } = await run({ current, sitemap: 800 });
    const posts = calls.filter((c) => c.method === "POST");
    assert.equal(report[0].add, 700); assert.equal(report[0].del, 2);
    assert.deepEqual(posts.filter((p) => p.body.add).map((p) => p.body.add.length), [300, 300, 100]);
    assert.deepEqual(posts.find((p) => p.body.del).body.del, ["gone-1", "gone-2"]);
    assert.ok(posts.every((p) => p.auth === "Bearer " + "k".repeat(40) && p.url.startsWith("https://eish.test/")));
    assert.ok(calls.filter((c) => !c.url.startsWith("https://eish.test/")).every((c) => c.auth === undefined), "the key never goes to a shop");
  });
  test("only robots.txt and the sitemap are read at the shop: no search page, no product page", async () => {
    const { calls } = await run({});
    const shop = calls.map((c) => c.url).filter((u) => u.includes("outdoorwarehouse"));
    assert.deepEqual(shop, ["https://www.outdoorwarehouse.co.za/robots.txt", "https://www.outdoorwarehouse.co.za/sitemap.xml"]);
  });
  test("a dry run sends nothing", async () => {
    const { calls } = await run({ dry: true });
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  });
  test("an incomplete sitemap adds links but removes none", async () => {
    const current = Array.from({ length: 500 }, (_, i) => "item-" + i);
    const { calls, report } = await run({ current, sitemap: 150 });
    assert.equal(report[0].del, 0);
    assert.equal(calls.filter((c) => c.body && c.body.del).length, 0);
  });
  test("the daily cap (HTTP 429) ends the run without an error", async () => {
    const { report } = await run({ status: { post: 429 } });
    assert.equal(report[0].sent.add, 0);
  });
  test("an error from the Worker is an error", async () => {
    await assert.rejects(run({ status: { post: 500 } }), /HTTP 500/);
    const { report } = await run({ status: { get: 401 } });
    assert.match(report[0].stopped, /401/);
  });
});
