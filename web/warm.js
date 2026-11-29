"use strict";

// The published market version owns all cached trials. Only the render thread's
// chosen inputs and the compiled module cross into the reusable calculation worker.
let trialCache = new Map(), optimalOrders = new Map(), displayedTrial;
let activeWarmup, stagedWarmup;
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
  return model.batch === 1 && model.lines === route.inputs && model.postage === 0 &&
    model.yield.returnStack == null && model.bankroll == null && model.proceeds === route.proceeds
    ? publishedResult(route.trials.batch,snapshot) : null;
}
function publishedOptimal(item, route, c, snapshot = report) {
  const d = snapshot?.simulation_defaults;
  if (!route.trials || !defaultTrials(snapshot,saved.simulation?.trials ?? 5000,saved.simulation?.volatility ?? 10) ||
      c.mail || saved.optimizer?.budget || (saved.optimizer?.limit ?? 100) !== d.limit ||
      (saved.simulation?.stockSpread ?? 10) !== d.stockSpread) return null;
  const range = saved.yieldRanges?.["recipe/" + (route.recipe_id || item.id)];
  return !range || sameYield(range,route) ? publishedResult(route.trials.optimal,snapshot) : null;
}
function orderViewKey(item, route, c) {
  return JSON.stringify([routeKey(item,route), c.mail && [c.stack,c.post,c.back,c.returns],
    saved.yieldRanges?.["recipe/" + (route.recipe_id || item.id)], saved.optimizer?.limit ?? 100,
    saved.optimizer?.budget || "", saved.simulation?.trials ?? 5000, saved.simulation?.volatility ?? 10,
    saved.simulation?.stockSpread ?? 10]);
}
function orderEstimate(item, route, c) {
  if (!isCraft(route)) return null;
  return publishedOptimal(item,route,c) || optimalOrders.get(orderViewKey(item,route,c)) ||
    (typeof Worker === "undefined" ? {error:"Simulation worker unavailable"} : null);
}
function storeOrder(key, value) {
  if (!key || optimalOrders.get(key) === value) return;
  optimalOrders.set(key,value);
  if (orderRenderTimer || view() === "market" || $("simulation").open) return;
  if (routePage) {
    const row = rows[0];
    if (!row?.r || orderViewKey(row.i,row.r,calc(row.i,row.r)) !== key) return;
  }
  orderRenderTimer = setTimeout(() => {
    orderRenderTimer = null;
    if (report && view() !== "market" && !$("simulation").open) render(true);
  }, 300);
}
function trialKey(model, trials, volatility) {
  const y = model.yield;
  // Per-item lots belong to the snapshot. Quantity, source and quote can vary by price basis.
  if (model.optimize) return JSON.stringify(["optimal",model.routeId,trials,volatility,model.limit,model.bankroll,model.stockSpread,
    y.min,y.max,model.settings.mail && [model.settings.stack,model.settings.post,model.settings.back,model.settings.returns]]);
  return JSON.stringify([model.itemId,trials,volatility,model.optimize || false,model.order || false,model.unitOnly || false,
    model.target,model.limit,model.batch,model.postage,model.proceeds,model.bankroll,model.stockSpread,
    model.settings,model.destroys,y,
    model.lines.map(l => [l.id,l.quantity,l.max_stack,l.source,l.unit_cost,l.cost,l.vendor,l.listed_units])]);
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
    if (m.optimize) {
      m.limit = saved.optimizer?.limit ?? 100;
      m.bankroll = saved.optimizer?.budget ? AuctionMath.scalar.gold_to_copper(Number(saved.optimizer.budget)) : null;
    } else m.target = saved.orderTargets?.[m.yield.key] ?? m.target;
    m.lines = resolveOrderListings(m,show,book);
  } else if (m.proceeds != null && saved.simulation?.gold) {
    m.bankroll = AuctionMath.scalar.gold_to_copper(Number(saved.simulation.gold));
  }
  return m;
}
function trialSettingsKey() {
  return JSON.stringify([saved.simulation,saved.optimizer,saved.yieldRanges,saved.orderTargets,saved.batchSize,
    ...[saved.opportunities,saved.professions].map(p => [p?.pricing || "forecast",p?.floor || "0",p?.calc || {}])]);
}
function needsCustomTrials(snapshot) {
  const d = snapshot.simulation_defaults;
  if (!d) return true;
  return !defaultTrials(snapshot,saved.simulation?.trials ?? 5000,saved.simulation?.volatility ?? 10) ||
    (saved.simulation?.stockSpread ?? 10) !== d.stockSpread || !!saved.simulation?.gold ||
    (saved.optimizer?.limit ?? 100) !== d.limit || !!saved.optimizer?.budget ||
    saved.batchSize !== 1 || Object.keys(saved.yieldRanges || {}).length > 0 || Object.keys(saved.orderTargets || {}).length > 0 ||
    [saved.opportunities,saved.professions].some(p => ["listings","percentile"].includes(p?.pricing) ||
      Object.keys(p?.calc || {}).length > 0);
}
function* trialModels(snapshot, book, engine, orders, forecasts) {
  const defaults = {calc:{}};
  const views = Array.from(new Set([saved.opportunities || defaults,saved.professions || defaults]));
  for (const item of snapshot.items) {
    if (item.estimate > 0) yield unitModel(item);
    for (const base of item.routes) {
      if ((saved.simulation?.volatility ?? 10) !== 10 || saved.yieldRanges?.["recipe/" + (base.recipe_id || item.id)])
        forecastRoute(item,base,forecasts);
      if (!isCraft(base)) continue;
      for (const p of views) {
        const c = calc(item,base,p);
        const key = orderViewKey(item,base,c);
        if (!publishedOptimal(item,base,c,snapshot) && !orders.has(key))
          yield {...optimizerModel(item,base,c,book),summaryKey:key};
        yield craftOrderModel(item,base,c,book);
        let raw = base;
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
function runTrials(snapshot, book, engine, cache, orders, forecasts, visible) {
  const jobs = trialModels(snapshot,book,engine,orders,forecasts);
  const trials = saved.simulation?.trials ?? 5000;
  const volatility = saved.simulation?.volatility ?? 10;
  let worker, stopped = false, finish, fail;
  const done = new Promise((resolve,reject) => { finish = resolve; fail = reject; });
  function stop(completed = false) {
    stopped = true;
    worker?.terminate();
    finish(completed);
  }
  function recordOrder(key, result) {
    if (visible) storeOrder(key,result);
    else if (key) orders.set(key,result);
  }
  function next() {
    if (stopped) return;
    const start = performance.now();
    do {
      const job = jobs.next();
      if (job.done) { stop(true); return; }
      const summaryKey = job.value.summaryKey;
      let model;
      try { model = savedModel(job.value,book); } catch (error) {
        recordOrder(summaryKey,{error:error.message}); continue;
      }
      if (publishedTrial(model,trials,volatility,snapshot,book)) continue;
      const key = trialKey(model,trials,volatility);
      if (cache.has(key)) { recordOrder(summaryKey,cache.get(key)); continue; }
      function complete(result) {
        if (stopped) return;
        cache.set(key,result);
        recordOrder(summaryKey,result);
        schedule();
      }
      try {
        const module = worker ? undefined : AuctionMath.module;
        worker ??= new Worker("/price-simulation.js");
        worker.onmessage = ({data}) => complete(data.error ? {error:data.error} : data.result);
        worker.onerror = () => {
          worker.terminate(); worker = null;
          complete({error:"Simulation interrupted"});
        };
        worker.postMessage({module,model,trials,volatility});
      } catch {
        worker?.terminate(); worker = null;
        complete({error:"Simulation worker unavailable"});
      }
      return;
    } while (performance.now()-start < 8);
    schedule();
  }
  function advance() {
    try { next(); } catch (error) {
      stopped = true;
      worker?.terminate();
      fail(error);
    }
  }
  function schedule() {
    if (window.requestIdleCallback) window.requestIdleCallback(advance,{timeout:150});
    else setTimeout(advance,0);
  }
  schedule();
  return {stop,done};
}
function warmTrials() {
  const settings = trialSettingsKey();
  if (stagedWarmup && settings !== stagedWarmup.settings) stagedWarmup.stop();
  if (!report || settings === warmingSettings) return;
  warmingSettings = settings;
  activeWarmup?.stop();
  if (typeof Worker !== "undefined" && needsCustomTrials(report)) {
    activeWarmup = runTrials(report,listingBook,AuctionMath,trialCache,optimalOrders,forecastQuotes,true);
    activeWarmup.done.catch(error => { $("connection").textContent = "Simulation preparation failed. " + error.message; });
  }
}
async function prepareSnapshot(next) {
  // Older servers without published simulations continue to use the live background worker.
  for (;;) {
    const settings = trialSettingsKey(), cache = new Map(), orders = new Map(), forecasts = new WeakMap();
    if (!next.simulation_defaults || typeof Worker === "undefined" || !needsCustomTrials(next))
      return {cache,orders,forecasts,settings:next.simulation_defaults ? settings : undefined};
    const engine = AuctionMath.fork();
    const book = indexListings(next.items,engine);
    $("connection").textContent = "Preparing saved simulations…";
    const job = runTrials(next,book,engine,cache,orders,forecasts,false);
    stagedWarmup = {...job,settings};
    let complete;
    try { complete = await job.done; } finally { stagedWarmup = null; }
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
    const model = old.optimize ? optimizerModel(item,route,c) : craftOrderModel(item,route,c);
    openSimulation(item.name,model,[],report.generated_at,true);
  } else {
    const raw = route.forecast ? base : route;
    const batch = summary(item,raw,c);
    openSimulation(raw.name,batchModel(item,raw,c,batch),batch.shortages,report.generated_at,true);
  }
}
