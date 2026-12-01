"use strict";

function indexListings(items) {
  return new Map(items.map(item => [item.id, item]));
}
const registeredSnapshots = new WeakMap(), registeredForecasts = new WeakMap();
function registerListings(snapshot, engine = AuctionMath, forecast = false) {
  const registered = forecast ? registeredForecasts : registeredSnapshots;
  if (registered.get(engine) === snapshot) return;
  const items = snapshot.items.map(item => {
    const {id,checked_at,lots,listed_units,auctionable,vendor_buy,estimate} = item;
    const entry = {id,checked_at,lots,listed_units,auctionable,vendor_buy,estimate};
    if (forecast) {
      const {estimate_source,estimate_at,estimate_stale,listing_snapshot} = item;
      return {...entry,estimate_source,estimate_at,estimate_stale,listing_snapshot};
    }
    return {...entry,sale_average:item.sale_average,purchase_depth:item.purchase_depth};
  });
  engine.call("register",items,forecast);
  registered.set(engine,snapshot);
}
function itemForPricing(item) {
  return {id:item.id, max_stack:item.max_stack, vendor_sell:item.vendor_sell};
}
function routeForPricing(route) {
  const {kind, quantity, inputs, outputs, cost, proceeds, timing, purchaseBudget, percentileMode, shopping} = route;
  return {kind, quantity, inputs, outputs, cost, proceeds, timing, purchaseBudget, percentileMode,
    shopping: shopping && {cost:shopping.cost, out:shopping.out}};
}
