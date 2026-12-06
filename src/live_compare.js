// The first live comparison covers South African small appliances. Search cards identify
// pages worth opening. Only the retailer's current offer can contribute a price.
function liveKind(title) {
  const kind = cmpNorm(title).match(/\b(air ?fryer|fryer|kettle|toaster|blender|mixer|food processor|coffee machine|espresso|juicer|slow cooker|pressure cooker|multi ?cooker|rice cooker)\b/);
  if (!kind) return null;
  if (/fryer/.test(kind[1])) return "fryer";
  if (kind[1] === "espresso") return "coffeemachine";
  return kind[1].replace(/ /g, "");
}
function liveAccessory(title) {
  return /\b(?:liners?|baskets?|trays?|racks?|lids?|jugs?|filters?|blades?)\s+for\b|\b(?:air ?fryer liners?|kettle filters?|blender blades?)\b/.test(cmpNorm(title));
}
function liveAppliance(product) {
  return product?.currency === "ZAR" && !!liveKind(product.title)
    && cmpCategory({ ...product, pageCategory: product.pageCategory || product.category }) === "appliances";
}

const cmpOfferKey = (id, shop, canon) => id.live_source
  ? `live-offer-v1:${shop}:${id.observed}:${canon}` : `cmp-${CMP_VER}:${shop}:${canon}`;

// Preserve manufacturer suffixes such as Philips HD9252/90 versus HD9252/50.
// Capacity and power tokens are attributes, never evidence of model identity.
function liveModels(product) {
  const codes = new Set();
  const text = [product.title, product.mpn].filter(Boolean).join(" ").toLowerCase();
  for (const token of text.match(/[a-z0-9]+(?:[-/.][a-z0-9]+)*/g) || []) {
    if (cmpCodes(token, product.brand).length && !/^\d.*(?:litres?|liters?|watts?)$/.test(token)) codes.add(token.replace(/[-.]/g, ""));
  }
  return codes;
}
function liveModelMatch(source, other) {
  const a = liveModels(source), b = liveModels(other);
  const conflict = [...a].some(x => [...b].some(y => x !== y && x.split("/")[0] === y.split("/")[0] && x.includes("/") && y.includes("/")))
    || cmpCodesConflict([...a], [...b]);
  return { conflict, code: [...a].find(x => b.has(x)) || null };
}

function liveRetailUrl(shop, raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && !u.username && !u.password && !u.port && shop.hosts.includes(stripWww(u.hostname))) return u;
  } catch {}
  return null;
}

async function liveAllowed(env, u) {
  const rb = await cmpRobotsRules(env, u.origin);
  if (rb.retry) throw new CmpError("Shop rules unavailable", "error");
  if (!robotsAllows(rb.rules, u.pathname + u.search)) throw new CmpError("Product page excluded by robots.txt", "robots");
}

// Keep the title, identifier, availability and delivery from the same Product node.
// Several Product nodes without a unique URL match cannot identify the selected offer.
function livePageOffer(html, url) {
  const nodes = [], variants = [];
  function collect(node, depth = 0) {
    if (depth > 8) return;
    if (Array.isArray(node)) { node.forEach(child => collect(child, depth + 1)); return; }
    if (!node || typeof node !== "object") return;
    if (node["@graph"]) collect(node["@graph"], depth + 1);
    if (typeHas(node, ["Product", "IndividualProduct", "ProductGroup", "ProductModel"])) {
      nodes.push(node);
      for (const v of [].concat(node.hasVariant || [])) if (v && typeHas(v, ["Product", "IndividualProduct", "ProductModel"]) && v.url && v.offers) variants.push(v);
    }
    else if (node.mainEntity && typeof node.mainEntity === "object") collect(node.mainEntity, depth + 1);
  }
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { collect(JSON.parse(m[1])); } catch {}
  }
  const samePage = n => {
    try { const u = new URL(n.url || n["@id"], url); u.hash = ""; return canonicalize(u).canon === canonicalize(new URL(url)).canon; } catch { return false; }
  };
  const specific = variants.filter(samePage);
  const selected = specific.length ? specific : nodes.length === 1 ? nodes : nodes.filter(n => (n.url || n["@id"]) && samePage(n));
  if (selected.length !== 1) return nodes.length ? { variant_required: true } : null;
  const node = selected[0], p = {};
  walkLd(node, p);
  if (specific.length === 1) p.selected_variant = true;
  return p;
}

function liveShopifyOffer(d, variant, sourceGtin) {
  const vs = Array.isArray(d.variants) ? d.variants : [];
  const same = sourceGtin && cmpGtinCheck(sourceGtin) ? vs.filter(v => cmpGtin(v.barcode) === sourceGtin) : [];
  const v = variant ? vs.find(v => String(v.id) === variant) : vs.length === 1 ? vs[0] : same.length === 1 && same[0].id ? same[0] : null;
  if (!v) return { variant_required: true };
  return { variant_id: vs.length > 1 ? String(v.id) : null, title: [d.title, v.title === "Default Title" ? "" : v.title].filter(Boolean).join(" "),
    brand: d.vendor, gtin: v.barcode, mpn: v.sku, price: Number.isSafeInteger(v.price) ? v.price / 100 : null,
    currency: "ZAR", in_stock: typeof v.available === "boolean" ? v.available : null };
}

