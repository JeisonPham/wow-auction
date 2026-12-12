const fs = require("fs"),
  assert = require("assert/strict"),
  { JSDOM } = require("jsdom");
const dom = new JSDOM(fs.readFileSync("web/index.html", "utf8"), {
  url: "http://localhost/",
  runScripts: "outside-only",
});
const w = dom.window,
  d = w.document,
  at = Math.floor(Date.now() / 1000);
let resizeFeeds;
w.matchMedia = query => {
  assert.equal(query,"(min-width: 1000px)");
  return {matches:true, addEventListener: (_, listener) => { resizeFeeds = listener; }};
};
const route = {
  kind: "craft",
  name: "Buckle",
  ready: true,
  quantity: 1,
  quantity_min: 1,
  quantity_max: 1,
  profit: 83,
  timing: {
    active_seconds: 5,
    elapsed_seconds: 5,
    repeat_seconds: 60,
    gold_per_hour: 0.498,
  },
  cost: 17,
  proceeds: 100,
  stock: "verified",
  recipe_id: "b",
  profession: "Blacksmithing",
  requirements: { profession: "Blacksmithing", skill: 75, character_level: 20 },
  required_character_level: 20,
  characters: ["Ada"],
  inputs: [
    {
      id: 1001,
      name: "Ore",
      quantity: 3,
      cost: 17,
      unit_cost: 5.5,
      listed_units: 4,
      max_stack: 20,
      source: "checked",
    },
  ],
};
const items = Array.from({ length: 43 }, (_, n) => ({
  id: 2000 + n,
  name: n ? "Ore " + n : "Buckle",
  estimate: 7,
  checked_price: n ? null : 5.5,
  checked_at: n ? null : at,
  listed_units: n ? null : 4,
  routes: n ? [] : [route],
}));
Object.assign(items[0], {
  estimate_source: "Booty Bay Broker",
  estimate_at: at + 1,
  broker_price: { price: 7, observed_at: at + 1 },
});
items[5].routes = [
  {
    ...route,
    name: "Green Lens",
    outputs:[{id:9002,name:"Dust",quantity:1,unit_cost:100}],
    kind: "craft_disenchant",
    profession: "Engineering",
    requirements: { profession:"Engineering" },
    enchanting_rank: 25,
    required_character_level: null,
    ready: false,
    advice: "Level an alt with Engineering.",
    profit: 500,
    timing: {
      active_seconds: 8,
      elapsed_seconds: 8,
      repeat_seconds: 1000,
      gold_per_hour: 0.18,
    },
    characters: [],
  },
];
items[6].routes = [
  {
    ...route,
    name: "Charm",
    required_character_level: 35,
    timing: {
      active_seconds: 24,
      elapsed_seconds: 24,
      repeat_seconds: 24,
      gold_per_hour: 1.245,
    },
    stages: [
      {
        action: "craft",
        name: "Ring",
        item: 9001,
        quantity: 2,
        runs: 2,
        inputs: [{ id:1001, name: "Ore", quantity: 6 }],
        requirements: {
          profession: "Blacksmithing",
          skill: "125",
          pattern: "Plans: Ring",
          pattern_character_level: 30,
          pattern_quest_level: 35,
        },
        advice: "Ada is ready.",
      },
      {
        action: "disenchant",
        skill: 150,
        name: "Ring",
        item: 9001,
        quantity: 2,
        outputs: [{ id:9002, name: "Dust", quantity: 1 }],
      },
    ],
    final_inputs: [{ id:9002, name: "Dust", quantity: 1 }],
    expected_inputs: true,
  },
];
items[40].id = 1001;
items[41].id = 9001;
items[42].id = 9002;
items[42].sale_average = {unit:100,hours:6};
let fail = false,
  copied;
