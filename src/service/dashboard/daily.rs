//! Compare closed PST days using the same items and direct craft exits on both sides.
use auction_calculations::{pst_day, pst_midnight};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::hash::{DefaultHasher, Hash, Hasher};

#[cfg(test)]
const DAY: u64 = 86400;
const DAYS: usize = 27; // The oldest day in the rolling 28-day hourly archive can be partial.
fn rows(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable_by(f64::total_cmp);
    Some((values[(values.len() - 1) / 2] + values[values.len() / 2]) / 2.)
}

#[derive(Default)]
struct Samples {
    price: Vec<f64>,
    stock: Vec<f64>,
    stock_hours: u32,
}

#[derive(Clone, Copy, Default)]
struct Quote {
    price: Option<f64>,
    stock: Option<f64>,
}

struct Route<'a> {
    item: u64,
    recipe: &'a str,
    name: &'a str,
    exit: &'a str,
    inputs: Vec<(u64, u64)>,
    outputs: Vec<(u64, f64)>,
}

fn routes(items: &[Value]) -> Vec<Route<'_>> {
    let mut result = Vec::new();
    for item in items {
        for route in rows(&item["routes"]) {
            if !rows(&route["stages"]).is_empty() {
                continue;
            }
            let exit = route["kind"].as_str().unwrap_or("");
            let outputs = match exit {
                "craft_auction" => vec![(
                    item["id"].as_u64().unwrap(),
                    route["quantity"].as_f64().unwrap_or(0.),
                )],
                "craft_disenchant" => rows(&route["outputs"])
                    .iter()
                    .filter_map(|m| Some((m["id"].as_u64()?, m["quantity"].as_f64()?)))
                    .collect(),
                _ => continue,
            };
            let inputs: Vec<_> = rows(&route["inputs"])
                .iter()
                .filter_map(|m| Some((m["id"].as_u64()?, m["quantity"].as_u64()?)))
                .collect();
            if !inputs.is_empty() && !outputs.is_empty() {
                result.push(Route {
                    item: item["id"].as_u64().unwrap(),
                    recipe: route["recipe_id"].as_str().unwrap_or(""),
                    name: route["name"].as_str().unwrap_or("Craft"),
                    exit,
                    inputs,
                    outputs,
                });
            }
        }
    }
    result
}

// Historical ladders retain cumulative units and unit buyouts, but can merge stacks of
// equal unit price. This models purchasing by the unit. The live optimizer prices whole stacks.
fn buy(
    row: &Value,
    ladder: &[Value],
    unit: Option<f64>,
    need: u64,
    vendor: Option<f64>,
) -> Option<f64> {
    let mut remaining = need;
    let mut spent = 0.;
    let mut previous = 0;
    for level in ladder {
        let cumulative = level[0].as_u64()?;
        let ask = level[1].as_f64()? / level[2].as_f64()?;
        if vendor.is_some_and(|v| v <= ask) {
            break;
        }
        let take = remaining.min(cumulative - previous);
        spent += take as f64 * ask;
        remaining -= take;
        if remaining == 0 {
            return Some(spent.ceil());
        }
        previous = cumulative;
    }
    if ladder.is_empty() {
        if let Some(ask) = unit.filter(|p| vendor.is_none_or(|v| *p < v)) {
            let take = remaining.min(row[2].as_u64().unwrap_or(remaining));
            spent += take as f64 * ask;
            remaining -= take;
        }
    }
    if remaining == 0 {
        Some(spent.ceil())
    } else {
        vendor.map(|v| (spent + remaining as f64 * v).ceil())
    }
}

#[derive(Clone, Copy)]
struct Margin {
    proceeds: f64,
    cost: f64,
}
impl Margin {
    fn profit(self) -> f64 {
        self.proceeds - self.cost
    }
}

#[derive(Default)]
struct Day {
    quotes: HashMap<u64, Quote>,
    costs: HashMap<(u64, u64), f64>,
    margins: Vec<Option<Margin>>,
    hours: u32,
}

