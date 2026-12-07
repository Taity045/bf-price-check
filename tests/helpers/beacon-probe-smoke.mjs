// Post-deploy beacon probe (POST /api/agg-stats/beacon-probe), used by tests/stats_smoke.mjs.
// No key: one clear "probe skipped: no key" line, never a silent skip. Not ok: one retry after 5 s (a real person's
// save at the same moment can make one run miss). Not ok again: a WARNING line only. The deploy job never goes red
// because of this probe. Returns { status: "ok" | "warn" | "skipped", tries, lines }.
export async function beaconProbeSmoke({ site, key, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, ua = {} }) {
  const lines = [], say = (s) => { lines.push(s); log(s); };
  if (!key) { say("SKIP beacon probe: probe skipped: no key (AGG_STATS_KEY is not set for this step)"); return { status: "skipped", tries: 0, lines }; }
  let last = "";
  for (let i = 1; i <= 2; i++) {
    if (i > 1) await sleep(5000);
    let d = null, http = 0;
    try {
      const r = await fetchFn(site + "/api/agg-stats/beacon-probe", { method: "POST", headers: { ...ua, authorization: "Bearer " + key } });
      http = r.status; d = await r.json().catch(() => null);
    } catch (e) { last = "request failed: " + String((e && e.message) || e); }
    if (d && d.ok === true && d.result === "ok") { say(`PASS live: favourite_add and return_visit are counted and removed again${i > 1 ? " (on the retry)" : ""}`); return { status: "ok", tries: i, lines }; }
    if (http) last = `HTTP ${http} ${JSON.stringify(d)}`;
    if (i === 1) say(`RETRY beacon probe in 5 s: ${last}`);
  }
  say(`::warning title=Beacon probe failed twice::WARNING: the favourite_add / return_visit beacon probe failed twice (${last}). The deploy is not failed for this. Check /api/agg-stats/beacon-probe by hand.`);
  return { status: "warn", tries: 2, lines };
}
