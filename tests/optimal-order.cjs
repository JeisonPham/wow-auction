const assert = require("node:assert/strict");
const {engine} = require("./wasm.cjs");

const line = {quantity:2, lots:[[1,3,10],[1,30,30]], max_stack:20};
const base = {limit:20, yield:{min:1, max:1, netPerUnit:20}, lines:[line], settings:{}};
const optimize = (changes, sigma = 0, trials = 5000, seed = 71) => engine.call("optimize", {...base, ...changes}, trials, sigma, seed);
const best = optimize({});
assert.equal(best.casts,5);
assert.equal(best.profit,70);
assert.equal(best.cost,30);
assert.equal(best.recordedSpend,30);
const mail = {limit:1, lines:[{quantity:1,vendor:10}],
  yield:{base:1,min:1,max:5,netPerUnit:100,returnStack:1}, settings:{mail:true,post:2,back:true}};
assert.equal(optimize(mail).recordedSpend,22);
assert.equal(optimize({...mail,bankroll:21}).recordedSpend,0);
assert.equal(optimize({bankroll:12}).casts,2);
assert.equal(optimize({bankroll:0}).casts,0);
assert.equal(optimize({limit:3}).feasible,3);
assert.equal(optimize({limit:100}).feasible,20);
assert.equal(optimize({yield:{min:1,max:1,netPerUnit:0}}).casts,0);
assert.equal(optimize({lines:[{...line,lots:[],vendor:6}]}).casts,20);
const variable = optimize({yield:{min:1,max:5,netPerUnit:10},settings:{mail:true,post:1}});
assert.deepEqual([variable.casts,variable.minPieces,variable.maxPieces,variable.postage],[5,5,25,1]);
assert.ok(Math.abs(variable.pieces - 15) < 0.15);
assert.throws(()=>optimize({yield:{min:1,max:2,netPerUnit:null}}),/sale value/);
assert.throws(()=>optimize({limit:0}),/Maximum crafts/);

// Independent exhaustive oracle: enumerate every combination of small mixed stacks,
// including overbuy, partial vendor top-up, budget and postage.
let seed=7;
const pick=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
for(let fixture=0;fixture<90;fixture++){
  const lots=Array.from({length:3},()=>[1+pick(5),1+pick(12),1+pick(3)]);
  const vendor=fixture%3===0 ? 1+pick(6) : null;
  const quantity=1+pick(3), limit=1+pick(9), budget=pick(55);
  const sale=1+pick(14);
  let profit=0, casts=0;
  for(let n=1;n<=limit;n++){
    let cheapest=Infinity;
    for(let i=0;i<=lots[0][2];i++) for(let j=0;j<=lots[1][2];j++) for(let k=0;k<=lots[2][2];k++){
      const counts=[i,j,k];
      const missing=Math.max(0,quantity*n-counts.reduce((v,c,h)=>v+c*lots[h][0],0));
      if(missing && vendor===null)continue;
      cheapest=Math.min(cheapest, counts.reduce((v,c,h)=>v+c*lots[h][1],0)+missing*(vendor||0));
    }
    const cost=cheapest+Math.ceil(quantity*n/3);
    if(cost<=budget && sale*n-cost>profit){profit=sale*n-cost;casts=n}
  }
  const result=optimize({limit,bankroll:budget,lines:[{lots,vendor,quantity,max_stack:3}],settings:{mail:true,post:1},yield:{min:1,max:1,netPerUnit:sale}});
  assert.deepEqual([result.casts,result.profit],[casts,profit],JSON.stringify({lots,vendor,quantity,limit,budget,sale}));
}
console.log("Wasm craft optimizer matches exhaustive purchases, limits, variable output, postage and zero-profit decisions.");

// At the quoted stock the best order is ten. Across uncertain markets a smaller
// committed order makes more gold. Skipped orders earn zero, with no partial purchases.
const scarce = {limit:15, stockSpread:50, lines:[{id:1, quantity:1, lots:[[1,10,10]]}],
  yield:{min:1,max:1,netPerUnit:20}};
const committed = optimize(scarce);
assert.equal(optimize({...scarce, stockSpread:0}).casts,10);
assert.ok(committed.casts < 10 && committed.casts > 4);
assert.ok(committed.fillPercent < 100 && committed.fillPercent > 50);
assert.equal(committed.winPercent,committed.fillPercent);
assert.equal(committed.p5,0);
assert.ok(Math.abs(committed.profit - committed.casts * 10 * committed.fillPercent / 100) < 1e-8);
assert.deepEqual(committed,optimize(scarce));
const order = {limit:1, lines:[{id:1,quantity:1, vendor:90,lots:[]}],
  yield:{min:1,max:1,base:1,netPerUnit:100,marketSale:true,saleItems:[{id:2,quantity:1,unit_cost:125}]}};
const volatile = optimize(order,40);
assert.equal(volatile.casts,1);
assert.ok(volatile.p5 < 0 && volatile.p95 > 0 && volatile.winPercent < 80);
assert.equal(volatile.fillPercent,100);
assert.equal(volatile.cost,90);
assert.ok(Math.abs(volatile.profit - (volatile.out-volatile.cost)) < 1e-8);
assert.deepEqual(volatile,optimize(order,40));
assert.notEqual(volatile.profit,optimize(order,40,5000,72).profit);
const historical = spread_pct => ({...order,yield:{...order.yield,
  saleItems:[{...order.yield.saleItems[0],spread_pct}]}});
