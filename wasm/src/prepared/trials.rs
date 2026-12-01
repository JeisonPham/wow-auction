//! Default simulations are part of the published market version. A key includes the
//! operation, seed and actual model inputs, so unaffected results survive a new scan.
use super::*;
use std::sync::{Arc, Mutex};
use std::thread;

const TRIALS: u64 = 5000;
const DEVIATION: u64 = 10;
const STOCK_DEVIATION: u64 = 10;
const CRAFT_LIMIT: u64 = 100;

#[derive(Default)]
pub struct TrialCache {
    slots: HashMap<Arc<[u8]>, usize>,
    results: Vec<V>,
}

#[derive(Clone, Copy)]
enum Operation {
    Simulate,
    Optimize,
    Unavailable,
}

struct Build<'a> {
    previous: &'a mut TrialCache,
    next: TrialCache,
    pending: Vec<(usize, Operation, Arc<[u8]>)>,
}

impl Build<'_> {
    fn add(&mut self, op: Operation, model: V, seed: u64) -> usize {
        let args = V::Array(vec![model, TRIALS.into(), DEVIATION.into(), seed.into()]);
        let mut key = vec![op as u8];
        serde_json::to_writer(&mut key, &args).expect("serializable trial model");
        if let Some(&index) = self.next.slots.get(key.as_slice()) {
            return index;
        }
        let index = self.next.results.len();
        let key: Arc<[u8]> = key.into();
        let result = if let Some(old) = self.previous.slots.get(&key) {
            self.previous.results[*old].take()
        } else {
            self.pending.push((index, op, Arc::clone(&key)));
            V::Null
        };
        self.next.results.push(result);
        self.next.slots.insert(key, index);
        index
    }

    fn batch(&mut self, mut model: V, seed: u64) -> usize {
        if rows(&model["lines"])
            .iter()
            .all(|l| l["cost"].is_number() && l["unit_cost"].is_number())
        {
            // A new scan with identical costs should not rerun 5,000 trials for a new timestamp.
            for line in model["lines"].as_array_mut().into_iter().flatten() {
                let object = line.as_object_mut().unwrap();
                object.remove("quote_at");
                object.remove("quote_source");
            }
            self.add(Operation::Simulate, model, seed)
        } else {
            self.unavailable("A price is needed for every reagent in this batch.")
        }
    }

    fn unavailable(&mut self, message: impl Into<String>) -> usize {
        self.add(Operation::Unavailable, V::String(message.into()), 0)
    }

    fn calculate(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let workers = thread::available_parallelism()
            .map_or(1, usize::from)
            .min(4)
            .min(self.pending.len());
        let queue = Mutex::new(self.pending.drain(..));
        thread::scope(|scope| {
            let mut handles = Vec::new();
            for _ in 0..workers {
                handles.push(scope.spawn(|| {
                    let mut completed = Vec::new();
                    loop {
                        let job = queue.lock().unwrap().next();
                        let Some((index, op, key)) = job else { break };
                        let args: V =
                            serde_json::from_slice(&key[1..]).expect("serialized trial model");
                        let result = match op {
                            Operation::Simulate => simulation::simulate(&args, false),
                            Operation::Optimize => optimize::optimize(&args),
                            Operation::Unavailable => Err(args[0].as_str().unwrap().to_owned()),
                        };
                        completed
                            .push((index, result.unwrap_or_else(|error| json!({"error":error}))));
                    }
                    completed
                }));
            }
            for handle in handles {
                for (index, result) in handle.join().expect("trial worker") {
                    self.next.results[index] = result;
                }
            }
        });
    }
}

fn order_lines(route: &V, items: &HashMap<u64, V>, fresh_only: bool) -> Result<Vec<V>> {
    let mut lines = Vec::new();
    let mut missing = Vec::new();
    let mut bound = Vec::new();
    for line in rows(&route["inputs"]) {
        let entry = items.get(&uint(&line["id"])).unwrap_or(&V::Null);
        let is_bound = line["source"] == "bound" || entry["auctionable"] == false;
        let vendor = entry["vendor_buy"].as_f64().or_else(|| {
            if line["source"] == "vendor" {
                line["unit_cost"].as_f64()
            } else {
                None
            }
        });
        let book = if is_bound || (fresh_only && entry["listing_snapshot"]["stale"] == true) {
            &V::Null
        } else {
            &entry["listing_snapshot"]
        };
        let lots = rows(&book["lots"]);
        if vendor.is_none() && (book.is_null() || (uint(&book["available"]) > 0 && lots.is_empty()))
        {
            let name = line["name"].as_str().unwrap_or("item");
            if is_bound {
                bound.push(name);
            } else {
                missing.push(name);
            }
        }
        lines.push(json!({"id":line["id"],"quantity":line["quantity"],
            "max_stack":line["max_stack"].as_u64().unwrap_or(20),"vendor":vendor,"lots":lots}));
    }
    let mut issues = Vec::new();
    if !missing.is_empty() {
        let basis = if fresh_only { "Fresh" } else { "Recorded" };
        issues.push(format!("{basis} stack prices needed for {}. Upload an auction scan or refresh Blizzard listings.",missing.join(", ")));
    }
    if !bound.is_empty() {
        issues.push(format!(
            "This plan requires bound reagents with no purchase source: {}.",
            bound.join(", ")
        ));
    }
    if issues.is_empty() {
        Ok(lines)
    } else {
        Err(issues.join(" "))
    }
}

