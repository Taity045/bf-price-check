// Shared by the Worker and the pasted-link results page.
const LIVE_OFFER_TTL = 15 * 60e3;
const liveOfferFresh = (ts, at) => Number.isFinite(ts) && ts <= at && at - ts < LIVE_OFFER_TTL;

// Only single-item, currently available, verified offers compete. Return all ties in cents.
function rankLiveOffers(offers, currency, at) {
  const eligible = offers.filter(o => ["source", "barcode", "model"].includes(o.level)
    && o.in_stock === true && o.currency === currency && Number.isFinite(o.price) && o.price > 0
    && liveOfferFresh(o.checked_at, at));
  const cents = n => Math.round(n * 100);
  const byItem = o => cents(o.price);
  const byTotal = o => cents(o.price) + cents(o.delivery);
  const lowest = (list, value) => {
    const min = Math.min(...list.map(value));
    return list.filter(o => value(o) === min);
  };
  const quoted = eligible.filter(o => Number.isFinite(o.delivery) && o.delivery >= 0);
  return { eligible, item: lowest(eligible, byItem), delivered: lowest(quoted, byTotal), quoted: quoted.length };
}
