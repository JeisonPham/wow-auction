"use strict";

// The published market version owns all cached trials. Only the render thread's
// chosen inputs and the compiled module cross into the reusable calculation worker.
let trialCache = new Map(), optimalOrders = new Map(), displayedTrial;
let activeWarmup, stagedWarmup, progressOwner, waitingTrial;
let orderRenderTimer, warmingSettings;

function publishedResult(slot, snapshot) {
  return Number.isInteger(slot) ? snapshot?.trial_results?.[slot] : null;
}
function sameYield(y, route) {
  return y.min === (route.quantity_min ?? route.quantity) && y.max === (route.quantity_max ?? route.quantity);
}
function defaultTrials(snapshot, trials, volatility) {
  const d = snapshot?.simulation_defaults;
  return d && d.trials === trials && d.volatility === volatility;
}
function publishedTrial(model, trials, volatility, snapshot = report, book = listingBook) {
  if (!defaultTrials(snapshot,trials,volatility)) return null;
  const item = book.get(model.itemId);
  if (model.unitOnly) return publishedResult(item?.unit_trial,snapshot);
  const route = item?.routes.find(r => routeKey(item,r) === model.routeId);
  if (!route?.trials || !sameYield(model.yield,route)) return null;
  const d = snapshot.simulation_defaults;
  if (model.order) {
    if (model.stockSpread !== d.stockSpread) return null;
    if (model.optimize) return !model.settings.mail && model.bankroll == null && model.limit === d.limit
      ? publishedResult(route.trials.optimal,snapshot) : null;
    return model.target === AuctionMath.scalar.default_target(route.quantity,1) ? publishedResult(route.trials.order,snapshot) : null;
  }
  // A different purchase basis can change every line even when the batch total happens to match.
  const slot = model.lines === route.forecast_inputs ? route.trials.forecast_batch :
    model.lines === route.inputs ? route.trials.batch : null;
  return model.batch === 1 && model.postage === 0 &&
    model.yield.returnStack == null && model.bankroll == null && model.proceeds === route.proceeds
    ? publishedResult(slot,snapshot) : null;
}
function publishedOptimal(item, route, c, bankroll, snapshot = report) {
  const d = snapshot?.simulation_defaults;
  if (!route.trials || !defaultTrials(snapshot,saved.simulation?.trials ?? 5000,saved.simulation?.volatility ?? 10) ||
      c.mail || bankroll != null || (saved.optimizer?.limit ?? 100) !== d.limit ||
      (saved.simulation?.stockSpread ?? 10) !== d.stockSpread) return null;
  const range = saved.yieldRanges?.["recipe/" + (route.recipe_id || item.id)];
  return !range || sameYield(range,route) ? publishedResult(route.trials.optimal,snapshot) : null;
}
function orderViewKey(item, route, c, bankroll) {
  return JSON.stringify([routeKey(item,route), c.mail && [c.stack,c.post,c.back,c.returns],
    saved.yieldRanges?.["recipe/" + (route.recipe_id || item.id)], saved.optimizer?.limit ?? 100,
    bankroll, saved.simulation?.trials ?? 5000, saved.simulation?.volatility ?? 10,
    saved.simulation?.stockSpread ?? 10]);
}
function orderEstimate(item, route, c, bankroll) {
  if (!isCraft(route)) return null;
  return publishedOptimal(item,route,c,bankroll) || optimalOrders.get(orderViewKey(item,route,c,bankroll)) ||
    (typeof Worker === "undefined" ? {error:"Simulation worker unavailable"} : null);
}
function storeOrder(key, value) {
  if (!key || optimalOrders.get(key) === value) return;
  optimalOrders.set(key,value);
  if (orderRenderTimer || (!routePage && view() === "market") || $("simulation").open) return;
  if (routePage) {
    const row = rows[0];
    if (!row) return;
    const routes = routePage.detail ? row.i.routes : [row.r];
    const p = routePage.detail ? itemRoutePreferences() : prefs();
    if (!routes.some(r => r && orderViewKey(row.i,r,calc(row.i,r,p),itemBankroll(row.i.id)) === key)) return;
  }
  orderRenderTimer = setTimeout(() => {
    orderRenderTimer = null;
    if (report && (routePage || view() !== "market") && !$("simulation").open) render(true);
  }, 300);
}
// A listing snapshot is immutable. Compare each book once and share a small key
// across all recipes that buy it, including matching books from the previous update.
const lotVersions = new WeakMap();
let nextLotVersion = 0;
function lotVersion(id, lots) {
  if (!lots?.length) return 0;
  if (lotVersions.has(lots)) return lotVersions.get(lots);
  const old = listingBook.get(id)?.listing_snapshot?.lots;
  const matches = lotVersions.has(old) && old.length === lots.length &&
    lots.every(([size,buyout,count],n) => old[n][0] === size && old[n][1] === buyout && old[n][2] === count);
  const version = matches ? lotVersions.get(old) : ++nextLotVersion;
  lotVersions.set(lots,version);
  return version;
}
function trialKey(model, trials, volatility) {
  // Keys include all numerical inputs, including the actual auction book. This lets a
  // market update reuse a seeded result without using an old price, stock or budget.
  const y = model.yield;
  const seed = [model.itemId,trials,volatility];
  if (model.order) {
    const inputs = model.lines.map(l => [l.id,l.quantity,l.vendor,lotVersion(l.id,l.lots),model.optimize && l.max_stack]);
    if (!model.optimize)
      return JSON.stringify(["target",seed,model.target,model.stockSpread,y.base,y.min,y.max,inputs]);
    const c = model.settings;
    return JSON.stringify(["optimal",seed,model.limit,model.bankroll,model.stockSpread,model.destroys,
      y,c.mail && [c.post,c.back,c.returns],inputs]);
  }
  return JSON.stringify([model.unitOnly ? "unit" : "batch",seed,model.batch,model.postage,model.proceeds,
    model.bankroll,y,model.lines.map(l => [l.id,l.quantity,l.source,l.unit_cost,l.cost,l.purchase_budget,l.listed_units,l.vendor_batch_cost,l.auction_units])]);
}
function unitModel(item) {
  return {itemId:item.id,unitOnly:true,batch:1,postage:0,proceeds:null,
    lines:[{id:item.id,name:item.name,source:"estimate",quantity:1,unit_cost:item.estimate}]};
}
function batchModel(item, route, c, batch) {
  return {itemId:item.id,routeId:routeKey(item,route),unitOnly:false,batch:c.batch,postage:batch.postage,proceeds:batch.out,
    expectedInputs:!!route.expected_inputs || destroys(route),chained:!!route.stages?.length,
    yield:craftYield(item,route,c),lines:route.inputs};
}
function savedModel(base, book = listingBook, show = false) {
  const m = {...base};
  if (m.yield) m.yield = {...m.yield,...saved.yieldRanges?.[m.yield.key]};
  if (m.order) {
    m.stockSpread = saved.simulation?.stockSpread ?? 10;
    if (m.optimize) m.limit = saved.optimizer?.limit ?? 100;
    else m.target = saved.orderTargets?.[m.yield.key] ?? m.target;
    m.lines = resolveOrderListings(m,show,book);
  } else if (m.proceeds != null && saved.simulation?.gold) {
    m.bankroll = AuctionMath.scalar.gold_to_copper(Number(saved.simulation.gold));
  }
  return m;
}
function trialSettingsKey() {
  return JSON.stringify([saved.simulation,saved.optimizer?.limit,saved.itemBudgets,saved.yieldRanges,saved.orderTargets,saved.batchSize,
    ...[saved.opportunities,saved.professions].map(p => [p?.pricing || "forecast",p?.floor || "0",p?.calc || {}])]);
}
function needsCustomTrials(snapshot) {
  return Object.keys(saved.itemBudgets || {}).length > 0 || needsSharedTrials(snapshot);
}
function needsSharedTrials(snapshot) {
  const d = snapshot.simulation_defaults;
  if (!d) return true;
  if (!defaultTrials(snapshot,saved.simulation?.trials ?? 5000,saved.simulation?.volatility ?? 10) ||
      (saved.simulation?.stockSpread ?? 10) !== d.stockSpread || saved.simulation?.gold ||
      (saved.optimizer?.limit ?? 100) !== d.limit || saved.batchSize !== 1 ||
      [saved.opportunities,saved.professions].some(p => ["listings","percentile"].includes(p?.pricing) ||
        Object.values(p?.calc || {}).some(c => c?.mail || (validBatch(c?.batch) && c.batch !== 1)))) return true;
  if (!Object.keys(saved.yieldRanges || {}).length && !Object.keys(saved.orderTargets || {}).length) return false;
  return snapshot.items.some(item => item.routes.some(r => {
    if (!isCraft(r)) return false;
    const key = "recipe/" + (r.recipe_id || item.id);
    const target = saved.orderTargets?.[key], range = saved.yieldRanges?.[key];
    return (target != null && target !== AuctionMath.scalar.default_target(r.quantity,1)) || (range && !sameYield(range,r));
  }));
}
function* prioritizedItems(snapshot, book) {
  if (snapshot.delivery === "item") {
    if (book.has(snapshot.focus_item)) yield book.get(snapshot.focus_item);
    return;
  }
  const first = new Set();
  if (routePage?.item) first.add(routePage.item);
  if (simulationModel?.itemId) first.add(simulationModel.itemId);
  const start = (prefs().page || 0) * 40;
  for (const {i} of rows.slice(start,start+40)) first.add(i.id);
  for (const id of first) if (book.has(id)) yield book.get(id);
  for (const item of snapshot.items) if (!first.has(item.id)) yield item;
}
function* trialModels(snapshot, book, engine, orders, forecasts, reuse) {
  const views = new Map();
  for (const p of [saved.opportunities,saved.professions]) {
    const prefs = p || {calc:{}};
    views.set(JSON.stringify([prefs.pricing || "forecast",prefs.floor || "0",prefs.calc]),prefs);
  }
  const shared = needsSharedTrials(snapshot);
  // A personal budget alone only requires optimizers for items with a budget.
  const budgetIds = new Set([routePage?.item, ...Object.keys(saved.itemBudgets || {}).map(Number)]);
  const items = shared ? prioritizedItems(snapshot,book) : Array.from(budgetIds,id => book.get(id));
  for (const item of items) {
    if (!item) continue;
    const bankroll = itemBankroll(item.id);
    if (!shared && bankroll == null) continue;
    const budgets = shared && bankroll != null ? [null,bankroll] : [bankroll];
    if (shared && item.estimate > 0) yield unitModel(item);
    for (const base of item.routes) {
      if (shared && ((saved.simulation?.volatility ?? 10) !== 10 || saved.yieldRanges?.["recipe/" + (base.recipe_id || item.id)])) {
        forecastRoute(item,base,forecasts,reuse);
        yield null; // Even a long sequence of screening-only routes must yield the main thread.
      }
      if (!isCraft(base)) continue;
      for (const p of views.values()) {
        const c = calc(item,base,p);
        for (const budget of budgets) {
          const key = orderViewKey(item,base,c,budget);
          if (!publishedOptimal(item,base,c,budget,snapshot) && !orders.has(key))
            yield {...optimizerModel(item,base,c,budget,book),summaryKey:key};
        }
        if (!shared) continue;
        yield craftOrderModel(item,base,c,book);
        let raw = (p.pricing || "forecast") === "forecast" ? forecastBatchRoute(base,c,snapshot,engine) : base;
        if (["listings","percentile"].includes(p.pricing)) {
          raw = {...base,...purchaseVariant(item,base,c,p,snapshot,engine)};
        }
        if (raw.inputs.every(l => Number.isFinite(l.cost) && Number.isFinite(l.unit_cost)))
          yield batchModel(item,raw,c,summary(item,raw,c));
      }
    }
  }
}

