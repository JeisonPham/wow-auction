const assert = require("node:assert/strict");
const {engine} = require("./wasm.cjs");
const indexListings = items => engine.call("register", items);
const quoteShoppingBatch = (i,r,c,p,book,cutoff) => engine.call("shopping",i,r,c,p,cutoff);
const quoteStacks = (...a) => engine.call("quoteStacks", ...a);
const percentilePurchase = (...a) => engine.call("percentile", ...a);
const percentileInput = (...a) => engine.call("input", ...a);
const ore = {
  id: 1,
  name: "Ore",
  checked_at: 100,
  lots: [
    [1, 3, 1],
    [1, 8, 5],
  ],
  listed_units: 6,
};
const dust = {
  id: 2,
  name: "Dust",
  sale_average: {unit:2.5,hours:10},
  checked_at: 100,
  lots: [[4, 15, 2]],
  listed_units: 8,
};
const vendor = { id: 3, name: "Thread", vendor_buy: 3 };
const item = {
  id: 4,
  name: "Buckle",
  sale_average: {unit:50,hours:7},
  vendor_sell: 90,
  checked_at: 100,
  lots: [
    [1, 100, 1],
    [1, 500, 1],
  ],
  listed_units: 2,
};
const book = indexListings([ore, dust, vendor, item]);
const route = {
  kind: "craft",
  quantity: 1,
  inputs: [ore, dust, vendor].map((item) => ({
    id: item.id,
    name: item.name,
    quantity: 2,
    source: "estimate",
  })),
};
const quote = (r = route, target = 10, cutoff = 10) =>
  quoteShoppingBatch(item, r, { batch: 1, minProfit: target }, 4, book, cutoff);
const q = quote();
assert.equal(q.profit, 54); // sale 90 less ore 11, whole stack 15, vendor 6 and mail 4.
assert.equal(q.orders[0].units, 2);
assert.equal(q.orders[1].units, 4);
assert.equal(q.inputs[1].auction_units, 4);
assert.equal(q.orders[0].cap, 14);
assert.equal(q.orders[1].cap, 10);
assert.ok(
  q.orders.reduce((sum, o) => sum + o.units * o.cap, 0) + 6 + 4 + 10 <= q.out,
);
assert.equal(quote(route, 89).capsReady, false);
assert.equal(quote({ ...route, kind: "craft_auction" }).out, 40);
const de = {
  ...route,
  kind: "craft_disenchant",
  quantity: 2,
  outputs: [{ id: 2, quantity: 2.5 }],
};
assert.equal(quote(de).out, 5);
assert.equal(
  quote({ ...de, outputs: [{ id: 1, quantity: 1 }] }).capsReady,
  false,
);
assert.equal(quote(route, 10, 101).profit, null);
assert.equal(
  quote({ ...route, inputs: [{ ...route.inputs[0], quantity: 7 }] }).profit,
  null,
);
assert.equal(
  quoteStacks(
    [
      [8, 8, 1],
      [5, 6, 2],
    ],
    10,
  ).cost,
  12,
);
assert.equal(
  quoteStacks(
    [
      [20, 20, 1],
      [1, 2, 1],
    ],
    1,
  ).cost,
  2,
);
assert.equal(
  quoteStacks(
    [
      [1, 3, 1],
      [1, 8, 5],
    ],
    2,
  ).cost,
  11,
);
// The one-craft forecast and custom batches price the actual order. A fresh Blizzard
// book can price a forecast while the in-game shopping list retains its own scan.
const forecastOre = {id:1,name:"Ore",estimate:9300,estimate_source:"Public DBRecent",estimate_at:205,
  checked_at:100,lots:[[1,9900,2]],listed_units:2,
  listing_snapshot:{source:"Blizzard Auction House",observed_at:200,available:12,lots:[[4,12000,2],[1,6000,4]]}};
const line = {id:1,quantity:2,name:"Ore",source:"checked",unit_cost:9300,cost:18600};
const forBatch = (batch,entry = forecastOre,cutoff = 150,craft = true) => {
  engine.call("register",[entry],true);
  return engine.call("forecastInputs",[line],batch,cutoff,craft)[0];
};
let pricedOre = forBatch(1);
assert.equal(pricedOre.purchase_budget,12000); // Two singles tie the buyout of a four-stack.
assert.equal(pricedOre.quote_source,"Blizzard Auction House");
assert.equal(forBatch(5).purchase_budget,36000); // Eight at 30s and two at 60s.
assert.equal(forBatch(5).unit_cost,3600);
assert.equal(forBatch(7).cost,null);
assert.equal(forBatch(7).quote_status,"insufficient");
pricedOre = forBatch(7,{...forecastOre,vendor_buy:4000});
assert.deepEqual([pricedOre.source,pricedOre.purchase_budget,pricedOre.auction_units,pricedOre.vendor_units],
  ["mixed",48000,8,6]);
