"use strict";

function indexListings(items) {
  return new Map(items.map(item => [item.id, item]));
}
const registeredSnapshots = new WeakMap();
function registerListings(snapshot, engine = AuctionMath) {
  if (registeredSnapshots.get(engine) === snapshot) return;
  const items = snapshot.items;
  engine.call("register", items.map(({id, checked_at, lots, listed_units, auctionable,
    vendor_buy, estimate, sale_average, purchase_depth}) =>
    ({id, checked_at, lots, listed_units, auctionable, vendor_buy, estimate, sale_average, purchase_depth})));
  registeredSnapshots.set(engine,snapshot);
}
function itemForPricing(item) {
  return {id:item.id, max_stack:item.max_stack, vendor_sell:item.vendor_sell};
}
function routeForPricing(route) {
  const {kind, quantity, inputs, outputs, cost, proceeds, timing, purchaseBudget, percentileMode, shopping} = route;
  return {kind, quantity, inputs, outputs, cost, proceeds, timing, purchaseBudget, percentileMode,
    shopping: shopping && {cost:shopping.cost, out:shopping.out}};
}
