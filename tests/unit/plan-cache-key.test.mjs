// PLAN-CACHE: the plan cache key is PL_VER plus a short hash of the planner's source (src/planner.js and
// src/plan_pick.js), built in by build.py as PL_SRC. Live 9bf8e8c: a plan cached by the old code (key plan-p7) hid the
// #87 shop words for 24 hours. Now any change to the planner source gives a new key, and the same source the same key.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { W, planSrcHash } from "../helpers/load-worker.mjs";

const root = new URL("../../", import.meta.url);
const ROOT = root.pathname;
const NEEDED = ["build.py", "public", "src", "data", "examples.json", "schema.sql"];
function copy(t) {
  const d = mkdtempSync(join(tmpdir(), "plan-hash-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  for (const f of NEEDED) cpSync(join(ROOT, f), join(d, f), { recursive: true });
  return d;
}
const cli = (d) => execFileSync("python3", ["build.py", "--plan-hash"], { cwd: d, encoding: "utf8" }).trim();
const build = (d) => { execFileSync("python3", ["build.py"], { cwd: d, stdio: "ignore" }); return (readFileSync(join(d, "dist/worker.js"), "utf8").match(/^const PL_SRC = "([0-9a-f]{8})";\n/) || [])[1]; };
const jsHash = (d) => planSrcHash(pathToFileURL(d + "/"));

describe("PLAN-CACHE: the planner source hash", () => {
  test("the key: plan-p8-<8 hex of the source hash>/<country>/<goal>", () => {
    assert.equal(W.PL_VER, "p8");
    assert.match(W.PL_SRC, /^[0-9a-f]{8}$/);
    assert.equal(W.PL_SRC, planSrcHash());
    assert.equal(W.PL_KEY, "p8-" + W.PL_SRC);
    assert.equal(W.plCacheKey("Braai for 20", "ZA"), "https://search-cache.eish.veldwire.com/plan-p8-" + W.PL_SRC + "/ZA/braai%20for%2020");
  });
  test("build.py and the test helper give the same hash; the same source on another path gives the same hash", (t) => {
    assert.equal(cli(ROOT), planSrcHash());
    const a = copy(t), b = copy(t);
    assert.equal(cli(a), cli(b)); assert.equal(cli(a), planSrcHash());
    assert.equal(jsHash(a), cli(a));
  });
  test("one changed byte in plan_pick.js or planner.js gives a new hash; another file does not change it", (t) => {
    const base = planSrcHash();
    const p = copy(t); appendFileSync(join(p, "src/plan_pick.js"), " ");
    assert.notEqual(cli(p), base); assert.equal(jsHash(p), cli(p));
    const q = copy(t); appendFileSync(join(q, "src/planner.js"), "\n");
    assert.notEqual(cli(q), base); assert.notEqual(cli(q), cli(p));
    const r = copy(t); appendFileSync(join(r, "src/search.js"), "\n");
    assert.equal(cli(r), base, "search.js is not planner source");
  });
  test("build.py injects the hash into dist/worker.js: the same build twice gives the same hash, a planner change a new one", (t) => {
    const d = copy(t);
    const h1 = build(d), h2 = build(d);
    assert.equal(h1, cli(d)); assert.equal(h1, h2);
    const worker = readFileSync(join(d, "dist/worker.js"), "utf8");
    assert.ok(worker.includes("plan-${PL_KEY}/"), "the key uses PL_KEY");
    const exec = readFileSync(join(d, "deploy_exec.js"), "utf8").split("\n")[5].trim();
    assert.equal(JSON.parse(exec.slice(13).replace(/;$/, "")), worker, "deploy_exec.js carries the same worker");
    appendFileSync(join(d, "src/plan_pick.js"), " ");
    const h3 = build(d);
    assert.notEqual(h3, h1); assert.equal(h3, cli(d));
  });
  test("without build.py or the helper (no PL_SRC): the key uses 'dev', never a wrong hash", () => {
    const line = readFileSync(new URL("src/planner.js", root), "utf8").match(/^const PL_KEY = .*$/m)[0];
    const key = (pre) => new Function(pre + 'const PL_VER = "p8";\n' + line + "\nreturn PL_KEY;")();
    assert.equal(key(""), "p8-dev");
    assert.equal(key('const PL_SRC = "0123abcd";\n'), "p8-0123abcd");
    assert.equal(key('const PL_SRC = "not a hash";\n'), "p8-dev");
  });
});
