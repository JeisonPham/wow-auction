const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { timingProfile, bestHour, hourlyChart } = vm.runInNewContext(
  fs.readFileSync("web/shopping.js", "utf8") + fs.readFileSync("web/history.js", "utf8") +
    ';timingCache.set("fixture", {});({timingProfile,bestHour,hourlyChart})',
  {money: n => n + "c", esc: String, AuctionMath: require("./wasm.cjs").engine},
);
const day = 86400;
const rows = (morning, evening, n = 4) =>
  Array.from({ length: n }, (_, d) => [
    [d * day + 8 * 3600, morning, morning * 3],
    [d * day + 18 * 3600, evening, evening * 3],
  ]).flat();
const book = new Map([
  [1, { auctionable: true }],
  [3, { vendor_buy: 2 }],
]);
const inputs = [
  { id: 1, quantity: 3 },
  { id: 3, quantity: 2, source: "vendor", unit_cost: 2 },
];
const route = { kind: "craft_auction", quantity: 2, inputs };
const archived = { items: { 1: rows(2, 9), 2: rows(10, 30), 3: [] } };
const profile = (r = route, h = archived) =>
  timingProfile({ id: 2 }, r, 1, h, book);
const optimal = profile();
assert.equal(optimal.buy.winners[0].hour, 8);
assert.equal(optimal.buy.value, 10);
assert.equal(optimal.sell.winners[0].hour, 18);
assert.equal(optimal.sell.value, 48);
assert.equal(optimal.sell.winners[0].days, 4);
// The public item history keeps the market average for buying and a separate competitive sale quote.
const shardHours = [[0,6900,3,2,0,3800],[3600,6900,3,2,null,null],[7200,6900,1,1,null]];
const shardQuotes = require("./wasm.cjs").engine.call("archiveSeries",shardHours,[],1,null,[]);
const listingSeries = (samples, coverage, start, end, step) =>
  structuredClone(require("./wasm.cjs").engine.call("listingHistory", samples.map(([h,n]) => [h*3600,n]),
    coverage.map(h => h*3600), start, end, step));
// Full-scan omissions are zero. Explicit unit-only and price-only observations
// keep their unknown auction count even when another scan covered that hour.
assert.deepEqual(listingSeries([[2,99],[3,7],[4,null],[7,6],[8,2],[10,99]], [3,4,5], 3,9,6), [
  {start:3,hours:3,count:2,min:0,median:3.5,max:7},
  {start:6,hours:4,count:2,min:2,median:4,max:6}
]);
// Sunday to Monday crosses a weekly boundary, even in a two-hour custom window.
assert.deepEqual(listingSeries([], [96], 95,96,168), [
  {start:95,hours:1,count:0,min:null,median:null,max:null},
  {start:96,hours:1,count:1,min:0,median:0,max:0}
]);
const shardProfile = profile({kind:"disenchant",inputs:[{id:2,quantity:1}],outputs:[{id:2,quantity:1}]},
  {items:{2:shardQuotes}});
