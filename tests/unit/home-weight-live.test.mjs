// PR 3: the LIVE weight of the home page, with deal cards on. CI used to see a home page with no cards, and live had 10
// cards (143,362 B on 2026-12-07, over the 139,264 B budget). This test runs the BUILT Worker (dist/worker.js, the same
// file that is deployed) with 10 real-looking price drops in the data, fetches the page, the app script, every font the
// CSS names and /api/config, and adds the uncompressed bytes the way tests/helpers/home-weight.mjs (smoke) and the
// e2e "page weight" test do. It must stay under HOME_BUDGET (139,264 B).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { HOME_BUDGET, homeWeight } from "../helpers/home-weight.mjs";
import { testDb } from "../helpers/db.mjs";

const DAY = 864e5;
const TITLES = [
  ["www.takealot.com", "Apple AirPods 4 with Active Noise Cancellation (USB-C, White)", 2999, 3999],
  ["www.makro.co.za", "Defy 8kg Front Loader Washing Machine DAW386 Metallic Silver", 5499, 6799],
  ["www.game.co.za", "Samsung 55 inch Crystal UHD 4K Smart TV UA55DU7000 (2024 Model)", 8999, 10999],
  ["www.takealot.com", "Russell Hobbs 1.7L Cordless Kettle Stainless Steel Brushed Finish", 449, 649],
  ["www.takealot.com", "Philips Air Fryer XL 6.2L Rapid Air Technology HD9270/90 (Black)", 1899, 2799],
  ["www.incredible.co.za", "Apple iPhone 16 128GB Black (Unlocked, South African Stock)", 15999, 18999],
  ["www.takealot.com", "Garmin Forerunner 265 GPS Running Smartwatch (Black / Whitestone)", 6499, 8499],
  ["www.makro.co.za", "Hisense 43 inch Full HD Smart TV with Built-in Freeview 43A4N", 3999, 4999],
  ["www.takealot.com", "Dyson V8 Absolute Cordless Vacuum Cleaner with Extra Tools", 6999, 8999],
  ["www.game.co.za", "Sony PlayStation 5 Slim Console (Disc Edition) with DualSense Controller", 10999, 12999],
];

describe("PR 3: the live home page weight, with 10 deals in the data", () => {
  execFileSync("python3", ["build.py"], { cwd: new URL("../../", import.meta.url), stdio: "ignore" });
  test("page + app script + fonts + config stay under 139,264 B with the deal cards on", async (t) => {
    const { db, env } = testDb(t);
    const now = Date.now();
    TITLES.forEach(([host, title, price, med], i) => {
      const url = `https://${host}/p/PLID${String(95950000 + i)}`;
      db.prepare("INSERT INTO verdicts (url, host, title, verdict, price, was, currency, low, med, high, high90, n, gap, archived, low_t, updated_at) VALUES (?, ?, ?, 'Real deal', ?, NULL, 'ZAR', ?, ?, ?, ?, 9, NULL, 0, ?, ?)")
        .run(url, host.replace(/^www\./, ""), title, price, price, med, med * 1.2, med * 1.2, now - 30 * DAY, now - DAY);
      db.prepare("INSERT INTO tracked (url, title, added_at, last_checked, last_status, host) VALUES (?, ?, ?, ?, 'ok', 'x')").run(url, title, now - 60 * DAY, now - 3600e3);
      db.prepare("INSERT INTO checks (url, ts, price, currency) VALUES (?, ?, ?, 'ZAR')").run(url, now - 3600e3, price);
    });
    const mod = (await import(pathToFileURL(new URL("../../dist/worker.js", import.meta.url).pathname).href + "?w=" + now)).default;
    const get = (path) => mod.fetch(new Request("https://eish.veldwire.com" + path, { headers: { "user-agent": "Mozilla/5.0 Chrome/131 e2e-weight" } }), env, { waitUntil() {} });
    const home = await get("/"); const html = await home.text();
    assert.equal(home.status, 200);
    const cards = (html.match(/<a class="dcard"/g) || []).length;
    assert.equal(cards, 4, "10 deals in the data: the strip shows 4 cards");
    const bytes = async (path) => { const r = await get(path); return r.status === 200 ? (await r.arrayBuffer()).byteLength : null; };
    const w = await homeWeight(Buffer.byteLength(html), html, bytes);
    console.log("live weight estimate:", w.total, "B", JSON.stringify(w.parts));
    assert.deepEqual(w.missing, [], "every part was measured: " + w.missing.join(", "));
    assert.ok(w.parts.some((x) => /^\/fonts\/mono/.test(x.path)), "the mono font (used by the prices on the cards) is counted");
    assert.ok(w.total <= HOME_BUDGET, `${w.total} B is over the budget of ${HOME_BUDGET} B`);
    assert.ok(w.total <= HOME_BUDGET - 20 * 1024, `${w.total} B leaves less than 20 KB of room under the budget (a margin for the next change)`);
  });
});