// An incoming version owns its own caches and order book. Only a completed stage is installed.
function runTrials(snapshot, book, engine, cache, orders, forecasts, visible, previousCache) {
  const jobs = trialModels(snapshot,book,engine,orders,forecasts,{cache,previousCache});
  const trials = saved.simulation?.trials ?? 5000;
  const volatility = saved.simulation?.volatility ?? 10;
  const limit = Math.max(1,Math.min(3,(navigator.hardwareConcurrency || 2)-1));
  const idle = [], workers = new Set(), pending = new Map();
  let stopped = false, exhausted = false, scheduled = false, finish, fail;
  const done = new Promise((resolve,reject) => { finish = resolve; fail = reject; });
  let calculated = 0, reused = 0, lastUpdate = -Infinity;
  const owner = progressOwner = {};
  function progress() {
    if (progressOwner !== owner || performance.now()-lastUpdate < 500) return;
    lastUpdate = performance.now();
    $("trial-progress").hidden = false;
    $("trial-progress").textContent = "Saved simulations · " + calculated.toLocaleString() + " calculated · " + reused.toLocaleString() + " reused";
  }
  function closeWorkers() {
    stopped = true;
    for (const worker of workers) worker.terminate();
    workers.clear();
    if (progressOwner === owner) $("trial-progress").hidden = true;
  }
  function stop(completed = false) {
    closeWorkers();
    finish(completed);
  }
  function recordOrder(key, result) {
    if (visible) storeOrder(key,result);
    else if (key) orders.set(key,result);
  }
  function dispatch(key, model, summaryKey) {
    const subscribers = new Set([summaryKey]);
    pending.set(key,subscribers);
    let worker;
    function complete(result, cacheable = true) {
      if (stopped) return;
      pending.delete(key);
      if (cacheable) cache.set(key,result);
      for (const order of subscribers) recordOrder(order,result);
      calculated++;
      if (visible && waitingTrial === key) {
        waitingTrial = null;
        displayedTrial = key;
        showSimulationResults(result,trials);
      }
      // Worker replies already yield to the UI. Keep the pool fed between scheduled chunks.
      advance();
    }
    function discardWorker() {
      if (worker) { workers.delete(worker); worker.terminate(); }
    }
    try {
      worker = idle.pop();
      const module = worker ? undefined : AuctionMath.module;
      if (!worker) { worker = new Worker("/price-simulation.js"); workers.add(worker); }
      worker.onmessage = ({data}) => {
        if (stopped) return;
        idle.push(worker);
        complete(data.error ? {error:data.error} : data.result);
      };
      worker.onerror = () => {
        if (stopped) return;
        discardWorker();
        complete({error:"Simulation interrupted"},false);
      };
      worker.postMessage({module,model,trials,volatility});
    } catch {
      discardWorker();
      setTimeout(() => complete({error:"Simulation worker unavailable"},false),0);
    }
  }
  function advance() {
    if (stopped) return;
    try {
      const start = performance.now();
      progress();
      while (!exhausted && pending.size < limit && performance.now()-start < 8) {
        const job = jobs.next();
        if (job.done) { exhausted = true; break; }
        if (!job.value) continue;
        const summaryKey = job.value.summaryKey;
        let model;
        try { model = savedModel(job.value,book); } catch (error) {
          recordOrder(summaryKey,{error:error.message}); continue;
        }
        if (publishedTrial(model,trials,volatility,snapshot,book)) continue;
        const key = trialKey(model,trials,volatility);
        if (cache.has(key)) { recordOrder(summaryKey,cache.get(key)); continue; }
        const prior = previousCache?.get(key);
        if (prior) {
          cache.set(key,prior);
          recordOrder(summaryKey,prior);
          reused++;
        } else if (pending.has(key)) {
          pending.get(key).add(summaryKey);
        } else {
          dispatch(key,model,summaryKey);
        }
      }
      if (exhausted && !pending.size) stop(true);
      else if (!exhausted && pending.size < limit) schedule();
    } catch (error) {
      closeWorkers();
      fail(error);
    }
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    const next = () => { scheduled = false; advance(); };
    if (window.requestIdleCallback) window.requestIdleCallback(next,{timeout:100});
    else setTimeout(next,0);
  }
  schedule();
  return {stop,done};
}
function warmTrials() {
  if (isTableSlice(report)) return;
  const settings = trialSettingsKey();
  if (stagedWarmup && settings !== stagedWarmup.settings) stagedWarmup.stop();
  if (!report || settings === warmingSettings) return;
  warmingSettings = settings;
  activeWarmup?.stop();
  if (typeof Worker !== "undefined" && needsCustomTrials(report)) {
    const job = activeWarmup = runTrials(report,listingBook,AuctionMath,trialCache,optimalOrders,forecastQuotes,true);
    job.done.then(completed => {
      if (activeWarmup !== job) return;
      activeWarmup = null;
      if (completed && (routePage || view() !== "market") && !$("simulation").open) render(true);
    },error => {
      if (activeWarmup === job) activeWarmup = null;
      $("connection").textContent = "Simulation preparation failed. " + error.message;
    });
  }
}
async function prepareSnapshot(next, current = () => true) {
  // Older servers without published simulations continue to use the live background worker.
  for (;;) {
    const settings = trialSettingsKey(), cache = new Map(), orders = new Map(), forecasts = new WeakMap();
    // Paint the first server snapshot immediately, even when this tab has saved overrides.
    if (!report || isTableSlice(next) || report.delivery !== next.delivery || report.focus_item !== next.focus_item || !next.simulation_defaults || typeof Worker === "undefined" || !needsCustomTrials(next))
      return {cache,orders,forecasts,settings:undefined};
    const engine = AuctionMath.fork();
    const book = indexListings(next.items);
    $("connection").textContent = "Preparing saved simulations…";
    const job = runTrials(next,book,engine,cache,orders,forecasts,false,trialCache);
    stagedWarmup = {...job,settings};
    let complete;
    try { complete = await job.done; } finally { if (stagedWarmup?.done === job.done) stagedWarmup = null; }
    if (!current()) return null;
    if (complete && settings === trialSettingsKey()) return {cache,orders,forecasts,settings};
  }
}
function showPreparedTrial(base) {
  const trials = saved.simulation?.trials ?? 5000;
  let model;
  try { model = savedModel(base,listingBook,true); } catch (error) {
    $("sim-status").textContent = error.message;
    return;
  }
  const key = trialKey(model,trials,saved.simulation?.volatility ?? 10);
  const result = publishedTrial(model,trials,saved.simulation?.volatility ?? 10) || trialCache.get(key);
  if (result) {
    showSimulationResults(result,trials);
    displayedTrial = key;
  } else {
    waitingTrial = key;
  }
}

function refreshOpenSimulation() {
  const old = simulationModel;
  if (!old) return;
  const item = listingBook.get(old.itemId);
  const base = item?.routes.find(r => routeKey(item,r) === old.routeId);
  if (!item || (!old.unitOnly && !base)) { $("simulation").close(); return; }
  if (old.unitOnly) {
    openSimulation(item.name,unitModel(item),[],item.estimate_at,true);
    return;
  }
  const route = pricedRoute(item,base);
  const c = calc(item,route);
  if (old.order) {
    const model = old.optimize ? optimizerModel(item,route,c,itemBankroll(item.id)) : craftOrderModel(item,route,c);
    openSimulation(item.name,model,[],report.generated_at,true);
  } else {
    const raw = route.forecast ? route.batchQuote ?? base : route;
    const batch = summary(item,raw,c);
    openSimulation(raw.name,batchModel(item,raw,c,batch),batch.shortages,report.generated_at,true);
  }
}
