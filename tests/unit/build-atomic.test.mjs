// build.py writes dist/worker.js and deploy_exec.js in one step (temporary file, then rename). Several tests run
// build.py while others read dist/worker.js, in separate processes at the same time: a reader must never see the
// file empty or half written (this made main red once: "FLM_FLYER in dist/worker.js", actual null).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const run = () => new Promise((ok, no) => { const p = spawn("python3", ["build.py"], { cwd: root, stdio: "ignore" }); p.on("exit", (c) => (c === 0 ? ok() : no(new Error("build.py exit " + c)))); });

test("dist/worker.js is always whole while build.py runs in 4 processes at once", async () => {
  const builds = Promise.all([run(), run(), run(), run()]);
  let done = false; builds.then(() => { done = true; }, () => { done = true; });
  let reads = 0, bad = 0;
  while (!done) {
    const b = readFileSync(new URL("dist/worker.js", root), "utf8"); reads++;
    if (!/^const FLM_FLYER = (.+);$/m.test(b) || !b.endsWith('";\n')) bad++;
    await new Promise((r) => setImmediate(r));
  }
  await builds;
  assert.ok(reads > 50, "read the file many times while the builds ran (" + reads + ")");
  assert.equal(bad, 0, bad + " of " + reads + " reads saw a missing or cut-off file");
  assert.deepEqual(readdirSync(new URL("dist/", root)).filter((f) => f !== "worker.js"), [], "no temporary file is left");
});

test("build.py writes both output files through write_atomic (temporary file, then rename)", () => {
  const src = readFileSync(new URL("build.py", root), "utf8");
  assert.match(src, /os\.replace\(tmp, path\)/);
  assert.match(src, /write_atomic\(root \/ "dist\/worker\.js", worker\)/);
  assert.match(src, /write_atomic\(root \/ "deploy_exec\.js", exec_js\)/);
});

// An ended flyer: build.py always builds every flyer in (the data is a fixed constant), and the Worker decides
// by the clock. Whatever the real date is, a flyer after its last day is never shown as current.
import { W } from "../helpers/load-worker.mjs";
test("every built flyer is in dist/worker.js, and is active only on its dates (fixed clock, not today's date)", () => {
  const built = readFileSync(new URL("dist/worker.js", root), "utf8");
  const consts = { flm: "FLM_FLYER", pnpflyer: "PNP_FLYER", sparflyer: "SPAR_FLYER", shopriteflyer: "SHOPRITE_FLYER" };
  assert.deepEqual(W.FLYERS.map((f) => f.id).sort(), Object.keys(consts).sort());
  for (const f of W.FLYERS) {
    const m = built.match(new RegExp("^const " + consts[f.id] + " = (.+);$", "m"));
    assert.ok(m, consts[f.id] + " is built in");
    const data = JSON.parse(m[1]);
    // a deal can have its own dates: the flyer is live from its first deal's first day to its last deal's last day
    const first = Date.parse(data.deals.map((d) => d.valid_from).sort()[0] + "T12:00:00Z"), last = Date.parse(data.deals.map((d) => d.valid_to).sort().pop() + "T12:00:00Z");
    assert.equal(W.flyerActive(W.flyerById(f.id), first), true, f.id + " on its first day");
    assert.equal(W.flyerActive(W.flyerById(f.id), last), true, f.id + " on its last day");
    assert.equal(W.flyerActive(W.flyerById(f.id), last + 2 * 864e5), false, f.id + " two days after the end");
    assert.equal(W.flyerSecondsLeft(W.flyerById(f.id), last + 2 * 864e5), 0, f.id + " has no time left");
  }
});