impl TrialCache {
    pub fn update(&mut self, report: &mut V) {
        let mut build = Build {
            previous: self,
            next: Self::default(),
            pending: Vec::new(),
        };
        let cutoff = uint(&report["prepared_at"])
            .saturating_sub(report["depth_max_age"].as_u64().unwrap_or(21600));
        let mut purchase_book =
            market::purchase_book(&report["items"], true).expect("validated listings");
        let items = report["items"].as_array_mut().expect("dashboard items");
        let books = items
            .iter()
            .map(|i| {
                (
                    uint(&i["id"]),
                    json!({"auctionable":i["auctionable"],
            "vendor_buy":i["vendor_buy"],"listing_snapshot":i["listing_snapshot"]}),
                )
            })
            .collect();
        for item in items {
            let id = uint(&item["id"]);
            if item["estimate"].as_f64().is_some_and(|p| p > 0.) {
                item["unit_trial"] = json!(build.add(Operation::Simulate,json!({"unitOnly":true,"batch":1,
                    "lines":[{"id":id,"source":"estimate","quantity":1,"unit_cost":item["estimate"]}]}),id));
            }
            let sale_average = item["sale_average"].clone();
            for r in item["routes"].as_array_mut().into_iter().flatten() {
                let craft = r["kind"].as_str().is_some_and(|s| s.starts_with("craft"));
                let inputs = purchase_book.forecast_inputs(&r["inputs"], 1, cutoff, craft);
                r.as_object_mut().unwrap().remove("forecast_inputs");
                if inputs != r["inputs"] {
                    r["forecast_inputs"] = inputs;
                }
                if !craft {
                    continue;
                }
                let mut batch = batch_model(id, &sale_average, r);
                let mut y = batch["yield"].clone();
                let batch_slot = build.batch(batch.clone(), id);
                let forecast_slot = if let Some(lines) = r.get("forecast_inputs") {
                    batch["lines"] = lines.clone();
                    build.batch(batch, id)
                } else {
                    batch_slot
                };
                let (order, optimal) = match order_lines(r, &books, false) {
                    Ok(lines) => {
                        let order = build.add(Operation::Simulate,json!({"order":true,"target":uint(&y["base"]).min(10000),
                            "stockSpread":STOCK_DEVIATION,"yield":{"base":y["base"],"min":y["min"],"max":y["max"]},"lines":lines}),id);
                        y["refreshSale"] = y["marketSale"].clone();
                        // The target-cost dialog can inspect an old book. Recommended
                        // orders can only spend on current stock or fixed-price vendors.
                        let fresh = if lines.iter().any(|l| {
                            books
                                .get(&uint(&l["id"]))
                                .is_some_and(|i| i["listing_snapshot"]["stale"] == true)
                        }) {
                            order_lines(r, &books, true)
                        } else {
                            Ok(lines)
                        };
                        let optimal = match fresh {
                            Ok(lines) => build.add(
                                Operation::Optimize,
                                json!({"limit":CRAFT_LIMIT,"stockSpread":STOCK_DEVIATION,
                            "yield":y,"lines":lines}),
                                id,
                            ),
                            Err(reason) => build.unavailable(reason),
                        };
                        (order, optimal)
                    }
                    Err(error) => {
                        let slot = build.unavailable(error);
                        (slot, slot)
                    }
                };
                r["trials"] = json!({"batch":batch_slot,"forecast_batch":forecast_slot,"order":order,"optimal":optimal});
            }
        }
        build.calculate();
        report["simulation_defaults"] = json!({"trials":TRIALS,"volatility":DEVIATION,"stockSpread":STOCK_DEVIATION,"limit":CRAFT_LIMIT});
        report["trial_results"] = json!(build.next.results);
        *self = build.next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reagent_forecast_prices_available_stacks_in_the_published_report() {
        // 10 units at 30s, followed by 90 at 1g. The checked mean is 93s.
        let route = json!({"kind":"craft","quantity":1,"proceeds":100000,"inputs":[
            {"id":1,"quantity":2,"source":"checked","cost":18600,"unit_cost":9300}]});
        let mut report = json!({"prepared_at":2000,"depth_max_age":900,"items":[
            {"id":1,"estimate":9300,"estimate_at":1900,"estimate_stale":false,"routes":[],
             "listing_snapshot":{"source":"In-game item check","observed_at":1900,"available":100,"lots":[[1,3000,10],[1,10000,90]]}},
            {"id":2,"routes":[route]}]});
        let mut cache = TrialCache::default();
        cache.update(&mut report);
        dashboard(&mut report, json!({"items":{}}));
        let craft = &report["items"][1]["routes"][0];
        assert_eq!(craft["forecast_inputs"][0]["purchase_budget"], 6000.);
        assert_eq!(
            craft["forecast_inputs"][0]["quote_source"],
            "In-game item check"
        );
        assert_eq!(craft["inputs"][0]["cost"], 18600);
        assert!((craft["screening"]["cost"].as_f64().unwrap() - 6000.).abs() < 100.);
        let result = &report["trial_results"][uint(&craft["trials"]["forecast_batch"]) as usize];
        assert!((result["average"].as_f64().unwrap() - 6000.).abs() < 100.);
    }

    #[test]
    fn reuse_and_reprice_routes_from_the_same_market_generation() {
        let auction = json!({"kind":"craft_auction","quantity":1,"net_unit_value":80.75,"proceeds":80,
            "inputs":[{"id":1,"name":"Ore","quantity":1,"source":"checked","unit_cost":10,"cost":10}]});
        let vendor = json!({"kind":"craft","quantity":1,"net_unit_value":30,"proceeds":30,"inputs":auction["inputs"]});
        let mut input = json!({"items":[
            {"id":1,"estimate":10,"listing_snapshot":{"available":2,"lots":[[1,10,2]]},"routes":[]},
            {"id":2,"sale_average":{"unit":100,"hours":9},"routes":[vendor,auction]},
        ]});
        let mut cache = TrialCache::default();
        let mut first = input.clone();
        cache.update(&mut first);
        let stored = |report: &V, route: usize, kind: &str| {
            let index = report["items"][1]["routes"][route]["trials"][kind]
                .as_u64()
                .unwrap() as usize;
            report["trial_results"][index].clone()
        };
        assert_eq!(
            first["items"][1]["routes"][0]["trials"]["order"],
            first["items"][1]["routes"][1]["trials"]["order"]
        );
        assert_eq!(stored(&first, 1, "optimal")["observedCap"], 2);
        assert_eq!(stored(&first, 0, "order")["current"], 10.0);
        let mut repeated = input.clone();
        cache.update(&mut repeated);
        assert_eq!(first, repeated);
        let mut stale = input.clone();
        stale["items"][0]["listing_snapshot"]["stale"] = true.into();
        cache.update(&mut stale);
        assert!(stored(&stale, 1, "optimal")["error"]
            .as_str()
            .unwrap()
            .contains("Fresh stack prices needed for Ore"));
        assert_eq!(stored(&stale, 1, "order")["current"], 10.);
        stale["items"][0]["vendor_buy"] = 22.into();
        cache.update(&mut stale);
        assert_eq!(stored(&stale, 0, "optimal")["recordedSpend"], 2200.);
        let mut recalibrated = input.clone();
        recalibrated["items"][1]["sale_average"]["spread_pct"] = json!(65.);
        cache.update(&mut recalibrated);
        assert_ne!(
            stored(&recalibrated, 1, "optimal"),
            stored(&first, 1, "optimal")
        );
        assert_ne!(
            stored(&recalibrated, 1, "batch"),
            stored(&first, 1, "batch")
        );
        assert_eq!(
            stored(&recalibrated, 0, "optimal"),
            stored(&first, 0, "optimal")
        );
        input["items"][0]["listing_snapshot"] = json!({"available":0,"lots":[]});
        let mut empty = input.clone();
        cache.update(&mut empty);
        assert_eq!(stored(&empty, 1, "optimal")["casts"], 0);
        assert_eq!(stored(&empty, 1, "order")["filled"], 0);
        assert_eq!(stored(&empty, 0, "batch"), stored(&first, 0, "batch"));
        assert_eq!(empty["trial_results"][0], first["trial_results"][0]);
        input["items"][0]["listing_snapshot"] = V::Null;
        cache.update(&mut input);
        assert!(stored(&input, 0, "optimal")["error"]
            .as_str()
            .unwrap()
            .contains("Recorded stack prices"));
    }
}