fn comparison(now: &Day, old: &Day, routes: &[Route<'_>]) -> Value {
    let mut prices = Vec::new();
    let (mut rising, mut falling) = (0, 0);
    let (mut stock, mut old_stock, mut stocked) = (0., 0., 0);
    for (id, quote) in &now.quotes {
        let Some(before) = old.quotes.get(id) else {
            continue;
        };
        if let Some((a, b)) = quote.price.zip(before.price) {
            prices.push(100. * (a / b - 1.));
            rising += u32::from(a > b);
            falling += u32::from(a < b);
        }
        if let Some((a, b)) = quote
            .stock
            .zip(before.stock)
            .filter(|(a, b)| *a > 0. || *b > 0.)
        {
            stock += a;
            old_stock += b;
            stocked += 1;
        }
    }
    let (mut wins, mut prior_wins, mut matched) = (0, 0, 0);
    let (mut proceeds, mut costs) = (0., 0.);
    let mut largest = None;
    for (index, (a, b)) in now.margins.iter().zip(&old.margins).enumerate() {
        let Some((a, b)) = a.zip(*b) else { continue };
        matched += 1;
        wins += u32::from(a.profit() > 0.);
        prior_wins += u32::from(b.profit() > 0.);
        proceeds += a.proceeds - b.proceeds;
        costs += a.cost - b.cost;
        let loss = b.profit() - a.profit();
        if loss > 0. && largest.is_none_or(|(n, _, _, _)| loss > n) {
            largest = Some((loss, index, a, b));
        }
    }
    let largest_decline = largest.map(|(_, index, current, previous)| {
        let route = &routes[index];
        json!({
            "name": route.name, "exit": route.exit, "item": route.item, "recipe": route.recipe,
            "before": previous.profit(), "after": current.profit()
        })
    });
    json!({
        "prior_hours": old.hours.count_ones(),
        "items": prices.len(), "rising": rising, "falling": falling,
        "price_pct": median(&mut prices),
        "stock_items": stocked,
        "stock_pct": (old_stock > 0.).then(|| 100. * (stock / old_stock - 1.)),
        "routes": matched, "profitable": wins, "prior_profitable": prior_wins,
        "proceeds_change": (matched > 0).then(|| proceeds / matched as f64),
        "cost_change": (matched > 0).then(|| costs / matched as f64),
        "largest_decline": largest_decline
    })
}

#[derive(Default)]
pub(super) struct Cache {
    key: Option<u64>,
    editions: Value,
}

impl Cache {
    pub fn report(&mut self, report: &Value, archive: &Value) -> Value {
        let items = rows(&report["items"]);
        let routes = routes(items);
        let mut key = DefaultHasher::new();
        pst_day(report["prepared_at"].as_u64().unwrap_or(0)).hash(&mut key);
        archive["closed_edits"].hash(&mut key);
        for item in items {
            (&item["id"], &item["auctionable"], &item["vendor_buy"]).hash(&mut key);
        }
        for r in &routes {
            (r.item, r.recipe, r.name, r.exit, &r.inputs).hash(&mut key);
            for (id, qty) in &r.outputs {
                (id, qty.to_bits()).hash(&mut key);
            }
        }
        let key = key.finish();
        if self.key != Some(key) {
            self.editions = build(report, archive, &routes);
            self.key = Some(key);
        }
        self.editions.clone()
    }
}

fn build(report: &Value, archive: &Value, routes: &[Route<'_>]) -> Value {
    let today = pst_day(report["prepared_at"].as_u64().unwrap_or(0));
    if today < DAYS as i64 {
        return json!([]);
    }
    let first = today - DAYS as i64;
    let day_of = |t: u64| {
        let index = pst_day(t) - first;
        (0..DAYS as i64).contains(&index).then_some(index as usize)
    };
    let items = rows(&report["items"]);
    let mut needs: HashMap<u64, BTreeSet<u64>> = HashMap::new();
    for route in routes {
        for &(id, qty) in &route.inputs {
            needs.entry(id).or_default().insert(qty);
        }
    }
    let mut days: Vec<Day> = (0..DAYS).map(|_| Day::default()).collect();
    let mut coverage = [0u32; DAYS];
    for t in rows(&archive["coverage"]).iter().filter_map(Value::as_u64) {
        if let Some(d) = day_of(t) {
            coverage[d] |= 1 << (t / 3600 % 24);
        }
    }
    for item in items {
        let id = item["id"].as_u64().unwrap();
        let key = id.to_string();
        let history = rows(&archive["items"][&key]);
        let books = &archive["level_books"][&key];
        let vendor = item["vendor_buy"].as_f64();
        if history.is_empty() && vendor.is_none() {
            continue;
        }
        let mut samples: [Samples; DAYS] = Default::default();
        let mut baskets: Vec<_> = needs
            .get(&id)
            .into_iter()
            .flatten()
            .map(|&q| (q, <[Vec<f64>; DAYS]>::default()))
            .collect();
        for row in history {
            let t = row[0].as_u64().unwrap();
            let Some(d) = day_of(t) else { continue };
            let hour = 1 << (t / 3600 % 24);
            let s = &mut samples[d];
            let price = row
                .get(7)
                .unwrap_or(&row[1])
                .as_f64()
                .filter(|p| *p > 0. && row[1].is_number() && row[2].as_u64() != Some(0));
            if let Some(p) = price {
                s.price.push(p);
                days[d].hours |= hour;
            }
            if let Some(n) = row[2].as_f64() {
                s.stock.push(n);
                s.stock_hours |= hour;
                days[d].hours |= hour;
            }
            let ladder = row[4]
                .as_u64()
                .and_then(|n| books.get(n as usize))
                .map_or(&[][..], rows);
            if item["auctionable"] != false {
                for (q, values) in &mut baskets {
                    if let Some(cost) = buy(row, ladder, price, *q, vendor) {
                        values[d].push(cost);
                    }
                }
            }
        }
        for (d, s) in samples.iter_mut().enumerate() {
            // Full-scan omissions are known zero stock; missing targeted observations are unknown.
            let zeros = (coverage[d] & !s.stock_hours).count_ones() as usize;
            s.stock.resize(s.stock.len() + zeros, 0.);
            let quote = Quote {
                price: median(&mut s.price),
                stock: median(&mut s.stock),
            };
            if quote.price.is_some() || quote.stock.is_some() {
                days[d].quotes.insert(id, quote);
            }
            for (q, values) in &mut baskets {
                let fixed = vendor.map(|p| p * *q as f64);
                if let Some(p) = fixed {
                    let count = values[d].len() + zeros;
                    values[d].resize(count, p);
                }
                if let Some(cost) = median(&mut values[d]).or(fixed) {
                    days[d].costs.insert((id, *q), cost);
                }
            }
        }
    }
    for (d, day) in days.iter_mut().enumerate() {
        day.hours |= coverage[d];
        day.margins = routes
            .iter()
            .map(|route| {
                let cost = route
                    .inputs
                    .iter()
                    .map(|key| day.costs.get(key).copied())
                    .sum::<Option<f64>>()?;
                let gross = route
                    .outputs
                    .iter()
                    .map(|(id, q)| Some(day.quotes.get(id)?.price? * q))
                    .sum::<Option<f64>>()?;
                Some(Margin {
                    cost,
                    proceeds: (gross * 323. / 400.).floor(),
                })
            })
            .collect();
    }
    (DAYS - 7..DAYS)
        .rev()
        .map(|index| {
            let day = &days[index];
            let mut comparisons = serde_json::Map::new();
            for gap in [1, 7, 21] {
                if let Some(previous) = index.checked_sub(gap) {
                    comparisons.insert(gap.to_string(), comparison(day, &days[previous], routes));
                }
            }
            json!({
                "date": pst_midnight(first + index as i64),
                "hours": day.hours.count_ones(),
                "items": day.quotes.values().filter(|q| q.price.is_some()).count(),
                "routes": day.margins.iter().flatten().count(),
                "profitable": day.margins.iter().flatten().filter(|m| m.profit() > 0.).count(),
                "comparisons": comparisons
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closes_the_edition_at_midnight_pst() {
        let midnight = 100 * DAY + 8 * 3600;
        let mut report = json!({"prepared_at":midnight-1,"items":[]});
        let archive = json!({"coverage":[midnight-3600,midnight]});
        let mut cache = Cache::default();
        let last = &cache.report(&report, &archive)[0];
        assert_eq!(last["date"], midnight - 2 * DAY);
        assert_eq!(last["hours"], 0);
        report["prepared_at"] = json!(midnight);
        let last = &cache.report(&report, &archive)[0];
        assert_eq!(last["date"], midnight - DAY);
        assert_eq!(last["hours"], 1);
    }

    #[test]
    fn prices_matched_routes_and_separates_supply_costs_and_proceeds() {
        let today = 100 * DAY + 8 * 3600;
        let recent = today - DAY;
        let before = recent - 21 * DAY;
        let route = json!({"kind":"craft_auction","name":"Wand","quantity":1,"inputs":[{"id":1,"quantity":2}]});
        let mut chain = route.clone();
        chain["stages"] = json!([{}]);
        let report = json!({"prepared_at":today,"items":[{"id":1,"vendor_buy":30},{"id":2,"routes":[route,chain,
            {"kind":"craft_disenchant","name":"Wand","quantity":1,"inputs":[{"id":1,"quantity":2}],"outputs":[{"id":3,"quantity":0.5}]}]},
            {"id":3},{"id":4}]});
        let mut a = json!({"closed_edits":[[1,1]],"coverage":[],
            "level_books":{"1":[[[2,10,1]],[[1,10,1],[2,100,1]]]},
            "items":{"1":[[before,10,2,2,0],[recent,55,2,2,1,0,5,10]],
            "2":[[before,100,10],[recent,200,20,null,null,0,5,80],[today,5000,5000]],
            "3":[[before,200,null],[recent,160,null]],"4":[[recent,5000,null]]}});
        let mut cache = Cache::default();
        let editions = cache.report(&report, &a);
        let day = &editions[0];
        assert_eq!(day["date"], recent);
        assert_eq!(day["items"], 4);
        assert_eq!(day["hours"], 1);
        let c = &day["comparisons"]["21"];
        assert_eq!(c["items"], 3);
        assert!((c["price_pct"].as_f64().unwrap() + 20.).abs() < 1e-9);
        assert_eq!(c["stock_items"], 2); // Feed-only dust has no stock observation.
        assert!((c["stock_pct"].as_f64().unwrap() - 100. * 10. / 12.).abs() < 1e-9);
        assert_eq!(c["routes"], 2); // The alternate chained path is excluded.
        assert_eq!(c["proceeds_change"], -16.);
        assert_eq!(c["cost_change"], 20.); // One at 10 plus a vendor top-up at 30.
        assert_eq!(c["largest_decline"]["before"], 60.);
        assert_eq!(c["largest_decline"]["after"], 24.);
        assert_eq!(day["comparisons"]["1"]["price_pct"], Value::Null);
        assert_eq!(editions.as_array().unwrap().len(), 7);
        a["items"]["2"][1][7] = json!(10);
        a["closed_edits"][0][1] = json!(2);
        assert_eq!(
            cache.report(&report, &a)[0]["comparisons"]["21"]["profitable"],
            1
        );
        let mut tomorrow = report;
        tomorrow["prepared_at"] = json!(today + DAY);
        assert_eq!(cache.report(&tomorrow, &a)[0]["items"], 1);
    }

    #[test]
    fn full_scan_omissions_are_zero_and_unobserved_days_have_no_comparison() {
        let today = 100 * DAY + 8 * 3600;
        let recent = today - DAY;
        let before = recent - DAY;
        let report = json!({"prepared_at":today,"items":[{"id":1},{"id":2}]});
        let a = json!({"coverage":[recent],"items":{"1":[[before,10,8]],"2":[[recent,10,1]]}});
        let editions = Cache::default().report(&report, &a);
        let c = &editions[0]["comparisons"]["1"];
        assert_eq!(c["items"], 0);
        assert_eq!(c["stock_items"], 1);
        assert_eq!(c["stock_pct"], -100.);
        assert_eq!(editions[2]["hours"], 0);
        assert!(c["cost_change"].is_null());
    }
}
