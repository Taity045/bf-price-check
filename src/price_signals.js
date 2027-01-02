// ---------- SA price honesty signals: verified 90-day low + pre-sale "fake special" hike ----------
// Shared by the Worker (joined in build.py) and the result page (/*PRICE_SIGNALS*/). Pure helpers only:
// no network, no D1. Numbers come from day-merged older prices already used by judge().
//
// Strict thresholds on purpose. Thin history must NEVER accuse a shop of a fake special, and must
// NEVER claim a verified 90-day low. Prefer "insufficient" / silence over a false badge.

const PS_DAY = 864e5;
const PS_LOW90_MIN = 5;          // older day-points inside the 90-day window
const PS_LOW90_SPAN = 45;        // first→last observation in that window must span this many days
const PS_FAKE_MIN = 6;           // older day-points overall
const PS_FAKE_SPAN = 30;         // overall history span (days)
const PS_BASELINE_MIN = 3;       // points that define the pre-hike baseline
const PS_HIKE_PCT = 0.08;        // peak at least 8% above baseline median
const PS_HIKE_ABS = { ZAR: 10, GBP: 1, EUR: 1, USD: 1 }; // and at least this much money
const PS_SALE_NEAR = 0.05;       // "sale" is back within 5% of the old baseline (or below it)
const PS_LOW_SLACK = 1.005;      // today may be 0.5% above the observed low (rounding)

const psMinAbs = (ccy) => PS_HIKE_ABS[ccy] || 1;
const psBigEnough = (from, to, ccy) => Math.abs(to - from) >= Math.max(0.05 * from, ccy === "ZAR" ? 5 : 0.5);
const psDay = (t) => new Date(t).toISOString().slice(0, 10);
const psSpanDays = (pts) => {
  if (!pts || pts.length < 2) return 0;
  const ts = pts.map((p) => p.t).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (ts.length < 2) return 0;
  return (ts[ts.length - 1] - ts[0]) / PS_DAY;
};
const psMedian = (a) => {
  const s = [...a].filter((x) => x > 0).sort((x, y) => x - y), n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null;
};
const psMoneyHint = (n, ccy) => (ccy === "ZAR" ? "R" : ccy === "GBP" ? "£" : (ccy || "") + " ") + (Number.isInteger(n) ? n : Number(n).toFixed(2));
const psWhen = (t) => (Number.isFinite(t) ? psDay(t) : null);

// Filter to finite priced points with timestamps. Missing timestamps are dropped (never guessed).
function psClean(pts) {
  return (pts || []).filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.price) && p.price > 0)
    .slice().sort((a, b) => a.t - b.t || a.price - b.price);
}

// Verified 90-day low vs shallow / no-change / insufficient.
// older = day-merged points strictly before today (same rule as judge).
function low90Signal(older, price, ccy, nowMs = Date.now()) {
  const out = { status: "insufficient", price: null, at: null, today_is_low: false, n90: 0, span_days: 0, median90: null, explain: "Not enough prices in the last 90 days to verify a 90-day low." };
  if (!Number.isFinite(price) || price <= 0) return out;
  const win = psClean(older).filter((p) => p.t >= nowMs - 90 * PS_DAY && p.t < nowMs);
  out.n90 = win.length;
  out.span_days = Math.round(psSpanDays(win) * 10) / 10;
  if (win.length < PS_LOW90_MIN || out.span_days < PS_LOW90_SPAN) {
    if (win.length >= 2) {
      const lo = win.reduce((m, x) => (x.price < m.price ? x : m));
      out.price = lo.price; out.at = lo.t;
      out.status = "shallow";
      out.explain = `Only ${win.length} older prices across ${out.span_days} days in the last 90 days (need ${PS_LOW90_MIN} prices spanning ${PS_LOW90_SPAN}+ days). Lowest seen: ${psMoneyHint(lo.price, ccy)} on ${psWhen(lo.t)}.`;
    }
    return out;
  }
  const lo = win.reduce((m, x) => (x.price < m.price || (x.price === m.price && x.t > m.t) ? x : m));
  const med = psMedian(win.map((x) => x.price));
  out.price = lo.price; out.at = lo.t; out.median90 = med;
  const atLow = price <= lo.price * PS_LOW_SLACK;
  out.today_is_low = atLow;
  if (!atLow) {
    out.status = "no_change";
    out.explain = `Not a 90-day low. Lowest in 90 days: ${psMoneyHint(lo.price, ccy)} on ${psWhen(lo.t)}. Today: ${psMoneyHint(price, ccy)}.`;
    return out;
  }
  // At the low, but if it barely moved vs the 90-day usual price, call it no_change (flat catalogue).
  if (med != null && !psBigEnough(med, price, ccy) && price >= med * 0.98) {
    out.status = "no_change";
    out.explain = `Price is flat near the 90-day usual ${psMoneyHint(med, ccy)}. Lowest was ${psMoneyHint(lo.price, ccy)} on ${psWhen(lo.t)}.`;
    return out;
  }
  out.status = "verified";
  out.explain = `Verified 90-day low: ${psMoneyHint(price, ccy)} today matches the lowest of ${win.length} older prices since ${psWhen(win[0].t)} (low ${psMoneyHint(lo.price, ccy)} on ${psWhen(lo.t)}; usual ${psMoneyHint(med, ccy)}).`;
  return out;
}