const historicDay = (Math.floor(at / 86400) - 4) * 86400;
let historyHits = 0, reportHits = 0;
let orderBook = {1001: {source: "Blizzard Auction House", observed_at: at, available: 7, lots: [[1, 2, 4], [3, 15, 1]]}};
// The HTTP integration test validates actual server snapshots. This fixture verifies their
// first render and navigation independently of worker timing, including slot zero.
const engine = require("./wasm.cjs").engine;
const simDefaults = {trials:5000,volatility:10,stockSpread:10,limit:100};
const trial = (op,model) => engine.call(op,model,5000,10,2000);
const output = {base:1,min:1,max:1,netPerUnit:100,timing:route.timing};
const bookLines = [{id:1001,quantity:3,lots:orderBook[1001].lots}];
const trialResults = [
  trial("simulate",{unitOnly:true,batch:1,lines:[{id:2000,quantity:1,source:"estimate",unit_cost:7}]}),
  trial("simulate",{batch:1,lines:route.inputs,proceeds:100,yield:output}),
  trial("simulate",{order:true,target:1,stockSpread:10,lines:bookLines,yield:output}),
  trial("optimize",{limit:100,stockSpread:10,lines:bookLines,yield:output}),
];
items[0].unit_trial = 0;
route.trials = {batch:1,order:2,optimal:3};
let preparedAt, publishTrials = true, cloneSnapshot = false, workerJobs = 0, holdNextJob, releaseJob;
w.TextEncoder = TextEncoder;
w.TextDecoder = TextDecoder;
w.WebAssembly = WebAssembly;
w.fetch = async (url) => {
  if (url === "/auction.wasm") return new Response(require("./wasm.cjs").bytes, {headers:{"Content-Type":"application/wasm"}});
  if (url === "/api/characters") return {ok:true,json:async () => ({enabled:false,signed_in:false,characters:[]})};
  if (url !== "/api/dashboard") { historyHits++; throw Error("Unexpected page request " + url); }
  // The native endpoint supplies all item books and hourly observations together.
  for (const item of items) {
    item.hours = [];
    item.listing_snapshot = orderBook[item.id];
    for (let day=0;day<3;day++) for (const [h,unit] of [[8,3],[18,8]]) {
      const price = item.id===1001 ? unit : 10*unit;
      item.hours.push([historicDay+day*86400+h*3600, price, 100, 50, [[100,price,1]]]);
    }
  }
  reportHits++;
  if (fail) throw Error("Offline");
  return {
    ok: true,
    headers: { get: () => null },
    json: async () => ({
      ...(publishTrials ? {simulation_defaults:simDefaults,trial_results:trialResults} : {}),
      generated_at: at,
      prepared_at: preparedAt,
      daily_market: [{date:historicDay+8*3600,hours:8,items:12,routes:4,profitable:3,comparisons:{
        21:{items:10,price_pct:-8,rising:1,falling:8,stock_items:4,stock_pct:25,routes:3,profitable:1,
          prior_hours:3,prior_profitable:2,proceeds_change:-23,cost_change:7,largest_decline:{name:"Wand <Rare>",item:2000,recipe:"b",exit:"craft_auction",before:50,after:20}}}},
        {date:historicDay+8*3600-86400,hours:0,items:0,routes:0,profitable:0,comparisons:{}}],
      uploaded_at: Date.parse("2026-07-15T07:45:00Z") / 1000,
      desktop_port: 5800,
      catalog: { recipes: 2051, characters: 1, build: "fixture" },
      region: "Forever-US",
      market: "Normal-Alliance",
      tsm: { count: 43, source: "Desktop AppHelper", observed_at: at },
      blizzard: {enabled: true, total: 19, latest_at: at - 60, last_pull_at: at},
      booty_bay_broker: {total: 2, fresh: 1, latest_at: at - 60},
      items: cloneSnapshot ? structuredClone(items) : items,
    }),
  };
};
w.navigator.clipboard = {
  writeText: async (s) => {
    copied = s;
  },
};
// Supply the dialog and worker APIs missing in jsdom, running the real worker code.
const dialog = d.querySelector("#simulation");
dialog.showModal = () => dialog.setAttribute("open", "");
dialog.close = () => {
  dialog.removeAttribute("open");
  dialog.dispatchEvent(new w.Event("close"));
};
w.Worker = class {
  constructor(url) {
    const { Worker } = require("node:worker_threads");
    assert.equal(url, "/price-simulation.js");
    this.thread = new Worker(
      'const {parentPort} = require("node:worker_threads");' +
        "const self = {postMessage: value => parentPort.postMessage(value)};\n" +
        "const importScripts = path => require('node:vm').runInThisContext(require('node:fs').readFileSync('web' + path, 'utf8'));\n" +
        fs.readFileSync("web" + url, "utf8") +
        '\nparentPort.on("message", data => self.onmessage({data}));',
      { eval: true },
    );
    this.thread.on("message", (data) => {
      this.onmessage({ data });
    });
    this.thread.on("error", (error) => this.onerror(error));
    this.thread.unref();
  }
  postMessage(data) {
    workerJobs++;
    if (holdNextJob) {
      holdNextJob = false;
      releaseJob = () => this.thread.postMessage(data);
      return;
    }
    this.thread.postMessage(data);
  }
  terminate() {
    this.thread.terminate();
  }
};
const dashboardScripts = ["web/calculations.js", "web/shopping.js", "web/history.js", "web/daily.js", "web/supply-demand.js", "web/price-depth.js", "web/item.js", "web/route.js", "web/craft-order.js", "web/warm.js", "web/characters.js", "web/app.js"]
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
w.sessionStorage.wam = JSON.stringify({optimizer:{budget:"0"}}); // Older versions used a market-wide cap.
w.eval(dashboardScripts);
// jsdom does not load a second document when following a link.
function visit(href) {
  w.history.pushState(null,"",new URL(href,w.location.href).href);
  d.querySelector("#body").replaceChildren();
  d.querySelector("#routePage").replaceChildren();
  w.onhashchange();
}
function visitRoute() {
  const a = d.querySelector("a.rowname");
  assert.equal(new URL(a.href).pathname, "/route");
  visit(a.href);
}
const wait = () => new Promise((r) => setTimeout(r, 5));
async function checkOverviewFilters() {
  const {window} = new JSDOM(fs.readFileSync("web/index.html", "utf8"), {
    url:"http://localhost/#opportunities", runScripts:"outside-only",
  });
  const doc = window.document;
  const snapshot = {
    delivery:"overview", generated_at:at, region:"Forever-US", market:"Normal-Alliance", tsm:{count:2},
    material_names:{1001:"Ore",1002:"Dark Ore",1003:"Leather"},
    items:[{id:2000,name:"Buckle",routes:[
      {kind:"craft",name:"Buckle",profession:"Blacksmithing",required_character_level:10,required_skills:{Blacksmithing:75},
        material_ids:[1001],screening:{cost:17,profit:83}},
      {kind:"craft",name:"Buckle",profession:"Blacksmithing",required_character_level:20,required_skills:{Blacksmithing:125},
        stages:[true],material_ids:[1002],screening:{cost:10,profit:90}},
      {kind:"craft_auction",name:"Buckle",profession:"Blacksmithing",required_character_level:20,
        required_skills:{Blacksmithing:null},material_ids:[1003],screening:{cost:25,profit:70}},
    ]}],
  };
  const requests = [];
  Object.assign(window,{TextEncoder,TextDecoder,WebAssembly});
  window.fetch = async (url,options) => {
    if (url === "/auction.wasm") return w.fetch(url);
    if (url === "/api/characters") return {ok:true,json:async () => ({
      enabled:true,signed_in:true,session_region:"US",region:"US",expires_in:600,
      characters:[
        {id:123,name:"Ada",level:20,ruleset:"Normal",faction:"Alliance",professions:{Blacksmithing:75}},
        {id:124,name:"Artisan",level:20,ruleset:"Normal",faction:"Alliance",professions:{Blacksmithing:125}},
        {id:125,name:"Alt",level:10,ruleset:"Normal",faction:"Alliance",professions:null},
        {id:126,name:"Rival",level:20,ruleset:"Normal",faction:"Horde",professions:{}},
      ],
    })};
    requests.push(options.headers["X-WoW-Dashboard"]);
    return {ok:true,headers:{get:() => null},json:async () => snapshot};
  };
  try {
    window.eval(dashboardScripts);
    const count = () => doc.querySelectorAll("#body > tr").length;
    for (let n=0; n<200 && !doc.getElementById("character"); n++) await wait();
    assert.equal(count(),3);
    const character = doc.getElementById("character");
    const selectCharacter = id => {
      character.value = id;
      character.dispatchEvent(new window.Event("change"));
    };
    assert.equal(character.querySelector("optgroup[disabled] option").value,"126");
    selectCharacter("123");
    assert.equal(count(),1);
    assert.match(doc.getElementById("body").textContent,/Blacksmithing 75/);
    assert.ok(!window.sessionStorage.wam.includes("Ada"));
    selectCharacter("125");
    assert.equal(count(),1,"unavailable professions still permit filtering by character level");
    selectCharacter("124");
    assert.equal(count(),2,"a known profession excludes an unknown skill requirement");
    doc.getElementById("clearFilters").click();
    assert.equal(doc.getElementById("character").value,"");
    assert.equal(count(),3);
    const input = doc.getElementById("material");
    input.value = "ore";
    input.dispatchEvent(new window.Event("input"));
    assert.equal(count(),2);
    assert.deepEqual([...doc.querySelectorAll(".matched-material")].map(el => el.textContent).sort(),["Uses Dark Ore","Uses Ore"]);
    input.value = "Dark Ore (#1002)";
    input.dispatchEvent(new window.Event("input"));
    assert.equal(count(),1);
    assert.match(doc.getElementById("body").textContent,/Chained.*Blacksmithing 125/);
    doc.getElementById("skill").value = "124";
    doc.getElementById("skill").dispatchEvent(new window.Event("input"));
    assert.equal(count(),0);
    assert.deepEqual(requests,["overview"],"filtering the overview must not request the full dashboard");
  } finally { window.close(); }
}
async function runSimulation() {
  d.querySelector("#sim-form button").click();
  for (let n = 0; n < 300 && !d.querySelector("#sim-result dl"); n++)
    await wait();
  assert.match(
    d.querySelector("#sim-status").textContent,
    /5,000 trials completed/,
  );
  return d.querySelector("#sim-result").textContent;
}
(async () => {
  for(let i=0;i<200 && !d.querySelector("#body>tr");i++) await wait();
  assert.ok(d.body.classList.contains("market-view"));
  assert.equal(d.querySelector("h1").textContent,"The Auction House");
  const daily = d.getElementById("daily-market");
  daily.querySelector("summary").click();
  const gap = d.getElementById("daily-gap");
  gap.value = "21";
  gap.dispatchEvent(new w.Event("change"));
  assert.match(daily.textContent,/average profit per craft narrowed by 30c/);
  assert.match(daily.textContent,/Net output value fell by 23c and reagent cost rose by 7c/);
  assert.match(daily.textContent,/Wand <Rare>/);
  assert.equal(daily.querySelector("rare"),null);
  assert.equal(new URL(daily.querySelector(".daily-analysis a").href).searchParams.get("item"),"2000");
  const edition = d.getElementById("daily-date");
  assert.match(edition.selectedOptions[0].textContent, / PST$/);
  assert.ok(d.getElementById("daily-teaser").textContent.startsWith(edition.selectedOptions[0].textContent));
  edition.selectedIndex = 1;
  edition.dispatchEvent(new w.Event("change"));
  assert.match(daily.textContent,/no archived observations/i);
  daily.querySelector("summary").click();

  assert.equal(d.querySelector("#catalog-size").textContent,"43");
  await checkOverviewFilters();
  assert.equal(d.querySelector("#recipe-count").textContent,"2,051");
  assert.equal(d.querySelector("#coverage").textContent,"1");
  assert.equal(d.querySelector("#market-feeds").open,true);
  resizeFeeds({matches:false});
  assert.equal(d.querySelector("#market-feeds").open,false);
  const workspace = d.querySelector("#workspace");
  let scrolled = false;
  workspace.scrollIntoView = () => { scrolled = true; };
  d.querySelector("#browse-prices").click();
  assert.ok(scrolled);
  assert.equal(d.activeElement.id,"search");
  assert.equal(w.location.hash,"");
  assert.equal(d.querySelector("#batchSizeLabel").hidden, true);
  assert.equal(d.querySelector("#skillLabel").hidden, true);
  assert.equal(d.querySelector("#materialLabel").hidden, true);
  assert.equal(d.querySelector("#profitabilityLabel").hidden, true);
  assert.equal(d.querySelectorAll("#body>tr").length, 40);
  assert.equal(d.querySelector("#blizzard-stats").hidden, false);
  assert.equal(d.querySelector("#blizzard-count").textContent, "19 items");
  assert.match(d.querySelector("#blizzard-observed").textContent, /Latest snapshot.*Last check/);
  assert.equal(d.querySelector("#broker-stats").hidden, false);
  assert.equal(d.querySelector("#broker-count").textContent, "1 of 2 fresh");
  d.querySelector(".rowname").click();
  assert.match(d.querySelector("#body").textContent, /Booty Bay Broker lowest buyout 7c/);
  assert.equal(workerJobs,0);
  d.querySelector("[data-sim-item]").click();
  assert.match(d.querySelector("#sim-context").textContent, /latest unit quote/);
  assert.match(d.querySelector("#sim-result").textContent, /Mean unit price/);
  assert.equal(d.querySelector("#sim-gold").disabled, true);
  assert.equal(d.querySelector("#sim-yield-min").disabled, true);
  assert.match(d.querySelector("#sim-inputs").textContent, /7cBooty Bay Broker/);
  const baseline = d.querySelector("#sim-result").innerHTML;
  assert.equal(d.querySelector("#sim-run").textContent, "Draw fresh trials");
  // All three route dialogs and the optimal row are available on the first visit.
  dialog.close();
  visit("/route?item=2000&exit=craft&path=direct&recipe=b");
  assert.match(d.querySelector(".route-metrics").textContent,/Optimal order2 crafts/);
  assert.match(d.querySelector(".route-metrics").textContent,/Gold to set aside at recorded prices21c/);
  assert.match(d.querySelector(".route-metrics").textContent,/5th-percentile order profit1s 77c/);
  assert.match(d.querySelector(".route-metrics").textContent,/Profitable trials99.96%/);
  for (const [button, label] of [["data-sim-craft",/Mean batch cost/],["data-sim-order",/Finished pieces wanted/],["data-optimize",/Expected net profit/]]) {
    d.querySelector("["+button+"]").click();
    assert.match(d.querySelector("#sim-result").textContent,label);
    dialog.close();
  }
  visit("/#market");
  d.querySelector("[data-sim-item]").click();
  assert.equal(workerJobs,0,"opening published results never starts a simulation");
  await runSimulation();
  dialog.close();
  d.querySelector("[data-sim-item]").click();
  assert.equal(d.querySelector("#sim-result").innerHTML, baseline, "a manual draw preserves the automatic estimate");
  d.querySelector("#refresh").click();
  await wait();
  assert.match(d.querySelector("#sim-status").textContent, /5,000 trials completed/);
  assert.equal(d.querySelector("#sim-result").innerHTML, baseline, "an identical new snapshot reproduces the estimate");
  dialog.close();
  d.querySelector(".gold-action").click();
  assert.equal(w.location.hash,"#opportunities");
  assert.ok(!d.body.classList.contains("market-view"));
  function overviewRows() {
    return [...d.querySelectorAll("#body > tr")].map(row => row.textContent);
  }
  const uncappedRows = overviewRows();
  assert.match(uncappedRows.find(row => row.includes("Buckle")), /2 crafts/);
  const filter = (id, value) => {
    const el = d.querySelector("#" + id);
    el.value = value;
    el.oninput({ target: el });
  };
  assert.equal(d.querySelector("#skillLabel").hidden,false);
  assert.equal(d.querySelector("#materialLabel").hidden,false);
  assert.match(overviewRows().find(row => row.includes("Chained")),/Blacksmithing 125.*Enchanting 150/);
  filter("skill","74");
  assert.equal(overviewRows().length,0);
  filter("skill","75");
  assert.equal(overviewRows().length,1);
  assert.match(overviewRows()[0],/Buckle.*Blacksmithing 75/);
  filter("skill","125");
  assert.equal(overviewRows().length,1,"all professions includes the disenchant rank");
  filter("profession","Blacksmithing");
  assert.equal(overviewRows().length,2,"a profession-specific limit applies to all its steps");
  const reagentFilter = d.getElementById("material");
  reagentFilter.focus();
  assert.deepEqual([...reagentFilter.list.options].map(option => option.value),["Dust (#9002)","Ore (#1001)"]);
  filter("material","dUS");
  assert.equal(overviewRows().length,1);
  assert.match(overviewRows()[0],/Chained/);
  filter("skill","124");
  assert.equal(overviewRows().length,0,"the intermediate craft needs skill 125");
  filter("skill","");
  filter("profession","");
  filter("material","9002");
  assert.equal(overviewRows().length,1,"disenchant outputs alone are not consumed materials");
  filter("material","Ore (#1001)");
  assert.equal(overviewRows().length,3);
  filter("skill","150");
  assert.equal(overviewRows().length,2,"unknown recipe skills cannot pass the limit");
  visit("/#market");
  assert.equal(d.getElementById("clearFilters").hidden,true);
  visit("/#opportunities");
  assert.equal(reagentFilter.value,"Ore (#1001)");
  assert.equal(d.getElementById("skill").value,"150");
  assert.equal(overviewRows().length,2);
  d.getElementById("clearFilters").click();
  assert.deepEqual(overviewRows(),uncappedRows);
  assert.equal(d.getElementById("clearFilters").disabled,true);
  for (const risk of ["wins90","positive_p5"]) {
    filter("orderRisk",risk);
    assert.equal(overviewRows().length,1);
    assert.match(overviewRows()[0],/Buckle/);
  }
  filter("orderRisk","");
  filter("sort","p5");
  assert.match(overviewRows()[0],/Buckle/);
  filter("sort","expected_profit");
  const jobsBeforeBudget = workerJobs;
  visit("/item?item=2000&from=opportunities");
  const budget = () => d.querySelector("#item-budget");
  const applyBudget = value => {
    budget().value = value;
    budget().form.querySelector("button").click();
  };
  async function expectCrafts(count) {
    const expected = count + (count === 1 ? " craft" : " crafts");
    for (let i=0;i<600 && d.querySelector(".item-routes tbody tr")?.cells[1]?.textContent !== expected;i++) await wait();
    assert.equal(d.querySelector(".item-routes tbody tr").cells[1].textContent,expected);
  }
  assert.equal(budget().value,"");
  applyBudget("0");
  await expectCrafts(0);
  assert.equal(workerJobs,jobsBeforeBudget+1,"a personal budget only warms that item's optimizer");
  d.querySelector(".item-report .route-panel a").click();
  assert.equal(budget().value,"0");
  assert.match(d.querySelector(".route-metrics").textContent,/Optimal order0 craftsExpected order profit0c/);
  d.querySelector("[data-optimize]").click();
  assert.equal(d.querySelector("#sim-budget").value,"0");
  assert.match(d.querySelector("#sim-result").textContent,/Crafts0Expected net profit0c/);
  dialog.close();
  visit("/#opportunities");
  assert.deepEqual(overviewRows(),uncappedRows,"personal budgets leave overview quantities, returns and ranking intact");
  visit("/item?item=2006");
  assert.equal(budget().value,"","another item starts unlimited");
  visit("/item?item=2000");
  applyBudget("0.0006"); // Three ore at two copper each buys one craft.
  await expectCrafts(1);
  await refreshAndWait();
  await expectCrafts(1);
  applyBudget("");
  await expectCrafts(2);
  assert.equal(workerJobs,jobsBeforeBudget+2,"clearing a budget reuses the published unlimited result");
  visit("/#market");
  d.querySelector("[data-sim-item]").click();
  d.querySelector("#sim-volatility").value = 0;
  assert.match(await runSimulation(), /Median unit price7c/);
  d.querySelector("#sim-close").click();
  publishTrials = false; // Exercise compatibility with older dashboards in the following cases.
  // A checked-empty reagent keeps its older price for planning and simulation.
  const reagent = items[1];
  reagent.listed_units = 0;
  reagent.checked_at = at;
  reagent.estimate_at = at - 86400;
  reagent.estimate_source = "Desktop AppHelper";
  reagent.estimate_stale = true;
  d.querySelector('[data-row="1"]').click();
  assert.match(d.querySelector("#body").textContent, /Desktop AppHelper · 1d · Stale/);
  d.querySelector("#refresh").click();
  await wait();
  d.querySelector('[data-sim-item="1"]').click();
  assert.match(
    d.querySelector("#sim-inputs").textContent,
    /7cDesktop AppHelper/,
  );
  d.querySelector("#sim-close").click();
  d.querySelector("#next").click();
  assert.equal(d.querySelectorAll("#body>tr").length, 3);
  w.location.hash = "#professions";
  await wait();
  assert.equal(d.querySelector("#pricing").value, "forecast");
  assert.match(d.querySelector("#body").textContent, /profitable trials/);
  const planning = d.querySelector("#pricing");
  planning.value = "estimates";
  planning.dispatchEvent(new w.Event("input"));
  const panel = d.querySelector("#training");
  assert.match(panel.textContent, /2,051 recipes checked/);
  assert.match(panel.textContent, /Level an alt with Engineering/);
  assert.equal(new URL(d.querySelector("#tsm-desktop").href).port, "5800");
  const lateEvening = new Intl.DateTimeFormat(undefined, {
    timeZone:"UTC", dateStyle:"short", timeStyle:"medium",
  }).format(Date.parse("2026-07-14T23:45:00Z"));
  assert.equal(d.querySelector("#client-upload").textContent, "Last upload " + lateEvening + " PST");
  filter("level", "19");
  assert.equal(d.querySelectorAll(".rowname").length, 0);
  filter("level", "20");
  assert.equal(d.querySelectorAll(".rowname").length, 1);
  assert.match(
    d.querySelector("#body").textContent,
    /Buckle.*Character level 20/,
  );
  assert.doesNotMatch(panel.textContent, /Level an alt with Engineering/);
  filter("level", "35");
  assert.equal(d.querySelectorAll(".rowname").length, 2);
  assert.match(
    d.querySelector("#body").textContent,
    /Chained.*Character level 35/,
  );
  filter("level", "");
  filter("sort", "level");
  const sorted = [...d.querySelectorAll("#body tr")];
  assert.equal(sorted.length, 3);
  assert.match(sorted[0].textContent, /Character level 20/);
  assert.match(sorted[1].textContent, /Character level 35/);
  assert.match(sorted[2].textContent, /Character level unknown/);
  filter("sort", "gold_per_hour");
  for (let i=0; i<600 && d.querySelector("#body").textContent.includes("Simulating…"); i++) await wait();
  const column = title => [...d.querySelectorAll("#head th")].find(th => th.textContent === title).cellIndex;
  const rates = [...d.querySelectorAll("#body tr")].map(tr => parseFloat(tr.cells[column("Mean gold/hour")].textContent));
  assert.ok(rates.every(Number.isFinite));
  assert.deepEqual(rates,[...rates].sort((a,b)=>b-a));
  assert.match(panel.textContent, /Highest projected mean gold\/hour for the optimal order/);
  filter("route", "chain");
  assert.equal(d.querySelectorAll("#body>tr").length, 1);
  visitRoute();
  assert.match(d.querySelector(".route").textContent, /Disenchant 2 × Ring/);
  assert.match(
    d.querySelector(".route").textContent,
    /Plans: Ring · Level 30 to learn · Level 35 to accept the pattern quest/,
  );
  assert.match(
    d.querySelector(".route").textContent,
    /Craft 1 × Charm from 1 × Dust/,
  );
  await wait();
  assert.equal(d.querySelectorAll(".material-card .hourly-chart").length, 4);
  assert.match(d.querySelector(".material-grid").textContent, /Intermediate craft · Disenchanted/);
  const historyBeforeMode = historyHits;
  d.querySelector('[data-period="daily"]').click();
  assert.equal(d.querySelectorAll(".material-card .hour-slider[max='27']").length, 4);
  assert.match(d.querySelector(".material-card").textContent, /2 sampled hours/);
  assert.equal(historyHits, historyBeforeMode);
  d.querySelector('[data-period="hourly"]').click();
  d.querySelector("[data-copy]").click();
  await wait();
  assert.match(copied, /Sell the finished items to a vendor/);
  assert.equal(d.querySelector("#batchSizeLabel").hidden, false);
  assert.equal(d.querySelector("#batchSize").value, "1");
  filter("batchSize", "3");
  const estimate = () => d.querySelector(".route").textContent;
  assert.match(estimate(), /Batch profit2s 49c/);
  assert.match(estimate(), /Batch time1m 12s/);
  assert.match(estimate(), /Stock shortage/);
  assert.match(d.querySelector(".route").textContent, /Disenchant 6 × Ring/);
  d.querySelector("[data-copy]").click();
  await wait();
  assert.match(copied, /Runs: 3/);
  assert.match(copied, /Craft 3 × Charm/);
  for (const invalid of ["0", "10001", "2.5", ""]) {
    filter("batchSize", invalid);
    d.querySelector("#batchSize").dispatchEvent(new w.Event("blur"));
    assert.equal(d.querySelector("#batchSize").value, "3");
  }
  visit(d.querySelector("#routeBack").href);
  assert.equal(d.querySelector("#route").value, "chain");
  filter("route", "");
  filter("trainingCost", "1");
  assert.match(panel.textContent, /20 profitable crafts/);
  filter("route", "craft_disenchant");
  filter("access", "training");
  assert.equal(d.querySelectorAll("#body>tr").length, 1);
  assert.match(d.querySelector("#body").textContent, /Craft → disenchant/);
  filter("access", "ready");
  assert.equal(d.querySelectorAll("#body>tr").length, 0);
  filter("route", "");
  filter("access", "");
  const search = d.querySelector("#search");
  search.value = "BUCK";
  search.oninput({ target: search });
  assert.equal(d.querySelectorAll("#body>tr").length, 1);
  assert.equal(d.querySelector("#body>tr").cells[column("Optimal order")].textContent, "2 crafts");
  assert.match(d.querySelector("#body>tr").cells[column("Mean gold/hour")].textContent, /g\/hSD .*g\/h/);
  visitRoute();
  const batch = d.querySelector('[data-field="batch"]');
  assert.equal(batch.placeholder, "3");
  assert.match(estimate(), /Batch time2m 5s/);
  batch.value = "2";
  batch.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.match(estimate(), /Batch time1m 5s/);
  assert.match(estimate(), /Repeat gold\/hour 0.5 g\/h/);
  filter("batchSize", "5");
  assert.match(estimate(), /Batch time1m 5s/);
  assert.match(d.body.textContent, /Stock shortage · Ore needs 6, checked 4/);
  d.querySelector('[data-field="mail"]').click();
  d.querySelector("[data-copy]").click();
  await wait();
  assert.match(copied, /Postage: 30c/);
  assert.match(copied, /Profit: 1s 36c/);
  assert.match(
    copied,
    /Estimated batch time 1m 5s \(10s casting, 55s cooldown wait\)/,
  );
  assert.match(copied, /Batch profit per hour 0.75 g\/h/);
  assert.match(copied, /Repeat gold\/hour 0.41 g\/h/);
  assert.match(copied, /Ada/);
  d.querySelector("[data-sim-order]").click();
  assert.equal(d.querySelector("#sim-target").value, "2");
  assert.equal(d.querySelector("#sim-gold").disabled, true);
  d.querySelector("#sim-stock-spread").value = 0;
  d.querySelector("#sim-volatility").value = 0;
  const filledOrder = await runSimulation();
  assert.match(filledOrder, /Median cost21c/);
  assert.match(filledOrder, /5,000 \/ 5,000 \(100.0%\)/);
  assert.match(d.querySelector("#sim-inputs").textContent, /7 units · Blizzard Auction House/);
  d.querySelector("#sim-target").value = "3";
  assert.match(await runSimulation(), /No trial could fill this order/);
  dialog.close();
  d.querySelector("[data-optimize]").click();
  assert.equal(d.querySelector("#sim-trials").disabled, false);
  assert.equal(d.querySelector("#sim-stock-spread").disabled, false);
  d.querySelector("#sim-budget").value = "0.0040"; // Ore and postage fit one cast.
  d.querySelector("#sim-form button").click();
  for (let n=0;n<300 && !d.querySelector("#sim-result dl");n++) await wait();
  assert.match(d.querySelector("#sim-result").textContent, /Crafts1Finished pieces per filled order1/);
  assert.match(d.querySelector("#sim-result").textContent, /Chance of filling within budget100.0%/);
  assert.match(d.querySelector("#sim-status").textContent, /5,000 trials completed/);
  dialog.close();
  assert.equal(d.querySelector("#item-budget").value,"0.0040","the optimizer saves this item's budget on the route");
  // Custom postage and price settings also produce separate capped and uncapped worker results.
  const personalizedRoute = w.location.href;
  visit(d.querySelector("#routeBack").href);
  const overviewOrder = () => d.querySelector("#body>tr").cells[column("Optimal order")].textContent;
  for (let i=0;i<600 && overviewOrder() === "Simulating…";i++) await wait();
  assert.equal(overviewOrder(),"2 crafts");
  visit(personalizedRoute);
  for (let i=0;i<600 && !estimate().includes("Optimal order1 craft");i++) await wait();
  assert.match(estimate(),/Optimal order1 craftExpected order profit/);
  d.querySelector("[data-sim-order]").click();
  dialog.close();
  orderBook = {1001: null};
  d.querySelector("#refresh").click();
  await wait();
  d.querySelector("[data-sim-order]").click();
  d.querySelector("#sim-form button").click();
  await wait();
  assert.match(d.querySelector("#sim-status").textContent, /Recorded stack prices needed for Ore/);
  assert.equal(d.querySelector("#sim-result").textContent, "");
  dialog.close();
  d.querySelector("[data-sim-craft]").click();
  assert.match(d.querySelector("#sim-stock").textContent, /Ore needs 6/);
  const bankroll = d.querySelector("#sim-gold");
  assert.equal(bankroll.disabled, false);
  bankroll.value = "1.0001";
  const projected = await runSimulation();
  assert.match(projected, /Mean batch cost64c/);
  assert.match(projected, /Mean batch profit1s 36c/);
  assert.match(projected, /Repeat gold\/hour0.41 g\/h/);
  assert.match(projected, /Middle 90% of simulated batch rates \(including cooldowns\)0.41 g\/h – 0.41 g\/h/);
  assert.match(
    projected,
    /Full Kelly target before rounding or stock limits1g 1c \(100%/,
  );
  assert.match(projected, /Suggested spend at current quotes0c/);
  assert.match(projected, /Checked reagent stock limits this order/);
  d.querySelector("#sim-volatility").value = 25;
  d.querySelector("#sim-volatility").dispatchEvent(
    new w.Event("input", { bubbles: true }),
  );
  assert.equal(d.querySelector("#sim-result").textContent, "");
  await runSimulation();
  assert.equal(d.querySelectorAll(".sim-bars span").length, 20);
  d.querySelector("#sim-close").click();
  const override = d.querySelector('[data-field="batch"]');
  override.value = "";
  override.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.match(estimate(), /Batch time4m 5s/);
  assert.match(d.querySelector(".cost-list li").textContent, /Ore × 15/);
  d.querySelector("[data-sim-craft]").click();
  d.querySelector("#sim-volatility").value = 0;
  assert.match(await runSimulation(), /Mean batch cost1s 15c/);
  const minYield = d.querySelector("#sim-yield-min"),
    maxYield = d.querySelector("#sim-yield-max");
  assert.equal(minYield.value, "1");
  assert.equal(bankroll.value, "1.0001");
  assert.equal(maxYield.value, "1");
  minYield.value = "6";
  maxYield.value = "5";
  d.querySelector("#sim-form button").click();
  assert.match(d.querySelector("#sim-status").textContent, /Minimum pieces/);
  minYield.value = "1";
  minYield.dispatchEvent(new w.Event("input", { bubbles: true }));
  const variableProfit = await runSimulation();
  assert.match(variableProfit, /Mean batch output/);
  assert.match(variableProfit, /Middle 90% of batch profit/);
  assert.match(variableProfit, /Batch profit distribution/);
  d.querySelector("#sim-close").click();
  d.querySelector("[data-sim-craft]").click();
  assert.equal(maxYield.value, "5");
  d.querySelector("#sim-close").click();
  visit("/#opportunities");
  await wait();
  filter("pricing", "estimates");
  filter("level", "20");
  assert.equal(d.querySelectorAll(".rowname").length, 1);
  d.querySelector("#refresh").click();
  await wait();
  assert.equal(d.querySelectorAll(".rowname").length, 1);
  assert.match(d.querySelector("#body").textContent, /Buckle/);
  assert.equal(d.querySelector("#batchSize").value, "5");
  assert.equal(JSON.parse(w.sessionStorage.wam).batchSize, 5);
  w.location.hash = "#professions";
  await wait();
  fail = true;
  d.querySelector("#refresh").click();
  await wait();
  assert.match(d.querySelector("#notice").textContent, /Connection lost/);
  assert.equal(d.querySelectorAll("a.rowname").length, 1);

  const marginCases = [
    ["Margin gain", "craft", 12, "insufficient"],
    ["Margin even", "craft_disenchant", 0, "verified"],
    ["Margin loss", "craft_auction", -9, "estimated"],
    ["Margin unknown", "craft", null, "insufficient"],
    ["Margin buy", "vendor", -3, "verified"],
  ];
  for (const [index, [name, kind, profit, stock]] of marginCases.entries()) {
    items.push({
      id: 3000 + index,
      name,
      routes: [
        {
          ...route,
          name,
          kind,
          profit,
          stock,
          proceeds: profit == null ? null : route.cost + profit,
        },
      ],
    });
  }
  fail = false;
  d.querySelector("#refresh").click();
  await wait();
  for (const view of ["professions", "opportunities"]) {
    w.location.hash = "#" + view;
    await wait();
    filter("search", "Margin");
    filter("level", "");
    filter("sort", "profit");
    assert.equal(d.querySelector("#profitabilityLabel").hidden, false);
    assert.equal(d.querySelector("#profitability").value, "");
    const visibleMargins = () =>
      [...d.querySelectorAll("#body tr td:nth-child(4)")].map(
        (td) => td.textContent,
      );
    assert.deepEqual(visibleMargins(), ["12c", "0c", "−9c", "Unknown"]);
    for (const [value, expected] of [
      ["profit", "12c"],
      ["even", "0c"],
      ["unknown", "Unknown"],
      ["loss", "−9c"],
    ]) {
      filter("profitability", value);
      assert.deepEqual(visibleMargins(), [expected]);
    }
    filter("route", "craft");
    assert.deepEqual(visibleMargins(), []);
    filter("route", "");
  }
  filter("profitability", "");
  w.location.hash = "#professions";
  await wait();
  assert.equal(d.querySelector("#profitability").value, "loss");
  assert.match(d.querySelector("#body").textContent, /Margin loss/);
  // Current prices come from whole scanned stacks and the capped TSM search
  // must be derived from the same batch and postage used by the profit filter.
  visit("/#opportunities");
  await wait();
  filter("pricing", "listings");
  filter("search", "Buckle");
  filter("batchSize", "1");
  const buckle = items[0];
  buckle.vendor_sell = 100;
  const ore = {
    id: 1001,
    name: "Ore",
    lots: [[2, 11, 2]],
    listed_units: 4,
    checked_at: at,
    routes: [],
  };
  items[items.findIndex(i => i.id === 1001)] = ore;
  d.querySelector("#refresh").click();
  await wait();
  filter("profitability", "profit");
  assert.equal(d.querySelector("#body tr td:nth-child(4)").textContent, "78c");
  visitRoute();
  assert.match(d.querySelector(".route").textContent, /Ore × 4 · max 24c each/);
  d.querySelector("[data-tsm]").click();
  await wait();
  assert.equal(copied, "Ore/exact/24c/x4");
  Object.assign(ore,{lots:[[2,11,1]],listed_units:2,vendor_buy:9});
  await refreshAndWait();
  assert.match(d.querySelector(".route").textContent,/2 from auction \+ 1 from vendor/);
  assert.match(d.querySelector(".route").textContent,/Ore × 1 · 9c/);
  d.querySelector("[data-tsm]").click();
  await wait();
  assert.equal(copied,"Ore/exact/9c/x2");
  Object.assign(ore,{lots:[[2,11,2]],listed_units:4,vendor_buy:null});
  await refreshAndWait();
  const target = d.querySelector('[data-field="minProfit"]');
  target.value = 80;
  target.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.match(d.querySelector(".route").textContent, /Wait for lower/);
  assert.match(d.querySelector(".route").textContent, /max 5c each/);
  filter("batchSize", "2");
  const shoppingRoute = w.location.href;
  visit(d.querySelector("#routeBack").href);
  assert.equal(d.querySelectorAll(".rowname").length, 0);
  filter("profitability", "unknown");
  visit(shoppingRoute);
  assert.match(
    d.querySelector(".route").textContent,
    /Insufficient listed quantity/,
  );
  assert.equal(d.querySelector("[data-tsm]"), null);
  filter("batchSize", "1");
  ore.checked_at = at - 901;
  d.querySelector("#refresh").click();
  await wait();
  assert.match(d.querySelector(".route").textContent, /fresh listing scan/);
  assert.equal(d.querySelector("[data-tsm]"), null);
  ore.purchase_depth = {source: "Blizzard Auction House", observed_at: at,
    available: 10, levels: [[5,3,1], [10,8,1]]};
  d.querySelector("#refresh").click();
  await wait();
  filter("profitability", "");
  filter("pricing", "percentile");
  assert.equal(d.querySelector("#floorLabel").hidden, false);
  assert.match(estimate(), /Batch profit91c/);
  assert.match(d.querySelector(".route").textContent, /P30 · 10 units listed · Blizzard/);
  await wait();
  const firstHits = historyHits;
  assert.equal(firstHits,0);
  assert.match(d.querySelector(".route").textContent, /00:00 PST · 9c median per batch/);
  assert.match(d.querySelector(".route").textContent, /Sell · Any hour · 1s 0c at vendor prices/);
  assert.match(d.querySelector(".route").textContent, /Hourly medians and sampled days/);
  const chart = () => d.querySelector(".hourly-chart");
  const slider = () => chart().querySelector(".hour-slider");
  const bar = hour => chart().querySelector('[data-hour="' + hour + '"]');
  const readout = () => chart().querySelector(".hour-readout").textContent;
  assert.equal(chart().querySelectorAll("[data-hour]").length, 24);
  assert.match(chart().querySelector("figcaption").textContent, /28-day medians · PST$/);
  assert.equal(slider().value, "0");
  assert.equal(chart().querySelectorAll(".vendor-rule").length, 1);
  assert.ok(bar(0).querySelector("[data-best]"));
  bar(10).firstElementChild.dispatchEvent(new w.MouseEvent("pointerover", {bubbles:true}));
  assert.equal(slider().value, "10");
  assert.match(readout(), /10:00 PST.*Batch cost 24c · 3 sampled days.*Sale proceeds 1s 0c · fixed vendor price/);
  bar(5).click();
  assert.equal(slider().value, "5");
  assert.match(readout(), /05:00 PST.*No sample/);
  assert.equal(bar(5).firstElementChild.style.visibility, "hidden");
  slider().focus();
  slider().value = "0";
  slider().dispatchEvent(new w.Event("input", {bubbles: true}));
  assert.match(slider().getAttribute("aria-valuetext"), /00:00 PST.*9c.*lowest batch cost/);
  d.querySelector("#refresh").click();
  await wait();
  assert.equal(slider(), d.activeElement);
  assert.equal(historyHits, firstHits);
  bar(10).click();
  await wait();
  assert.equal(slider().value, "10");
  assert.equal(historyHits, firstHits);
  d.querySelector("[data-sim-craft]").click();
  assert.match(d.querySelector("#sim-inputs").textContent, /P30 · Blizzard/);
  dialog.close();
  filter("batchSize", "2");
  assert.match(estimate(), /Batch profit1s 52c/);
  assert.match(d.querySelector(".route").textContent, /P60 · 10 units/);
  filter("batchSize", "1");
  filter("floor", "90");
  assert.match(d.querySelector(".route").textContent, /P90 · 10 units/);
  filter("batchSize", "4");
  assert.match(estimate(), /Batch profit—/);
  assert.match(d.querySelector(".route").textContent, /Insufficient supply/);
  assert.equal(d.querySelector("[data-tsm]"), null);
  visit("/#market");
  await wait();
  filter("search", "1001");
  d.querySelector(".rowname").click();
  await wait();
  assert.match(d.querySelector(".detail").textContent, /Lowest unit price · 00:00 PST · 3c median per unit/);
  assert.match(d.querySelector(".detail").textContent, /Highest unit price · 10:00 PST · 8c median per unit/);
  assert.equal(chart().querySelectorAll("[data-metric]").length, 1);
  assert.equal(chart().querySelectorAll("[data-best]").length, 2);
  bar(10).click();
  assert.match(readout(), /10:00 PST.*Unit price 8c · 3 sampled days · highest unit price/);
  assert.equal(chart().querySelector(".vendor-rule"), null);
  for (const query of [
    "exit=craft_auction&path=direct&recipe=b",
    "exit=craft&path=chain&recipe=b",
    "exit=craft&path=direct&recipe=other",
  ]) {
    visit("/route?item=2000&" + query);
    assert.equal(d.querySelector("h1").textContent, "Route unavailable");
    assert.equal(d.querySelector(".route-metrics"), null);
  }
  // An expired reagent book cannot support a recommended order. A fresh scan can.
  buckle.sale_average = {unit:80,hours:25,half_life_hours:3,horizon_hours:6,last_quote_at:at-3600,
    last_quote_unit:79,last_quote_source:"In-game item check",
    pairs:15,spread_pct:7.5,scores:Array(5).fill({weighted_error_pct:8,over_reserve_pct:2})};
  buckle.listing_detail = {lowest:100,tiers:[[1,100,1,100],[1,200,1,200]],count:2,mean:150};
  buckle.routes.push({...route, kind:"craft_auction", recipe_id:"sale-test", net_unit_value:1});
  orderBook = {
    1001:{source:"In-game full scan", observed_at:at-86400, stale:true, available:3, lots:[[1,10,3]]},
    2000:{source:"Blizzard Auction House", observed_at:at+2, stale:false, available:2, lots:[[1,100,1],[1,200,1]]},
  };
  d.querySelector("#refresh").click();
  await wait();
  visit("/route?item=2000&exit=craft_auction&path=direct&recipe=sale-test");
  d.querySelector("[data-optimize]").click();
  d.querySelector("#sim-form button").click();
  await wait();
  assert.match(d.querySelector("#sim-status").textContent,/Fresh stack prices needed for Ore/);
  assert.match(d.querySelector("#sim-inputs").textContent,/In-game full scan · Stale/);
  dialog.close();
  orderBook[1001] = {...orderBook[1001],observed_at:at,stale:false};
  d.querySelector("#refresh").click();
  await wait();
  d.querySelector("[data-optimize]").click();
  for (const [id,value] of Object.entries({"sim-limit":2, "sim-volatility":0, "sim-stock-spread":0,
    "sim-yield-min":1, "sim-yield-max":1, "sim-budget":""})) d.getElementById(id).value = value;
  const evaluated = await runSimulation();
  assert.match(evaluated, /Crafts1Finished pieces per filled order1/);
  assert.match(evaluated, /Expected net profit across all trials34cMean gold\/hour0.0034 g\/hGold\/hour standard deviation0 g\/h/);
  assert.match(d.querySelector("#sim-sales").textContent,/80c sale forecast \(25 sampled hours\)/);
  assert.match(d.querySelector("#sim-sales").textContent,/79c per unit · In-game item check/);
  dialog.close();
  for (let i=0;i<600 && !estimate().includes("Optimal order1 craftExpected order profit34c");i++) await wait();
  assert.match(estimate(), /Optimal order1 craftExpected order profit34c\s+Mean gold\/hour0.0034 g\/h/);
  const routeAddress = w.location.href;
  visit("/item?item=2000");
  assert.match(d.querySelector(".item-report").textContent,/6-hour selling horizon · 3-hour half-life/);
  assert.match(d.querySelector(".item-report").textContent,/Historical simulation spread 7.5%/);
  assert.match(d.querySelector(".item-report").textContent,/forecast 20% below that ask/);
  visit(routeAddress);
  // Internal item links and Back use the same published version without network reads.
  const beforeItem = reportHits;
  const oldPath = w.location.href;
  const link = d.querySelector('.material-card a[href^="/item?"]');
  const linkedItem = items.find(item => item.id === Number(new URL(link.href).searchParams.get("item")));
  linkedItem.supply_demand = {points:[[2,5,8],[5,20,3]],pairs:2,seconds:7200};
  const firstPstScan = historicDay + 8*3600;
  linkedItem.level_books = [[[4,8,2,2],[20,40,8,2]], [[4,4,1],[24,10,1]]];
  linkedItem.hours = [[firstPstScan,5,20,4,0], [firstPstScan+3600,5,24,null,1],
    [firstPstScan+3*3600,null,0,0], [firstPstScan+5*3600,6,30,8]];
  link.click();
  assert.equal(w.location.pathname,"/item");
  assert.match(d.querySelector(".item-report").textContent,/Auction listings/);
  const historyPanel = d.querySelector(".listing-history");
  function chooseHistory(id,value) {
    const control = d.getElementById("lh-" + id);
    control.value = value;
    control.dispatchEvent(new w.Event("change",{bubbles:true}));
  }
  const shown = () => historyPanel.querySelector("[data-value]").textContent;
  assert.match(historyPanel.querySelector("[data-coverage]").textContent,/3 of 168 hours/);
  assert.ok(historyPanel.querySelector(".listing-inspect").textContent.includes("PST"));
  chooseHistory("range","1");
  assert.ok(historyPanel.querySelector("figure").hidden);
  chooseHistory("range","custom");
  const historyDate = new Date(historicDay * 1000).toISOString().slice(0,10);
  chooseHistory("from",historyDate);
  chooseHistory("through",historyDate);
  chooseHistory("interval","24");
  assert.match(historyPanel.querySelector(".sd-x span:last-child").textContent, /00:00 PST$/);
  assert.match(historyPanel.querySelector("[data-coverage]").textContent,/3 of 24 hours/);
  assert.equal(shown(), "4 listings");
  chooseHistory("stat","max");
  assert.equal(shown(), "8 listings");
  chooseHistory("measure","units");
  assert.equal(shown(), "30 units");
  chooseHistory("measure","listings");
  chooseHistory("interval","1");
  const depth = d.querySelector(".price-depth");
  const depthDetail = () => depth.querySelector("[data-depth-detail]").textContent;
  const depthColumn = i => depth.querySelector('[data-depth-index="'+i+'"]').click();
  depthColumn(0);
  assert.match(depthDetail(),/00:00 PST.*20 units listed.*Lowest ask 4c.*Unit #10 at 5c.*Batch buyout 48c for 10 units/);
  const cells = () => [...depth.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("td")].map(cell=>cell.textContent));
  assert.deepEqual(cells()[0].slice(0,6),["0","20","—","0","—","?"]);
  d.getElementById("pd-measure").value = "auctions";
  d.getElementById("pd-measure").dispatchEvent(new w.Event("change"));
  assert.deepEqual(cells()[0].slice(0,6),["0","?","—","0","—","?"]);
  const qty = d.getElementById("pd-quantity");
  qty.value = "3";
  qty.dispatchEvent(new w.Event("input"));
  assert.match(depthDetail(),/Unit #3 at 4c.*Batch buyout 16c for 4 units/);
  depthColumn(1);
  assert.match(depthDetail(),/Unit #3 at 4c.*Stack sizes unavailable/);
  depthColumn(2);
  assert.match(depthDetail(),/No scan/);
  depthColumn(3);
  assert.match(depthDetail(),/Sold out/);
  depthColumn(5);
  assert.match(depthDetail(),/Price breakdown unavailable/);
  const depthControl = (id,value) => {
    const control = d.getElementById("pd-" + id);
    control.value = value;
    control.dispatchEvent(new w.Event("change"));
  };
  const depthColumns = () => depth.querySelectorAll("[data-depth-index]");
  const rowLabels = () => [...depth.querySelectorAll("tbody th")].map(th => th.textContent);
  assert.equal(depthColumns().length,24);
  assert.equal(depth.querySelector("th[scope=colgroup]").colSpan,24);
  assert.equal(depthColumns()[0].textContent,"00");
  assert.match(depthColumns()[0].getAttribute("aria-label"),/00:00 PST$/);
  assert.ok(depth.querySelector("[data-time-pager]").hidden);
  depthControl("band","10");
  assert.deepEqual(rowLabels(),["10c–<20c","0c–<10c"]);
  assert.deepEqual(cells()[1].slice(0,6),["4","?","—","0","—","?"]);
  depthControl("band","100");
  assert.deepEqual(cells()[0].slice(0,6),["4","?","—","0","—","?"]);
  depthControl("measure","units");
  assert.deepEqual(cells()[0].slice(0,6),["20","24","—","0","—","?"]);
  depthControl("interval","6");
  assert.equal(depthColumns().length,4);
  assert.match(depthColumns()[0].getAttribute("aria-label"),/00:00.*05:00 PST/);
  assert.match(depthDetail(),/05:00 PST.*30 units listed/);
  assert.equal(d.getElementById("lh-interval").value,"1");
  chooseHistory("interval","24");
  assert.equal(depthColumns().length,4);
  depthControl("interval","168");
  assert.equal(depthColumns().length,1);
  depthControl("interval","chart");
  assert.equal(depthColumns().length,1);
  chooseHistory("interval","1");
  assert.equal(depthColumns().length,24);
  // A busy book exercises fractional asks and both pagers without increasing the DOM per page.
  const busyBook = Array.from({length:20},(_,i) => [2*(i+1),2*i+1,2,1]);
  linkedItem.hours.unshift([firstPstScan-86400,1,40,20,busyBook]);
  const previousDate = new Date((historicDay-86400)*1000).toISOString().slice(0,10);
  chooseHistory("from",previousDate);
  assert.equal(depthColumns().length,32);
  assert.match(depth.querySelector("[data-depth-pages]").textContent,/17–48 of 48/);
  d.getElementById("pd-prev").click();
  depthControl("band","auto");
  assert.ok(rowLabels().length <= 6);
  assert.equal(cells().reduce((n,row) => n+Number(row[0]),0),40);
  depthControl("band","exact");
  assert.equal(rowLabels().length,12);
  assert.equal(rowLabels().at(-1),"0.5c");
  assert.equal(depthColumns().length,16);
  assert.ok(!depth.querySelector("[data-price-pager]").hidden);
  d.getElementById("pd-higher").click();
  assert.equal(rowLabels()[0],"19.5c");
  assert.match(depth.querySelector("[data-price-pages]").textContent,/13–23 of 23/);
  d.getElementById("pd-lower").click();
  assert.equal(rowLabels().at(-1),"0.5c");
  d.getElementById("pd-next").click();
  assert.match(depth.querySelector("[data-depth-pages]").textContent,/17–48 of 48/);
  d.getElementById("pd-prev").click();
  assert.match(depth.querySelector("[data-depth-pages]").textContent,/1–16 of 48/);
  chooseHistory("from",historyDate);
  depthControl("band","10");
  depthControl("interval","6");
  assert.equal(JSON.parse(w.sessionStorage.wam).depthBand,"10");
  assert.equal(JSON.parse(w.sessionStorage.wam).depthInterval,"6");
  const periodControl = d.getElementById("lh-inspect");
  assert.equal(periodControl.max,"23");
  assert.equal(d.getElementById("lh-stat").disabled,true);
  assert.equal((historyPanel.querySelector("path").getAttribute("d").match(/M/g)||[]).length,3);
  periodControl.value = 1;
  periodControl.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.equal(shown(),"No observation");
  periodControl.value = 3;
  periodControl.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.match(periodControl.getAttribute("aria-valuetext"), /0 listings.*03:00 PST.*1 of 1 hour observed/);
  assert.equal(d.querySelectorAll(".sd-plot path[d]").length,2);
  const priceControl = d.querySelector(".sd-control input");
  assert.match(priceControl.getAttribute("aria-valuetext"), /2c.*5 units.*8 units\/hour/);
  priceControl.value = 1;
  priceControl.dispatchEvent(new w.Event("input", {bubbles:true}));
  assert.match(priceControl.getAttribute("aria-valuetext"), /5c.*20 units.*3 units\/hour/);
  assert.equal(d.querySelectorAll(".week-calendar tbody tr").length,24);
  assert.equal(d.querySelectorAll(".week-calendar tbody td").length,168);
  assert.equal(reportHits,beforeItem);
  assert.equal(historyHits,0);
  w.history.back();
  for (let i=0;i<100 && w.location.href!==oldPath;i++) await wait();
  assert.equal(w.location.href,oldPath);
  assert.ok(d.querySelector(".route-report"));
  assert.equal(reportHits,beforeItem);
  // A replacement with saved non-default settings stays out of view until its worker completes.
  cloneSnapshot = true;
  publishTrials = true;
  holdNextJob = true;
  orderBook[1001] = {...orderBook[1001], available:0, lots:[]};
  d.querySelector("#refresh").click();
  for (let i=0;i<600 && !releaseJob;i++) await wait();
  assert.ok(releaseJob);
  assert.match(estimate(),/Optimal order1 craftExpected order profit34c/);
  releaseJob();
  for (let i=0;i<600 && !estimate().includes("Optimal order0 crafts");i++) await wait();
  assert.match(estimate(), /Optimal order0 craftsExpected order profit0c\s+Mean gold\/hour0 g\/h/);
  const completedJobs = workerJobs;
  d.querySelector("[data-optimize]").click();
  assert.match(d.querySelector("#sim-result").textContent,/Crafts0/);
  assert.equal(workerJobs,completedJobs,"opening a staged custom result needs no worker");
  dialog.close();
  // These refreshes have new dashboard responses. Only changed numerical inputs need new trials.
  async function refreshAndWait() {
    const hits = reportHits;
    d.querySelector("#refresh").click();
    for (let i=0;i<1200;i++) {
      await wait();
      if (reportHits > hits && d.querySelector("#connection").textContent === "Connected" &&
          d.querySelector("#trial-progress").hidden) return;
    }
    assert.fail("Saved simulations did not finish");
  }
  await refreshAndWait();
  assert.equal(workerJobs,completedJobs,"an identical market update reuses every completed custom result");
  // Preserve item ID, recipe, budget and quantity while replacing only a stack buyout.
  orderBook[1001] = {...orderBook[1001], available:3, lots:[[1,20,3]]};
  await refreshAndWait();
  assert.ok(workerJobs>completedJobs);
  assert.match(estimate(),/Optimal order1 craftExpected order profit4c/);
  const filledJobs = workerJobs;
  orderBook = structuredClone(orderBook);
  await refreshAndWait();
  assert.equal(workerJobs,filledJobs,"a newly decoded book with equal listings reuses its results");
  orderBook[1001] = {...orderBook[1001], lots:[[1,21,3]]};
  await refreshAndWait();
  assert.ok(workerJobs>filledJobs,"a price change at identical stock must invalidate the optimizer");
  assert.match(estimate(),/Optimal order1 craftExpected order profit1c/);

  const fresh = new JSDOM(fs.readFileSync("web/index.html","utf8"),{url:"http://localhost/",runScripts:"outside-only"});
  const cold = fresh.window;
  try {
    Object.assign(cold,{TextEncoder,TextDecoder,WebAssembly,Worker:w.Worker,fetch:w.fetch});
    cold.sessionStorage.wam = JSON.stringify({batchSize:1,optimizer:{limit:2}});
    releaseJob = null;
    holdNextJob = true;
    cold.eval(dashboardScripts);
    for (let i=0;i<600 && !releaseJob;i++) await wait();
    assert.ok(releaseJob,"a custom simulation is still pending");
    assert.equal(cold.document.querySelectorAll("#body>tr").length,40,"cold load displays the market before custom runs finish");
    assert.match(cold.document.querySelector("#trial-progress").textContent,/Saved simulations/);
    releaseJob();
    for (let i=0;i<600 && !cold.document.querySelector("#trial-progress").hidden;i++) await wait();
    assert.ok(cold.document.querySelector("#trial-progress").hidden);
  } finally { cold.close(); }
  // A route's selected batch, purchase breakdown and simulation must agree on the stack spend.
  preparedAt = at;
  route.forecast_inputs = [{...route.inputs[0],source:"listed",quote_source:"Blizzard Auction House",
    quote_at:at,auction_units:3,vendor_units:0,vendor_batch_cost:0,purchase_budget:6,unit_cost:2,cost:6}];
  orderBook[1001] = {source:"Blizzard Auction House",observed_at:at+2,stale:false,
    available:6,lots:[[1,2,3],[1,20,3]]};
  await refreshAndWait();
  visit("/#professions");
  planning.value = "forecast";
  planning.dispatchEvent(new w.Event("input"));
  visit("/route?item=2000&exit=craft&path=direct&recipe=b&from=professions");
  const batchField = () => d.querySelector('[data-field="batch"]');
  batchField().value = 2;
  batchField().dispatchEvent(new w.Event("change",{bubbles:true}));
  const mail = d.querySelector('[data-field="mail"]');
  if (mail.checked) mail.click();
  assert.match(d.querySelector(".cost-label").textContent,/Ore × 6\s+66c/);
  assert.match(d.querySelector(".route-report").textContent,/6 auction units purchased · Blizzard Auction House/);
  d.querySelector("[data-sim-craft]").click();
  assert.match(d.querySelector("#sim-inputs").textContent,/Ore6(11c).*Blizzard Auction House/);
  d.querySelector("#sim-volatility").value = 0;
  d.querySelector("#sim-gold").value = "";
  assert.match(await runSimulation(),/Mean batch cost66c/);
  dialog.close();
  console.log(
    "Dashboard search, pagination, profit filters, routes, batch shortage, postage, clipboard and offline retention passed",
  );
  dom.window.close();
})().catch((e) => {
  console.error(e);
  dom.window.close();
  process.exitCode = 1;
});
