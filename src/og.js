// ---------- share image (PNG) ----------
// Draws a 1200x630 card with pre-made anti-aliased glyphs (src/og_font.js) and writes a PNG. No wasm needed.
const OG_W = 1200, OG_H = 630;
let ogGlyphs = null;
async function inflate(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const ds = new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("deflate")));
  return new Uint8Array(await ds.arrayBuffer());
}
async function loadGlyphs() {
  if (ogGlyphs) return ogGlyphs;
  const g = {};
  for (const k of Object.keys(OG_FONT)) g[k] = { ...OG_FONT[k], bits: await inflate(OG_FONT[k].d) };
  return (ogGlyphs = g);
}
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
class Canvas {
  constructor(w, h, bg) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 3); this.rect(0, 0, w, h, bg); }
  rect(x, y, w, h, col, a = 1) {
    const [r, g, b] = hex(col);
    x = Math.max(0, Math.round(x)); y = Math.max(0, Math.round(y));
    const x2 = Math.min(this.w, x + Math.round(w)), y2 = Math.min(this.h, y + Math.round(h));
    if (x2 <= x || y2 <= y) return;
    const p = this.px;
    if (a >= 1) {
      const row = new Uint8Array((x2 - x) * 3);
      for (let i = 0; i < row.length; i += 3) { row[i] = r; row[i + 1] = g; row[i + 2] = b; }
      for (let j = y; j < y2; j++) p.set(row, (j * this.w + x) * 3);
      return;
    }
    for (let j = y; j < y2; j++) for (let i = x; i < x2; i++) {
      const o = (j * this.w + i) * 3;
      p[o] += (r - p[o]) * a; p[o + 1] += (g - p[o + 1]) * a; p[o + 2] += (b - p[o + 2]) * a;
    }
  }
  disc(cx, cy, rad, col) {
    const [r, g, b] = hex(col);
    for (let j = Math.floor(cy - rad - 1); j <= cy + rad + 1; j++) for (let i = Math.floor(cx - rad - 1); i <= cx + rad + 1; i++) {
      if (i < 0 || j < 0 || i >= this.w || j >= this.h) continue;
      const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy), a = Math.max(0, Math.min(1, rad - d + 0.5));
      if (!a) continue;
      const o = (j * this.w + i) * 3, p = this.px;
      p[o] += (r - p[o]) * a; p[o + 1] += (g - p[o + 1]) * a; p[o + 2] += (b - p[o + 2]) * a;
    }
  }
  text(font, str, x, base, col, maxW) {
    const [r, g, b] = hex(col);
    let pen = x;
    for (const ch of str) {
      const gl = font.g[ch] || font.g["?"];
      if (maxW && pen + gl[5] > x + maxW) break;
      const [off, w, h, l, t] = gl;
      const gx = Math.round(pen + l), gy = Math.round(base + t);
      for (let j = 0; j < h; j++) {
        const yy = gy + j; if (yy < 0 || yy >= this.h) continue;
        for (let i = 0; i < w; i++) {
          const a = font.bits[off + j * w + i] / 255; if (!a) continue;
          const xx = gx + i; if (xx < 0 || xx >= this.w) continue;
          const o = (yy * this.w + xx) * 3, p = this.px;
          p[o] += (r - p[o]) * a; p[o + 1] += (g - p[o + 1]) * a; p[o + 2] += (b - p[o + 2]) * a;
        }
      }
      pen += gl[5];
    }
    return pen - x;
  }
}
const measure = (font, s) => [...s].reduce((w, ch) => w + (font.g[ch] || font.g["?"])[5], 0);
function ogClean(s) { return String(s || "").replace(/[\u00a0\u202f\u2009]/g, " ").replace(/[^\x20-\x7e£€–—…‘’“”·×→]/g, ""); }
function wrap(font, s, maxW, maxLines) {
  const words = ogClean(s).split(/\s+/).filter(Boolean), lines = [];
  let line = "";
  for (const w of words) {
    const t = line ? line + " " + w : w;
    if (measure(font, t) <= maxW) { line = t; continue; }
    if (line) lines.push(line);
    line = w;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    let last = lines[maxLines - 1];
    while (last && measure(font, last + "…") > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = last.replace(/\s+$/, "") + "…";
  }
  return lines;
}
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length); out.set([...type].map((c) => c.charCodeAt(0)), 4); out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
async function encodePng(cv) {
  const raw = new Uint8Array((cv.w * 3 + 1) * cv.h);
  for (let y = 0; y < cv.h; y++) { raw[y * (cv.w * 3 + 1)] = 0; raw.set(cv.px.subarray(y * cv.w * 3, (y + 1) * cv.w * 3), y * (cv.w * 3 + 1) + 1); }
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, cv.w); dv.setUint32(4, cv.h); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const OG_LOC = { ZAR: "en-ZA", GBP: "en-GB", EUR: "en-IE", USD: "en-US" };
function ogMoney(v, cur) {
  if (v == null) return "";
  try { return new Intl.NumberFormat(OG_LOC[cur] || "en-GB", { style: "currency", currency: cur || "USD", ...(Number.isInteger(v) ? { minimumFractionDigits: 0 } : {}) }).format(v).replace(/[\u00a0\u202f]/g, " "); } catch { return (cur ? cur + " " : "") + v; }
}
const VCOL = { "Real deal": "#0b7a3e", "Decent deal": "#0b7a3e", "Fake discount": "#cc2418", "Pricier than usual": "#cc2418", "Same old price": "#8a5a00", "Likely inflated was price": "#cc2418", "Seen cheaper before": "#8a5a00", "Seen at this price before": "#8a5a00" };
async function renderOg(info) {
  const F = await loadGlyphs();
  const ink = "#111214", mut = "#5f6368", line = "#e3e5e8";
  const col = VCOL[info.verdict] || ink;
  const cv = new Canvas(OG_W, OG_H, "#fbfaf6");
  cv.rect(0, 0, OG_W, 14, col);
  cv.rect(72, 68, 40, 28, ink); cv.rect(75, 71, 34, 22, "#ffc21a"); // price tag mark
  cv.text(F.s, BRAND, 120, 93, ink);
  if (!info.verdict && !info.price) {
    wrap(F.h1, "You think you found a good deal? Let's find out!", 1056, 3).forEach((l, i) => cv.text(F.h1, l, 72, 250 + i * 92, ink));
    cv.text(F.b, "Search for a product or paste a link. Compare the prices.", 72, 520, mut);
    cv.rect(0, OG_H - 24, OG_W, 24, "#ffc21a");
    return encodePng(cv);
  }
  cv.text(F.h1, ogClean(info.verdict || "Is this deal real?"), 72, 205, col, 1056);
  const tl = wrap(F.b, info.title || info.host || "", 1056, 2);
  tl.forEach((l, i) => cv.text(F.b, l, 72, 265 + i * 46, ink));
  const yP = 265 + tl.length * 46 + 80;
  const pw = cv.text(F.h2, ogMoney(info.price, info.currency), 72, yP, ink);
  if (info.was) {
    const ws = "was " + ogMoney(info.was, info.currency);
    const x0 = 72 + pw + 28, ww = measure(F.b, ws), w0 = measure(F.b, "was ");
    cv.text(F.b, ws, x0, yP, mut);
    cv.rect(x0 + w0, yP - 12, ww - w0, 3, mut);
  }
  // facts line
  const facts = [];
  if (info.verdict === "Fake discount" && info.high90) facts.push(`Highest in 90 days: ${ogMoney(info.high90, info.currency)}`);
  else if (info.low) facts.push(`Lowest we found: ${ogMoney(info.low, info.currency)}`);
  if (info.med) facts.push(`Usual: ${ogMoney(info.med, info.currency)}`);
  if (!info.verdict && info.was && info.price) facts.push(`The shop says ${Math.round((1 - info.price / info.was) * 100)}% off. We need more history to judge.`);
  if (facts.length) cv.text(F.s, ogClean(facts.join("  ·  ")), 72, yP + 62, mut, 640);
  // sparkline
  const pts = (info.pts || []).slice(-40);
  const cx0 = 800, cx1 = 1120, cy0 = 330, cy1 = 470;
  if (pts.length >= 2) {
    const ys = pts.map((p) => p.price).concat(info.price ? [info.price] : []), lo = Math.min(...ys), hi = Math.max(...ys) === lo ? lo * 1.1 + 1 : Math.max(...ys);
    const t0 = pts[0].t, t1 = Date.now();
    const X = (t) => cx0 + ((t - t0) / Math.max(1, t1 - t0)) * (cx1 - cx0), Y = (v) => cy1 - ((v - lo) / (hi - lo)) * (cy1 - cy0);
    cv.rect(cx0, cy1 + 6, cx1 - cx0, 2, line);
    const all = pts.map((p) => ({ x: X(p.t), y: Y(p.price) }));
    if (info.price) all.push({ x: cx1, y: Y(info.price) });
    for (let i = 1; i < all.length; i++) {
      const a = all[i - 1], b = all[i];
      cv.rect(a.x, a.y - 2, b.x - a.x + 2, 4, ink);
      cv.rect(b.x - 1, Math.min(a.y, b.y) - 2, 4, Math.abs(b.y - a.y) + 4, ink);
    }
    if (info.price) { cv.disc(cx1, Y(info.price), 11, ink); cv.disc(cx1, Y(info.price), 8, "#ffc21a"); }
    cv.text(F.s, "Prices we found", cx0, cy1 + 46, mut);
  }
  cv.rect(0, OG_H - 64, OG_W, 64, "#ffc21a"); cv.rect(0, OG_H - 66, OG_W, 2, ink);
  cv.text(F.s, ogClean(`${info.host || ""}  ·  Prices from the shop and the Internet Archive`), 72, OG_H - 24, ink, 1056);
  return encodePng(cv);
}
async function ogInfo(env, canon) {
  await ensureFeatureTables(env);
  const v = await env.DB.prepare("SELECT * FROM verdicts WHERE url = ?").bind(canon).first();
  const host = stripWww(new URL(canon).hostname.toLowerCase());
  const hist = await storedHistory(env, canon);
  if (v) return { ...v, host, pts: historyPoints(hist, v.currency, v.price).pts, verdict: v.verdict === "Not enough history" ? null : v.verdict };
  const cur = await latestCurrent(env, canon);
  if (cur && cur.price) return { host, title: cur.title, price: cur.price, was: cur.was, currency: cur.currency, pts: historyPoints(hist, cur.currency, cur.price).pts, updated_at: cur.checked_at };
  return null;
}
async function apiOg(req, env) {
  const u = new URL(req.url).searchParams.get("u") || "";
  let canon = null;
  if (u) { const vv = validateUrl(u); if (vv.url) canon = canonicalize(vv.url).canon; }
  let info = null;
  if (canon) { const tr = await env.DB.prepare("SELECT url FROM tracked WHERE url = ?").bind(canon).first(); if (tr) info = await ogInfo(env, canon); }
  const key = "og-v3:" + (info ? canon + ":" + (info.updated_at || 0) : "home");
  const c = await cacheGet(env, key);
  let png;
  if (c && c.b64) png = Uint8Array.from(atob(c.b64), (x) => x.charCodeAt(0));
  else {
    // AB-15: if the card can't be made, the fixed card (never a broken preview image)
    try { png = await renderOg(info || {}); }
    catch { const b = Uint8Array.from(atob(STATIC_IMG["og-home.png"]), (x) => x.charCodeAt(0)); return new Response(b, { headers: { "content-type": "image/png", "content-length": String(b.length), "cache-control": "public, max-age=300" } }); }
    let s = ""; for (let i = 0; i < png.length; i += 0x8000) s += String.fromCharCode(...png.subarray(i, i + 0x8000));
    if (png.length < 700000) await cachePut(env, key, { b64: btoa(s) }, 7 * DAY_MS).catch(() => {});
  }
  return new Response(png, { headers: { "content-type": "image/png", "content-length": String(png.length), "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" } });
}
// AB-15: the OG and Twitter tags for one page (the same shape for every shared link, in the first part of <head>).
function ogMeta({ title, desc, pageUrl, img, type }) {
  return `<!--OG--><meta property="og:type" content="website">\n<meta property="og:site_name" content="${escHtml(BRAND)}">\n<meta property="og:locale" content="en_ZA">\n<meta property="og:title" content="${escHtml(title)}">\n<meta property="og:description" content="${escHtml(desc)}">\n<meta property="og:url" content="${escHtml(pageUrl)}">\n<meta property="og:image" content="${escHtml(img)}">\n<meta property="og:image:secure_url" content="${escHtml(img)}">\n<meta property="og:image:type" content="${type}">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:alt" content="${escHtml(BRAND)} price check">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:title" content="${escHtml(title)}">\n<meta name="twitter:description" content="${escHtml(desc)}">\n<meta name="twitter:image" content="${escHtml(img)}"><!--/OG-->`;
}
// AB-15: a shared search or Ask AI link (/?q=…&c=ZA, &m=ai): its own title, words and og:url (the fixed card image).
function ogSearchMeta(url, html) {
  const sp = url.searchParams;
  const q = ogClean(String(sp.get("q") || "")).replace(/[<>"]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (q.length < 2) return html;
  const c = /^(gb|uk)$/i.test(sp.get("c") || "") ? "GB" : "ZA", ai = sp.get("m") === "ai", pl = sp.get("m") === "plan";
  const where = c === "GB" ? "the UK" : "South Africa";
  const pageUrl = url.origin + "/?q=" + encodeURIComponent(q).replace(/%20/g, "+") + "&c=" + c + (ai ? "&m=ai" : pl ? "&m=plan" : "");
  const title = pl ? `Shopping list: \u201c${q}\u201d · ${BRAND}` : ai ? `Ask AI: \u201c${q}\u201d · ${BRAND}` : `Prices for \u201c${q}\u201d · ${BRAND}`;
  const desc = pl ? `A shopping list for \u201c${q}\u201d, with today's prices at shops in ${where}. Tap to see it.` : ai ? `Top picks from real products at shops in ${where}, with today's prices. Tap to see them.` : `Today's prices for \u201c${q}\u201d at shops in ${where}. Tap to see them and compare.`;
  return html.replace(/<!--OG-->[\s\S]*?<!--\/OG-->/, () => ogMeta({ title, desc, pageUrl, img: url.origin + "/og-home.jpg", type: "image/jpeg" }));
}
// Server-side meta tags for shared links (/?u=...), so chat apps show the verdict and price.
async function homeWithMeta(req, env, html, ctx) {
  const url = siteUrl(req, env);   // og:url and the card image use the site's own host (src/brand.js)
  const u = url.searchParams.get("u") || url.searchParams.get("url");
  if (!u) return url.searchParams.get("q") ? ogSearchMeta(url, html) : html;
  const vv = validateUrl(u); if (!vv.url) return html;
  const canon = canonicalize(vv.url).canon;
  const pageUrl = url.origin + "/?u=" + encodeURIComponent(u);
  let info = null;
  try { const tr = await env.DB.prepare("SELECT url FROM tracked WHERE url = ?").bind(canon).first(); if (tr) info = await ogInfo(env, canon); } catch {}
  if (!info) {
    // AB-15: a product we have not checked yet: the fixed card, but the link's own og:url and the shop's name
    let host = ""; try { host = stripWww(new URL(canon).hostname.toLowerCase()); } catch {}
    return html.replace(/<!--OG-->[\s\S]*?<!--\/OG-->/, () => ogMeta({ title: `Is this a good deal?${host ? " A product at " + host : ""}`, desc: "Tap to check today's price and compare it with older prices from the same shop.", pageUrl, img: url.origin + "/og-home.jpg", type: "image/jpeg" }));
  }
  const money = (v) => ogMoney(v, info.currency);
  const title = `${info.verdict ? info.verdict + ": " : ""}${info.title || info.host}`.slice(0, 120);
  // AB-47: today's price first, then the lowest price we found (only from real history), then the shop's "was" price
  const desc = [info.price ? `${money(info.price)} today.` : "", info.low ? `Lowest we found: ${money(info.low)}.` : "", info.was ? `The shop says it was ${money(info.was)}.` : "",
    info.verdict === "Fake discount" && info.high90 ? `The highest price in 90 days was ${money(info.high90)}.` : ""].filter(Boolean).join(" ") || "Tap to check today's price and compare it with older prices.";
  // AB-15: the product card is always the image. /og.png makes it on the first request (about 0.2 s) and keeps it in
  // the Cloudflare cache (og-v3, AB-44), so the first share of a product shows its own card too, also on a cold cache.
  const img = `${url.origin}/og.png?u=${encodeURIComponent(canon)}&v=${info.updated_at || 0}`;
  if (ctx && ctx.waitUntil) ctx.waitUntil(cacheGet(env, "og-v3:" + canon + ":" + (info.updated_at || 0)).then((r) => (r ? null : apiOg(new Request(img), env))).catch(() => {}));
  const meta = ogMeta({ title, desc, pageUrl, img, type: "image/png" });
  const ns = `<noscript><div class="card" style="margin-top:20px"><p class="small">${escHtml(info.host || "")}</p><h2>${escHtml(info.title || "")}</h2>${info.verdict ? `<p><b>${escHtml(info.verdict)}</b></p>` : ""}<p class="num">${escHtml(desc)}</p><p class="small">Turn on JavaScript to see the full price history.</p></div></noscript>`;
  return html.replace(/<!--OG-->[\s\S]*?<!--\/OG-->/, () => meta).replace("<!--NOSCRIPT-->", ns);
}