async function liveRead(env, shop, id, url) {
  const u = liveRetailUrl(shop, url);
  if (!u) return null;
  await liveAllowed(env, u);
  if (await cmpShopBusy(env, shop)) throw new CmpError("Shop request limit reached", "busy");
  const opts = { timeout: 4500, redirects: 0, cacheTtl: 0 };
  let p;
  if (shop.kind === "takealot") {
    const plid = canonicalize(u).plid;
    if (!plid) return null;
    const target = new URL(takealotApiUrl(plid));
    await liveAllowed(env, target);
    p = takealotOffer(await cmpJson(target.href, opts));
  } else if (shop.kind === "shopify" && /^\/products\/[\w%-]+\/?$/.test(u.pathname)) {
    const target = new URL(u.pathname.replace(/\/$/, "") + ".js?country=ZA&currency=ZAR", u);
    await liveAllowed(env, target);
    const r = await cmpFetch(target.href, opts);
    const cc = (String(r.headers.get("set-cookie") || "").match(/cart_currency=([A-Z]{3})/) || [])[1];
    const d = JSON.parse(await readLimitedText(r));
    if ((cc && cc !== shop.cur) || (d.currency && d.currency !== shop.cur)) return null;
    p = liveShopifyOffer(d, u.searchParams.get("variant"), id.gtin);
    if (p.variant_id) u.searchParams.set("variant", p.variant_id);
  } else {
    p = livePageOffer(await cmpHtml(u.href, opts), u.href);
  }
  if (!p || p.error || !p.title || !p.price || !p.currency) {
    if (p?.variant_required) return null;
    throw new CmpError("Could not read the product offer", "error");
  }
  if (p.variant_required || p.currency !== id.currency) return null;
  const m = cmpMatch(id, { ...p, gtins: [p.gtin].filter(Boolean) }, { live: true });
  if (!m.level) return null;
  return { shop: shop.id, name: shop.name, url: u.href, title: p.title, level: m.level,
    price: p.price, currency: p.currency, delivery: p.delivery ?? null, in_stock: p.in_stock ?? null, checked_at: now() };
}

async function liveShop(env, shop, id, canon) {
  if (!id.gtin && (!id.brand || !id.codes.length)) return { status: "none" };
  const key = `live-link-v1:${shop.id}:${canon}`, saved = await keepGet(env, key);
  const visited = new Set();
  let failure = null, best = null;
  async function visit(url) {
    if (!url || visited.has(url)) return;
    visited.add(url);
    try {
      const offer = await liveRead(env, shop, id, url);
      if (!offer) return;
      if (!best || (offer.in_stock === true && best.in_stock !== true)
          || (offer.in_stock === best.in_stock && offer.price < best.price)) best = offer;
    } catch (e) { failure = { status: e.kind || "error", message: e.message }; }
  }
  if (saved?.url) await visit(saved.url);
  if (best?.in_stock !== true) {
    const ok = await cmpRobotsOk(env, shop);
    if (ok !== true && !best) return { status: ok === false ? "robots" : "error" };
    if (ok === true) {
      const model = [...liveModels(id)][0];
      const modelQuery = model && [id.brand, model].filter(Boolean).join(" ");
      const familyQuery = model?.includes("/") ? [id.brand, model.split("/")[0]].filter(Boolean).join(" ") : cmpQuery(id);
      const queries = [...new Set([id.gtin, modelQuery, familyQuery].filter(Boolean))];
      let reads = 0;
      for (const q of queries.slice(0, CMP_MAX_SEARCHES)) {
        if (await cmpShopBusy(env, shop)) { failure = { status: "busy" }; break; }
        try {
          const cards = await CMP_SEARCH[shop.kind](shop, q);
          const scored = cards.map(c => ({ c, m: cmpMatch(id, c, { live: true }) }));
          scored.sort((a, b) => (CMP_RANK[b.m.level] || 0) - (CMP_RANK[a.m.level] || 0));
          for (const { c, m } of scored) {
            if (visited.has(c.url) || !liveRetailUrl(shop, c.url) || reads >= CMP_MAX_DETAILS) continue;
            if (!m.level && !(q === id.gtin && ["needs a verified barcode or model", "brand not in name"].includes(m.why))) continue;
            reads++;
            await visit(c.url);
          }
        } catch (e) { failure = { status: e.kind || "error", message: e.message }; }
        if (best?.in_stock === true || reads >= CMP_MAX_DETAILS) break;
      }
    }
  }
  if (!best) return failure || { status: "none" };
  await keepPut(env, key, { url: best.url }, 30 * DAY_MS);
  return { status: "match", match: best };
}
