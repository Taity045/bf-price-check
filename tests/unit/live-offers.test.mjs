import { test } from "node:test";
import assert from "node:assert/strict";
import { W } from "../helpers/load-worker.mjs";

const ts = 1800000000000, gtin = "8710103942127";
const offer = (shop, price, delivery, overrides) => ({
  shop, price, delivery, level: "model", in_stock: true, currency: "ZAR", checked_at: ts, ...overrides,
});
test("the lowest item price and the lowest quoted delivered total can be at different shops", () => {
  const a = offer("source", 819, 69, { level: "source" }), b = offer("Hirsch's", 849, 0), c = offer("Loot", 799, null);
  const rank = W.rankLiveOffers([a, b, c], "ZAR", ts);
  assert.deepEqual(rank.item, [c]); assert.deepEqual(rank.delivered, [b]); assert.equal(rank.quoted, 2);
});
test("unknown stock, stale prices, unverified matches and other currencies cannot win", () => {
  const valid = offer("source", 819, 69);
  const excluded = [{ in_stock: null }, { in_stock: false }, { level: "ai" }, { level: "name" }, { currency: "GBP" },
    { checked_at: ts - W.LIVE_OFFER_TTL }, { checked_at: ts + 1 }, { price: 0 }, { price: null }];
  const rank = W.rankLiveOffers([valid, ...excluded.map(x => offer("other", 1, 0, x))], "ZAR", ts);
  assert.deepEqual(rank.eligible, [valid]); assert.deepEqual(rank.delivered, [valid]);
  assert.deepEqual(W.rankLiveOffers([], "ZAR", ts).item, []);
});
test("ties use cents, including an explicitly free delivery", () => {
  const a = offer("A", 800.10, 0.20), b = offer("B", 800.30, 0), c = offer("C", 800.10, null);
  const rank = W.rankLiveOffers([a, b, c], "ZAR", ts);
  assert.deepEqual(rank.item, [a, c]); assert.deepEqual(rank.delivered, [a, b]);
});
const shipment = { shippingRate: { currency: "ZAR", value: "0" }, shippingDestination: { addressCountry: "ZA" } };
test("delivery must be a public unconditional quote for all of South Africa", () => {
  const fee = (d, o = {}) => W.liveDelivery({ shippingDetails: d, ...o }, "ZAR");
  assert.equal(fee(shipment), 0);
  for (const d of [null, [], [shipment, shipment], { ...shipment, doesNotShip: true }, { ...shipment, shippingDestination: { addressCountry: "ZA", postalCode: "8001" } },
    { ...shipment, shippingRate: { currency: "GBP", value: 0 } }, { ...shipment, shippingRate: { currency: "ZAR", value: null } }]) assert.equal(fee(d), null);
  assert.equal(fee(shipment, { validForMemberTier: "club" }), null);
});
const url = "https://www.hirschs.co.za/philips-air-fryer";
const product = { "@type": "Product", name: "Philips Air Fryer HD9252/90 Black 4.1L 1400W", brand: "Philips", gtin13: gtin, url,
  offers: { "@type": "Offer", price: "819", priceCurrency: "ZAR", availability: "https://schema.org/InStock", shippingDetails: shipment } };
const page = (...nodes) => '<script type="application/ld+json">' + JSON.stringify({ "@graph": nodes }) + '</script>';
test("stock and delivery belong to the selected product and offer", () => {
  const other = { ...product, url: url + "-other", name: "Cheaper mixer", offers: { ...product.offers, price: "15" } };
  const item = W.livePageOffer(page(other, product), url);
  assert.deepEqual([item.title, item.price, item.delivery, item.in_stock], [product.name, 819, 0, true]);
  assert.equal(W.livePageOffer(page(other, product), url + "-none").variant_required, true);
  const group = { "@type": "ProductGroup", url, hasVariant: [other, { ...product, url: url + "?variant=3" }] };
  assert.equal(W.livePageOffer(page(group), url).variant_required, true);
  assert.equal(W.livePageOffer(page(group), url + "?variant=3").selected_variant, true);
  for (const offers of [[product.offers, product.offers], { "@type": "AggregateOffer", lowPrice: 5, offers: product.offers }, { ...product.offers, validForMemberTier: "club" }]) {
    assert.equal(W.livePageOffer(page({ ...product, offers }), url).variant_required, true);
  }
  assert.equal(W.livePageOffer(page({ ...product, offers: { ...product.offers, availability: "PreOrder" } }), url).in_stock, undefined);
});
test("same barcode or model cannot override an explicit variant conflict", () => {
  // Use a GS1 check digit for the sample identifier.
  const g = "4006381333931";
  const src = W.cmpIdentity({ title: product.name, brand: "Philips", gtin: g, price: 819 }, url);
  const match = (title, gtins = [g], brand = "Philips") => W.cmpMatch(src, { title, brand, gtins, price: 820 }, { live: true }).level;
  assert.equal(match(product.name), "barcode");
  assert.equal(match(product.name, []), "model");
  for (const [a, b] of [["Black", "White"], ["4.1L", "5L"], ["1400W", "1700W"], ["Air Fryer", "Toaster"], ["HD9252/90", "HD9252/50"]]) assert.equal(match(product.name.replace(a, b)), null, b);
  for (const extra of [" combo", " replacement basket", " refurbished", " 2-pack", " basket for Philips"]) assert.equal(match(product.name + extra), null, extra);
  assert.equal(match(product.name, [], "Other"), null);
  assert.equal(match("Philips Air Fryer 4.1L Black", []), null);
});
test("a Shopify parent needs an unambiguous variant and its own price and stock", () => {
  const d = { title: "Philips HD9252 Kettle", vendor: "Philips", variants: [
    { id: 1, title: "Black", sku: "HD9252/90", price: 81900, available: false, barcode: "4006381333931" },
    { id: 2, title: "White", sku: "HD9252/50", price: 89900, available: true, barcode: "195949688584" },
  ] };
  assert.equal(W.liveShopifyOffer(d, null).variant_required, true);
  assert.equal(W.liveShopifyOffer(d, "1").in_stock, false);
  const p = W.liveShopifyOffer(d, null, "195949688584");
  assert.deepEqual([p.variant_id, p.price, p.in_stock], ["2", 899, true]);
});

test("Takealot stock comes from the selected public offer, even with a membership shipping message", () => {
  const read = (overrides = {}) => W.takealotOffer({ core: { title: "Philips NA130/00" }, buybox: { items: [
    { price: 50, is_selected: false, stock_availability: { status: "In stock" } },
    { price: 1098, is_selected: true, stock_availability: { status: "In stock" }, shipping_message: { code: "takealotmore" }, ...overrides },
  ] } });
  assert.deepEqual([read().price, read().in_stock, read().delivery], [1098, true, undefined]);
  assert.equal(read({ stock_availability: { status: "Out of stock" } }).in_stock, false);
  assert.equal(read({ stock_availability: { is_leadtime: true } }).in_stock, undefined);
  assert.equal(read({ is_preorder: true }).in_stock, undefined);
});