// Pre-sale hike ("fake special"): shop raised the price above a prior baseline, then dropped it
// (and/or showed a high "was") so the "special" looks bigger than the real saving.
function fakeSpecialSignal(older, price, was, ccy, nowMs = Date.now()) {
  const out = { status: "insufficient", hike_from: null, hike_at: null, peak: null, peak_at: null, sale_price: price || null, was: was || null, explain: "Not enough price history to check for a pre-sale hike." };
  const pts = psClean(older).filter((p) => p.t < nowMs);
  if (!Number.isFinite(price) || price <= 0) return out;
  const span = psSpanDays(pts);
  if (pts.length < PS_FAKE_MIN || span < PS_FAKE_SPAN) {
    out.explain = `Need at least ${PS_FAKE_MIN} older prices spanning ${PS_FAKE_SPAN}+ days before judging a fake special (have ${pts.length} over ${Math.round(span)} days).`;
    return out;
  }
  // Baseline = median of the earliest half of the series (pre-hike catalogue level).
  const mid = Math.floor(pts.length / 2);
  const early = pts.slice(0, Math.max(PS_BASELINE_MIN, mid));
  if (early.length < PS_BASELINE_MIN) return out;
  const baseline = psMedian(early.map((p) => p.price));
  if (!(baseline > 0)) return out;
  const later = pts.slice(early.length);
  if (!later.length) { out.status = "clear"; out.explain = "No later prices after the baseline window."; return out; }
  // Peak after the baseline window: must clear both % and absolute floors.
  const peakPt = later.reduce((m, x) => (x.price > m.price ? x : m));
  const hikeAbs = Math.max(PS_HIKE_PCT * baseline, psMinAbs(ccy));
  if (!(peakPt.price >= baseline + hikeAbs)) {
    out.status = "clear";
    out.hike_from = baseline;
    out.explain = `No clear pre-sale hike. Peak after baseline was ${psMoneyHint(peakPt.price, ccy)}; baseline about ${psMoneyHint(baseline, ccy)}.`;
    return out;
  }
  // Sale back near (or under) the old baseline — the classic "hiked then specialled" shape.
  const nearBaseline = price <= baseline * (1 + PS_SALE_NEAR);
  const wasInflated = was && was >= peakPt.price * 0.97 && was > baseline * (1 + PS_HIKE_PCT);
  if (!nearBaseline && !wasInflated) {
    out.status = "clear";
    out.hike_from = baseline; out.peak = peakPt.price; out.peak_at = peakPt.t;
    out.explain = `Price rose to ${psMoneyHint(peakPt.price, ccy)} on ${psWhen(peakPt.t)}, but today's ${psMoneyHint(price, ccy)} is not back near the old baseline ${psMoneyHint(baseline, ccy)}.`;
    return out;
  }
  // Require the peak to sit after at least one baseline observation in time (not the same week).
  const earlyLast = early[early.length - 1].t;
  if (!(peakPt.t >= earlyLast + 7 * PS_DAY)) {
    out.status = "insufficient";
    out.explain = "Price moved quickly; need a clearer gap between the old baseline and the peak before calling a fake special.";
    return out;
  }
  out.status = "suspected";
  out.hike_from = baseline;
  out.hike_at = early[0].t;
  out.peak = peakPt.price;
  out.peak_at = peakPt.t;
  out.sale_price = price;
  out.was = was || null;
  const wasBit = was ? ` The shop's "was" ${psMoneyHint(was, ccy)} matches the hiked level.` : "";
  out.explain = `Suspected fake special: price was about ${psMoneyHint(baseline, ccy)} (from ${psWhen(early[0].t)}), rose to ${psMoneyHint(peakPt.price, ccy)} on ${psWhen(peakPt.t)}, then ${psMoneyHint(price, ccy)} today — back near the old price.${wasBit}`;
  return out;
}

// One object for API + UI. Safe defaults when inputs are thin or timestamps are missing.
function priceSignals(older, current, nowMs = Date.now()) {
  const price = current && Number.isFinite(current.price) ? current.price : null;
  const was = current && Number.isFinite(current.was) ? current.was : null;
  const ccy = current && current.currency ? current.currency : null;
  return {
    low90: low90Signal(older, price, ccy, nowMs),
    fake_special: fakeSpecialSignal(older, price, was, ccy, nowMs),
  };
}

function publicPriceSignals(sig) {
  if (!sig) return null;
  const l = sig.low90 || {}, f = sig.fake_special || {};
  return {
    low90: {
      status: l.status || "insufficient",
      price: l.price ?? null,
      at: l.at ?? null,
      today_is_low: !!l.today_is_low,
      n90: l.n90 || 0,
      span_days: l.span_days || 0,
      explain: l.explain || "",
    },
    fake_special: {
      status: f.status || "insufficient",
      hike_from: f.hike_from ?? null,
      hike_at: f.hike_at ?? null,
      peak: f.peak ?? null,
      peak_at: f.peak_at ?? null,
      sale_price: f.sale_price ?? null,
      was: f.was ?? null,
      explain: f.explain || "",
    },
  };
}
