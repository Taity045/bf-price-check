import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

const DAY = 864e5;
const now = Date.now();
const ago = (days) => now - days * DAY;
const pts = (prices, { start = 10, step = 7 } = {}) =>
  prices.map((price, i) => ({ t: ago(start + i * step), price }));

describe("low90Signal", () => {
  test("insufficient history stays silent (no false 90-day low)", () => {
    const s = W.low90Signal(pts([100], { start: 5, step: 3 }), 100, "ZAR", now);
    assert.equal(s.status, "insufficient");
    assert.equal(s.today_is_low, false);
  });
  test("shallow: a few points inside 90 days, not enough span", () => {
    const s = W.low90Signal([
      { t: ago(5), price: 90 }, { t: ago(10), price: 100 }, { t: ago(15), price: 100 },
      { t: ago(20), price: 100 }, { t: ago(25), price: 100 },
    ], 90, "ZAR", now);
    assert.equal(s.status, "shallow");
    assert.equal(s.price, 90);
  });
  test("verified 90-day low with deep history and a real drop", () => {
    const older = [];
    for (let d = 10; d <= 80; d += 7) older.push({ t: ago(d), price: d < 20 ? 80 : 120 });
    const s = W.low90Signal(older, 80, "ZAR", now);
    assert.equal(s.status, "verified");
    assert.equal(s.today_is_low, true);
    assert.ok(s.n90 >= 5);
    assert.ok(s.span_days >= 45);
    assert.match(s.explain, /Verified 90-day low/);
  });
  test("no_change when today is not the low", () => {
    const older = [];
    for (let d = 10; d <= 80; d += 7) older.push({ t: ago(d), price: 100 });
    const s = W.low90Signal(older, 120, "ZAR", now);
    assert.equal(s.status, "no_change");
    assert.equal(s.today_is_low, false);
  });
  test("flat catalogue near the usual price is no_change, not a badge", () => {
    const older = [];
    for (let d = 10; d <= 80; d += 7) older.push({ t: ago(d), price: 100 });
    const s = W.low90Signal(older, 100, "ZAR", now);
    assert.equal(s.status, "no_change");
  });
  test("missing timestamps are dropped", () => {
    const s = W.low90Signal([{ t: null, price: 50 }, { price: 40 }, { t: ago(20), price: 100 }], 50, "ZAR", now);
    assert.equal(s.status, "insufficient");
  });
});

describe("fakeSpecialSignal", () => {
  test("thin history never accuses", () => {
    const s = W.fakeSpecialSignal(pts([100, 150, 100]), 100, 150, "ZAR", now);
    assert.equal(s.status, "insufficient");
  });
  test("hike-then-sale back to old baseline is suspected", () => {
    // Baseline ~100 for ~5 weeks, then peak 150, then sale 100 with was 150.
    const older = [
      { t: ago(80), price: 100 }, { t: ago(70), price: 100 }, { t: ago(60), price: 100 },
      { t: ago(50), price: 100 }, { t: ago(40), price: 105 },
      { t: ago(25), price: 150 }, { t: ago(18), price: 150 }, { t: ago(10), price: 145 },
    ];
    const s = W.fakeSpecialSignal(older, 100, 150, "ZAR", now);
    assert.equal(s.status, "suspected");
    assert.ok(s.peak >= 145);
    assert.ok(s.hike_from <= 110);
    assert.match(s.explain, /fake special/i);
  });
  test("genuine sale from a stable high baseline is clear", () => {
    const older = [];
    for (let d = 10; d <= 80; d += 7) older.push({ t: ago(d), price: 150 });
    const s = W.fakeSpecialSignal(older, 120, 150, "ZAR", now);
    assert.equal(s.status, "clear");
  });
  test("volatile seasonal prices without a sale-back do not accuse", () => {
    const older = [
      { t: ago(80), price: 100 }, { t: ago(70), price: 130 }, { t: ago(60), price: 90 },
      { t: ago(50), price: 140 }, { t: ago(40), price: 95 }, { t: ago(30), price: 150 },
      { t: ago(20), price: 110 }, { t: ago(10), price: 145 },
    ];
    const s = W.fakeSpecialSignal(older, 140, null, "ZAR", now);
    assert.ok(s.status === "clear" || s.status === "insufficient");
  });
});

describe("judge + publicVerdict expose signals", () => {
  test("publicVerdict keeps old fields and adds signals", () => {
    const hist = {
      checks: pts([120, 120, 120]).map((p) => ({ ...p, currency: "ZAR" })),
      snaps: [],
    };
    // denser history for signals
    hist.checks = [];
    for (let d = 10; d <= 80; d += 7) hist.checks.push({ ts: ago(d), price: d < 20 ? 100 : 120, currency: "ZAR" });
    const j = W.judge({ status: "ok", price: 100, was: null, currency: "ZAR" }, hist);
    const p = W.publicVerdict(j);
    assert.ok(p.verdict);
    assert.equal(typeof p.n, "number");
    assert.ok(p.signals);
    assert.ok(["verified", "shallow", "no_change", "insufficient"].includes(p.low90_status));
    assert.ok(p.signals.low90);
    assert.ok(p.signals.fake_special);
  });
});