assert.equal(forBatch(7,{...forecastOre,vendor_buy:4000},150,false).cost,null);
assert.equal(forBatch(1,{...forecastOre,listing_snapshot:{...forecastOre.listing_snapshot,available:0,lots:[]}}).cost,null);
assert.equal(forBatch(1,{...forecastOre,listing_snapshot:{...forecastOre.listing_snapshot,lots:[]}}).source,"estimate");
assert.equal(forBatch(1,forecastOre,201).cost,18600);
assert.equal(forBatch(1,forecastOre,206).cost,null);
assert.equal(forBatch(1,{...forecastOre,estimate_stale:true},201).cost,null);
assert.equal(forBatch(1,{...forecastOre,estimate_stale:true,vendor_buy:9000},201).source,"vendor");
assert.equal(forBatch(1,{...forecastOre,auctionable:false}).cost,null);
const depth = {source: "In-game item check", observed_at: 100, available: 10, levels: [[8, 3, 2], [10, 11, 1]]};
assert.equal(percentilePurchase(depth, 8, 0).budget, 12);
assert.equal(percentilePurchase(depth, 1, 90).budget, 11);
assert.equal(percentilePurchase(depth, 9, 0).budget, 99);
assert.equal(percentilePurchase(depth, 11, 0).status, "insufficient");
const material = {quantity: 1, source: "estimate"};
const entry = {purchase_depth: depth, estimate: 4, vendor_buy: 5};
const input = (n, cutoff = 90, data = entry) => percentileInput(material, data, n, 0, cutoff, true);
assert.equal(input(3).purchase_budget, 5); // Round once across the batch.
assert.equal(input(9).source, "vendor");
assert.equal(input(11).purchase_budget, 55);
assert.equal(input(11, 90, {...entry, vendor_buy: null}).purchase_budget, null);
assert.equal(input(6, 101).source, "estimate");
assert.equal(input(2, 90, {...entry, auctionable: false}).source, "vendor");
assert.equal(input(2, 90, {...entry, auctionable: false, vendor_buy: null}).source, "bound");
const mixedOre = {...ore, vendor_buy:10, lots:[[1,1,9]], listed_units:9};
const piece = {...item, vendor_sell:50};
indexListings([mixedOre, piece]);
const recipe = {kind:"craft", quantity:1, inputs:[{id:1,name:"Ore",quantity:10,source:"estimate"}]};
const settings = {batch:1, minProfit:4};
const shop = (r, cutoff = 10) => engine.call("shopping",piece,r,settings,0,cutoff);
const split = shop(recipe);
assert.deepEqual([split.cost,split.profit,split.capsReady,split.short],[19,31,true,false]);
const [reagent] = split.inputs;
assert.deepEqual([reagent.source,reagent.auction_units,reagent.vendor_units,reagent.vendor_batch_cost],["mixed",9,1,10]);
assert.deepEqual([split.orders[0].units,split.orders[0].cap],[9,4]);
assert.equal(shop(recipe,101).cost,100);
assert.equal(shop({...recipe,kind:"vendor"}).cost,null);
const preview = (r,c=settings) => engine.call("summary",piece,r,c);
assert.equal(preview({...recipe,inputs:split.inputs,shopping:split}).shortages.length,0);
const sale = {...recipe,kind:"craft_auction",quantity:2,cost:19};
assert.equal(preview(sale).breakEvenAsk,12);
assert.equal(preview(sale,{...settings,mail:true,stack:20,post:4}).breakEvenAsk,15);
assert.equal(preview({...sale,cost:null}).breakEvenAsk,null);
assert.equal(preview({...sale,kind:"craft"}).breakEvenAsk,null);
const model = {batch:1,lines:split.inputs,proceeds:50,bankroll:100};
assert.equal(engine.call("simulate",model,100,0,42).average,19);
assert.ok(engine.call("simulate",model,500,100,42).low >= 10);
assert.equal(engine.call("size",model,[1]).batches,1);
console.log(
  "Whole-stack and commodity pricing, shared TSM budget, auction and disenchant exits, expiry and stock checks passed.",
);