assert.deepEqual(Array.from(shardProfile.sell.sampled, bin => [bin.hour,bin.value]), [[0,3068],[2,5571]]);
assert.deepEqual(Array.from(shardProfile.buy.sampled, bin => bin.value), [6900,6900,6900]);
const de = profile({
  ...route,
  kind: "craft_disenchant",
  outputs: [
    { id: 2, quantity: 1.5 },
    { id: 1, quantity: 0.5 },
  ],
});
assert.equal(de.sell.value, 39);
assert.equal(
  profile({ ...route, kind: "craft", proceeds: 150 }).sell.value,
  150,
);
const sparse = profile(route, { items: { 1: rows(2, 9, 2), 2: [], 3: [] } });
assert.equal(sparse.buy.state, "collecting");
assert.equal(sparse.sell.state, "collecting");
const missing = profile(route, {
  items: { 1: [[8 * 3600, 4, null]], 2: rows(2, 8), 3: [] },
});
assert.equal(missing.buy.sampled.length, 0);
assert.equal(
  bestHour(
    rows(7, 7).map(([hour, v]) => [hour, v]),
    true,
  ).winners.length,
  2,
);
const chartFor = (...sides) => hourlyChart(sides.map((side, i) => [["Batch cost","Sale proceeds"][i], side]), "fixture", "recipe");
const chart = chartFor(optimal.buy, optimal.sell);
assert.equal((chart.match(/ data-best[ >]/g) || []).length, 2);
assert.match(chart, /highest sale proceeds/);
assert.doesNotMatch(chart, /class="vendor-rule/);
const early = chartFor(bestHour([[8 * 3600, 0]], false));
const swing = bestHour([[0, 5], [day, 200], [2*day, 3]], false);
assert.equal(swing.sampled[0].value, 5);
assert.match(chartFor(swing), /5c · 3 sampled days · observed range 3c – 200c/);
assert.match(early, /0c · 1 sampled day/);
assert.match(early, /style="height:0%"/);
assert.doesNotMatch(early, /data-best/);
assert.doesNotMatch(chartFor(bestHour([], false), {state:"fixed", value:null}), /hour-plot/);
assert.equal((chartFor({state:"fixed", value:0}, {state:"fixed", value:100}).match(/class="vendor-rule/g) || []).length, 2);
// Exercise the browser's local calendar together with the compiled aggregation model.
const engine = require("./wasm.cjs").engine;
const hourAt = iso => Date.parse(iso) / 3600000;
const report = {prepared_at:Date.parse("2026-11-01T18:00Z")/1000};
const local = vm.runInNewContext(fs.readFileSync("web/item.js", "utf8") +
  ";({listingDateBoundary, listingRangeStart, listingPeriodDate, listingOffsets, itemCalendarHistory})", {AuctionMath:engine, report});
const binsFor = (start, end, interval) => Array.from(engine.call("listingHistory", [], [], start, end-1, interval,
  local.listingOffsets(start,end)), bin => bin.hours);
const originalZone = process.env.TZ;
try {
  process.env.TZ = "America/Los_Angeles";
  for (const [date, length, firstGroup] of [["2026-03-08",23,5], ["2026-11-01",25,7]]) {
    const start = local.listingDateBoundary(date), end = local.listingDateBoundary(date,1);
    assert.equal(end-start,length);
    assert.equal(local.listingPeriodDate(start),date);
    assert.notEqual(local.listingPeriodDate(start-1),date);
    assert.deepEqual(binsFor(start,end,6),[firstGroup,6,6,6]);
    assert.deepEqual(binsFor(start,end,24),[length]);
    assert.deepEqual(binsFor(start,end,1),Array(length).fill(1));
    assert.equal(end - local.listingRangeStart(end, 1),24);
    assert.equal(end - local.listingRangeStart(end, 7),6*24+length);
  }
  const firstFold = hourAt("2026-11-01T08:00Z")*3600;
  report.covered_hours = [firstFold, firstFold+3600];
  const item = {hours:[[firstFold-7200,100,3,1],[firstFold+3600,200,6,3]], charts:{daily:{}}};
  const history = local.itemCalendarHistory(item,process.env.TZ);
  assert.deepEqual(Array.from(history.calendar[6*24+1]),[200,3,1.5,1,2,2]);
  assert.deepEqual(Array.from(history.daily.sampled,b => [b.hour,b.value]),[[26,100],[27,200]]);
  process.env.TZ = "Asia/Kathmandu";
  const monday = local.listingDateBoundary("2026-11-02");
  assert.equal(monday,hourAt("2026-11-01T19:00Z"));
  assert.equal(local.listingPeriodDate(monday-1),"2026-11-01");
  assert.deepEqual(binsFor(monday-1,monday+7,6),[1,6,1]);
  assert.deepEqual(binsFor(monday-1,monday+7,168),[1,7]);
} finally {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
}
console.log(
  "Hourly route costs, auction and disenchant proceeds, vendor prices, ties and sparse history passed.",
);