assert.equal(optimize(historical(0),10).profitStd,0);
const broad = optimize(historical(55),10);
assert.ok(broad.profitStd > optimize(historical(10),10).profitStd * 2);
assert.ok(Math.abs(broad.out - 100) < 3,"volatile calibrated sale stays centered");
assert.equal(optimize(historical(55),0).profitStd,0);
const vendor = optimize({...order,yield:{...order.yield,marketSale:false}},40);
assert.equal(vendor.low,10); assert.equal(vendor.high,10);
const repriced = optimize({...order,yield:{...order.yield, refreshSale:true, netPerUnit:null}});
assert.equal(repriced.profit,10); // 125c less auction deductions, floored to 100c.
const capped = optimize({...order, bankroll:90, lines:[{id:1,quantity:1,lots:[[1,88,5]]}]},30);
assert.ok(capped.cost<=90 && capped.fillPercent<100 && capped.fillPercent>0);
assert.ok(capped.winPercent<capped.fillPercent); // Occasional filled orders lose gold.
const zero = optimize({...order,bankroll:5},40);
assert.equal(zero.casts,0); assert.equal(zero.profit,0);
assert.throws(()=>optimize({},-1),/deviation/); assert.throws(()=>optimize({},10,5),/trials/);
assert.throws(()=>optimize({stockSpread:105}),/stock deviation/);
console.log("Monte Carlo craft sizes include sampled auction sales, yield, missed fills, budgets, losses and repeatable seeds.");

const tightBudget = {limit:15,bankroll:100,lines:[{id:1,quantity:1,lots:[[1,10,30]]}],
  yield:{min:1,max:1,netPerUnit:20}};
assert.equal(optimize(tightBudget).casts,10);
assert.equal(optimize(tightBudget,20).casts,9); // Price uncertainty alone changes the decision.

// A 36-second cast earning 10g looks like 1,000 g/h if stock is unlimited.
const oneCraft = {limit:100, yield:{base:1,min:1,max:1,netPerUnit:100010,
  timing:{elapsed_seconds:36,repeat_seconds:36}}, lines:[{quantity:1,lots:[[1,10,1]]}]};
const single = optimize(oneCraft);
assert.deepEqual([single.casts,single.profit,single.hourlyMean,single.hourlyStd],[1,100000,10,0]);
const expensiveTail = optimize({...oneCraft,lines:[{quantity:1,lots:[[1,10,1],[1,200000,99]]}]});
assert.deepEqual([expensiveTail.observedCap,expensiveTail.casts,expensiveTail.hourlyMean],[100,1,10]);
assert.equal(optimize({...oneCraft,bankroll:5},90).casts,0);
const thin = optimize({...oneCraft,stockSpread:100});
const p = thin.fillPercent / 100;
assert.equal(thin.casts,1);
assert.ok(p>0 && p<1);
assert.ok(Math.abs(thin.hourlyMean - 10*p)<1e-9);
assert.ok(Math.abs(thin.hourlyStd - 10*Math.sqrt(p*(1-p)))<1e-9);
assert.ok(Math.abs(thin.profitStd / 10000 - thin.hourlyStd)<1e-9);
const slow = optimize({...oneCraft,yield:{...oneCraft.yield,timing:{elapsed_seconds:36,repeat_seconds:7200}}});
assert.equal(slow.hourlyMean,5);
assert.equal(optimize({...oneCraft,yield:{...oneCraft.yield,timing:{elapsed_seconds:0,repeat_seconds:0}}}).hourlyMean,10);
assert.equal(best.hourlyMean,null);
assert.equal(zero.hourlyMean,0);
assert.equal(zero.hourlyStd,0);

// A live output listing spike cannot change the order distribution at a fixed historical price.
const saleOrder = {limit:1, lines:[], yield:{...oneCraft.yield,marketSale:true,refreshSale:true,
  saleItems:[{id:9,quantity:1,unit_cost:200000}]}};
const baseline = optimize(saleOrder);
assert.deepEqual([baseline.profit,baseline.hourlyMean,baseline.hourlyStd],[161500,16.15,0]);
const simulated = optimize(saleOrder,10);
assert.ok(simulated.hourlyStd>0);
const withListing = (unit_cost,ask=10000000) => ({...saleOrder,yield:{...saleOrder.yield,
  saleItems:[{id:9,quantity:1,unit_cost,lots:[[1,ask,100]]}]}});
assert.deepEqual(optimize(withListing(200000,100000),10),simulated);
assert.deepEqual(optimize(withListing(200000,10000000),10),simulated);
assert.throws(()=>optimize(withListing(null)),/three completed hourly observations/);
// Variable final disenchant time changes hourly return even when sale and reagent prices are fixed.
const de = optimize({...oneCraft,yield:{base:1,min:1,max:2,netPerUnit:100000,
  timing:{elapsed_seconds:3600,repeat_seconds:5400,cooldown_span:5400,end_de_seconds:3600}}});
assert.equal(de.casts,1);
assert.ok(de.hourlyMean>8 && de.hourlyMean<8.6 && de.hourlyStd>1.5 && de.hourlyStd<1.8);
console.log("Optimal-order return respects observed stock, price tiers, budget, cooldowns and skipped trials. Mean and population SD verified.");
