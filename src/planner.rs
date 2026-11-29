mod chains;
mod timing;
use crate::{
    feed::{BrokerBook, Feed},
    fresh,
    prices::{Observation, Prices, Source},
    scan::*,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

pub use auction_calculations::sale_forecast::SaleForecast;
pub type SaleAverages = Map<u32, SaleForecast>;

#[derive(Default)]
struct Quote<'a> {
    name: String,
    item: Option<&'a Item>,
    latest: Option<Observation>,
    sale_average: Option<SaleForecast>,
    fresh_price: bool,
    check: Option<&'a Price>,
    market_floor: Option<(u64, u64)>,
    at: Option<u64>,
}
impl Quote<'_> {
    fn sale_price(&self) -> Option<(u64, u64)> {
        let price =
            num_rational::Ratio::<u64>::approximate_float_unsigned(self.sale_average?.unit)?;
        Some(price.into_raw())
    }
    fn bound(&self) -> bool {
        self.item
            .is_some_and(|i| matches!(i.binding.as_str(), "Binds when picked up" | "Quest item"))
    }
    fn units(&self) -> Option<u64> {
        self.at.map(|_| self.check.map_or(0, |p| p.units))
    }
    fn listed_below(&self, unit_value: u64) -> bool {
        self.market_floor.is_some_and(|(total, size)| {
            u128::from(total) < u128::from(unit_value) * u128::from(size)
        }) || self.check.is_some_and(|p| {
            p.lots.iter().any(|&[size, price, _]| {
                u128::from(price) < u128::from(unit_value) * u128::from(size)
            })
        })
    }
    fn is_checked(&self) -> bool {
        self.latest.zip(self.check).is_some_and(|(q, p)| {
            matches!(q.source, Source::Full | Source::Targeted)
                && Some(q.at) == self.at
                && q.total == p.total_buyout
                && q.units == p.units
        })
    }
    fn basis(&self) -> &'static str {
        if self.is_checked() {
            "checked"
        } else {
            "estimate"
        }
    }
    fn price(&self, fresh_only: bool) -> Option<(u64, u64)> {
        self.latest
            .filter(|_| !fresh_only || self.fresh_price)
            .map(|q| (q.total, q.units))
    }
    fn transferable(&self) -> bool {
        self.item.is_some_and(|i| {
            matches!(
                i.binding.as_str(),
                "Unbound" | "Binds when equipped" | "Binds when used"
            )
        })
    }
    fn purchase(&self, q: u32, craft: bool, pre: bool) -> (Option<u64>, &'static str, Option<f64>) {
        let price = if self.bound() { None } else { self.price(pre) };
        let cost = price
            .map(|(p, n)| (p as u128 * q as u128).div_ceil(n as u128))
            .and_then(|n| u64::try_from(n).ok());
        let stock = if pre { None } else { self.units() };
        let short = stock.is_some_and(|n| n < u64::from(q));
        let vendor = self.item.and_then(|i| i.vendor_buy).filter(|p| {
            craft
                && (short
                    || cost.is_none()
                    || price.is_some_and(|(total, units)| {
                        (*p as u128 * units as u128) <= total as u128
                    }))
        });
        if let Some(p) = vendor {
            (p.checked_mul(q.into()), "vendor", Some(p as f64))
        } else {
            (
                cost,
                if self.bound() { "bound" } else { self.basis() },
                price.map(|(p, n)| p as f64 / n as f64),
            )
        }
    }
    fn output(&self, id: u32, quantity: f64) -> Value {
        json!({
            "id": id, "name": self.name, "quantity": quantity,
            "unit_cost": self.sale_average.map(|s| s.unit), "spread_pct": self.sale_average.and_then(|s| s.spread_pct), "source": if self.sale_average.is_some() { "Hourly sale forecast" } else { "unpriced" },
        })
    }
    fn line(&self, id: u32, q: u32, craft: bool, pre: bool) -> Value {
        let (cost, source, unit) = self.purchase(q, craft, pre);
        let stock = if pre { None } else { self.units() };
        json!({"id":id,"name":self.name,"quantity":q,"source":source,"cost":cost,"unit_cost":unit,"listed_units":stock,"max_stack":self.item.and_then(|i|i.max_stack)})
    }
}
fn total(lines: &[Value]) -> Option<u64> {
    lines
        .iter()
        .try_fold(0u64, |v, l| v.checked_add(l["cost"].as_u64()?))
}
fn profit(out: Option<u64>, cost: Option<u64>) -> Option<i64> {
    (out? as i128 - cost? as i128).try_into().ok()
}
fn finish(mut r: Value, lines: Vec<Value>, out: Option<u64>, outputs_checked: bool) -> Value {
    let cost = total(&lines);
    let short = lines.iter().any(|l| {
        l["source"] != "vendor"
            && l["listed_units"]
                .as_u64()
                .is_some_and(|n| n < l["quantity"].as_u64().unwrap_or(1))
    });
    let verified = !short
        && cost.is_some()
        && out.is_some()
        && outputs_checked
        && lines.iter().all(|l| l["source"] != "estimate");
    r["inputs"] = lines.into();
    r["cost"] = cost.into();
    r["proceeds"] = out.into();
    r["profit"] = profit(out, cost).into();
    r["stock"] = json!(if short {
        "insufficient"
    } else if verified {
        "verified"
    } else {
        "estimated"
    });
    r
}
struct Candidate {
    profit: i64,
    item: u32,
    scan_ids: Set<u32>,
    purchases: Vec<u32>,
}
fn candidate(list: &mut Vec<Candidate>, id: u32, lines: &[Value], out: Option<u64>, extra: &[u32]) {
    if let Some(p) = profit(out, total(lines)).filter(|n| *n > 0) {
        let purchases: Vec<_> = lines
            .iter()
            .filter(|l| l["source"] != "vendor")
            .filter_map(|l| l["id"].as_u64().map(|n| n as u32))
            .collect();
        let scan_ids: Set<_> = purchases.iter().chain(extra).copied().collect();
        if !scan_ids.is_empty() {
            list.push(Candidate {
                profit: p,
                item: id,
                scan_ids,
                purchases,
            })
        }
    }
}
pub fn report(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    age: u64,
    now: u64,
) -> Value {
    report_with_sale_averages(region, market, b, feed, age, now, &SaleAverages::new())
}
pub fn report_with_sale_averages(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    age: u64,
    now: u64,
    sales: &SaleAverages,
) -> Value {
    let empty = Snapshot::default();
    let raw = b.map_or(&empty, |b| &b.snapshot);
    plan(
        region,
        market,
        b,
        feed,
        &BrokerBook::default(),
        &Prices::default().resolve(b, feed, &BrokerBook::default()),
        sales,
        age,
        now,
        raw,
        false,
        |_| None,
    )
}
pub fn market_report(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    age: u64,
    now: u64,
) -> Value {
    market_report_with_broker(region, market, b, feed, &BrokerBook::default(), age, now)
}
pub fn market_report_with_broker(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    broker: &BrokerBook,
    age: u64,
    now: u64,
) -> Value {
    market_report_with_prices(
        region,
        market,
        b,
        feed,
        broker,
        &Prices::default().resolve(b, feed, broker),
        &SaleAverages::new(),
        age,
        now,
        |_| None,
    )
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn market_report_with_prices(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    broker: &BrokerBook,
    latest: &Prices,
    sales: &SaleAverages,
    age: u64,
    now: u64,
    market_floor: impl FnMut(u32) -> Option<(u64, u64)>,
) -> Value {
    let empty = Snapshot::default();
    let player = b.map_or(&empty, |b| &b.snapshot);
    let cat = &crate::catalog::FOREVER;
    let merged = cat.for_player(player);
    let bundled_de = player.disenchant.is_empty() || player.non_disenchantable.is_none();
    let mut r = plan(
        region,
        market,
        b,
        feed,
        broker,
        latest,
        sales,
        age,
        now,
        &merged,
        bundled_de,
        market_floor,
    );
    r["catalog"] = json!({"build":cat.build,"recipes":merged.recipes.len(),"items":merged.items.len(),
        "characters":merged.professions.len(),"desktop_at":player.estimate_at,
        "disenchant_source":if bundled_de {"Forever level brackets / Classic drop estimates"} else {"Installed TSM tables"}});
    r
}
#[allow(clippy::too_many_arguments)]
fn plan(
    region: &str,
    market: &str,
    b: Option<&Bundle>,
    feed: &Feed,
    broker: &BrokerBook,
    latest: &Prices,
    sales: &SaleAverages,
    age: u64,
    now: u64,
    s: &Snapshot,
    bundled_de: bool,
    mut market_floor: impl FnMut(u32) -> Option<(u64, u64)>,
) -> Value {
    let empty = Snapshot::default();
    let obs = b.map_or(&empty, |b| &b.snapshot);
    let desktop =
        obs.estimate_at > 0 && !obs.estimate_prices.is_empty() && obs.estimate_at >= feed.at;
    let est_at = if desktop { obs.estimate_at } else { feed.at };
    let active = fresh(est_at, now, age);
    let mut ids: Set<_> = s
        .items
        .keys()
        .chain(latest.0.keys())
        .chain(sales.keys())
        .copied()
        .collect();
    let checks = MarketChecks::new(b, now, age);
    for c in b.into_iter().flat_map(|b| &b.targeted) {
        ids.extend(c.listed_units.keys());
    }
    if bundled_de {
        for drops in crate::catalog::FOREVER.overrides.values() {
            ids.extend(drops.keys())
        }
    }
    for r in &s.recipes {
        ids.insert(r.output);
        ids.extend(r.mats.iter().map(|m| m.0))
    }
    for band in &s.disenchant {
        ids.extend(band.mats.keys())
    }
    let mut quotes = Map::new();
    for id in ids {
        let item = s.items.get(&id);
        let public = feed.items.get(&id);
        let price = latest.0.get(&id).copied();
        let (at, check) = checks
            .get(id)
            .map_or((None, None), |(at, p, _)| (Some(at), p));
        let name = item
            .map(|i| &i.name)
            .filter(|n| !n.is_empty())
            .or_else(|| public.map(|p| &p.0))
            .cloned()
            .unwrap_or_else(|| format!("Item {id}"));
        quotes.insert(
            id,
            Quote {
                name,
                item,
                latest: price,
                sale_average: sales
                    .get(&id)
                    .copied()
                    .filter(|s| s.unit > 0. && s.hours >= 3),
                market_floor: market_floor(id),
                fresh_price: price.is_some_and(|p| fresh(p.at, now, age)),
                check,
                at,
            },
        );
    }
    let mut routes: Map<u32, Vec<Value>> = Map::new();
    let mut candidates = vec![];
    for (&id, q) in &quotes {
        if q.bound() {
            continue;
        }
        if let Some(out) = q.item.and_then(|i| i.vendor_sell).filter(|p| *p > 0) {
            let pre = q.line(id, 1, false, true);
            candidate(
                &mut candidates,
                id,
                std::slice::from_ref(&pre),
                Some(out),
                &[],
            );
            let r = finish(
                json!({"kind":"vendor","name":"Sell to vendor","quantity":1}),
                vec![q.line(id, 1, false, false)],
                Some(out),
                true,
            );
            if r["profit"].as_i64().unwrap_or(0) > 0
                || q.listed_below(out)
                || profit(Some(out), pre["cost"].as_u64()).unwrap_or(0) > 0
            {
                routes.entry(id).or_default().push(r)
            }
        }
        if let Some(item) = q.item {
            let Some((d, skill)) = crate::disenchant::rule(id, item, s) else {
                continue;
            };
            let band = crate::catalog::item_band(d, id, bundled_de);
            let d = &band;
            let chars: Vec<_> = s
                .professions
                .iter()
                .filter(|(_, p)| p.get("Enchanting").is_some_and(|n| *n >= skill))
                .map(|(c, _)| c)
                .collect();
            let (ready, advice) = crate::professions::disenchanter(s, skill);
            let proceeds = crate::disenchant::proceeds(d, |id| quotes[&id].sale_price());
            let extra: Vec<_> = d.mats.keys().copied().collect();
            candidate(
                &mut candidates,
                id,
                &[q.line(id, 1, false, true)],
                proceeds,
                &extra,
            );
            let drops: Vec<_> = d
                .mats
                .iter()
                .map(|(&id, &n)| quotes[&id].output(id, n))
                .collect();
            let r = finish(
                json!({"kind":"disenchant","quantity":1,"name":"Disenchant","ready":ready,"advice":advice,"profession":"Enchanting","requirements":{"skill":skill},"characters":chars,"outputs":drops}),
                vec![q.line(id, 1, false, false)],
                proceeds,
                false,
            );
            if (r["profit"].as_i64().unwrap_or(0) > 0 && r["stock"] != "insufficient")
                || r["proceeds"]
                    .as_u64()
                    .is_some_and(|out| q.listed_below(out))
            {
                routes.entry(id).or_default().push(r)
            }
        }
    }
    let sourcing = chains::Search::new(s, &quotes, market, bundled_de);
    for (index, recipe) in s.recipes.iter().enumerate() {
        let req = s
            .recipe_requirements
            .get(&recipe.id)
            .unwrap_or(&Value::Null);
        if req["faction"]
            .as_str()
            .is_some_and(|f| market.rsplit_once('-').is_some_and(|(_, side)| side != f))
        {
            continue;
        }
        let item = quotes[&recipe.output].item;
        let transferable = quotes[&recipe.output].transferable();
        let first_route = routes.get(&recipe.output).map_or(0, Vec::len);
        let lines = |pre| {
            recipe
                .mats
                .iter()
                .map(|(id, q)| quotes[id].line(*id, *q, true, pre))
                .collect::<Vec<_>>()
        };
        let current = lines(false);
        let preliminary = lines(true);
        let (ready, advice) = crate::professions::access(s, recipe, req, None, transferable);
        let base = json!({"kind":"craft","name":recipe.name,"recipe_id":recipe.id,"quantity":recipe.quantity,"quantity_min":recipe.quantity_min.unwrap_or(recipe.quantity),"quantity_max":recipe.quantity_max.unwrap_or(recipe.quantity),"net_unit_value":item.and_then(|i|i.vendor_sell),"characters":recipe.characters,
            "profession":req["profession"],"requirements":req,"ready":ready,"advice":advice});
        let out = item
            .and_then(|i| i.vendor_sell)
            .and_then(|p| p.checked_mul(recipe.quantity.into()));
        candidate(&mut candidates, recipe.output, &preliminary, out, &[]);
        routes.entry(recipe.output).or_default().push(finish(
            base.clone(),
            current.clone(),
            out,
            true,
        ));

        if transferable {
            // One AH cut and the same sale reserve used for auctioned DE materials.
            let unit = quotes[&recipe.output].sale_price();
            let net = unit.and_then(|(p, u)| {
                (p as u128 * recipe.quantity as u128 * 323 / (u as u128 * 400))
                    .try_into()
                    .ok()
            });
            candidate(
                &mut candidates,
                recipe.output,
                &preliminary,
                net,
                &[recipe.output],
            );
            let mut meta = base.clone();
            meta["kind"] = "craft_auction".into();
            meta["net_unit_value"] = unit
                .map(|(p, u)| p as f64 / u as f64 * 323.0 / 400.0)
                .into();
            routes.entry(recipe.output).or_default().push(finish(
                meta,
                current.clone(),
                net,
                false,
            ));
        }
        if let Some((band, skill)) = item.and_then(|i| crate::disenchant::rule(recipe.output, i, s))
        {
            let band = crate::catalog::item_band(band, recipe.output, bundled_de);
            let proceeds = crate::disenchant::proceeds_for(&band, recipe.quantity, |id| {
                quotes[&id].sale_price()
            });
            let extra: Vec<_> = band.mats.keys().copied().collect();
            candidate(
                &mut candidates,
                recipe.output,
                &preliminary,
                proceeds,
                &extra,
            );
            let drops: Vec<_> = band
                .mats
                .iter()
                .map(|(&id, &n)| quotes[&id].output(id, n * f64::from(recipe.quantity)))
                .collect();
            let (ready, advice) =
                crate::professions::access(s, recipe, req, Some(skill), transferable);
            let mut meta = base;
            meta["kind"] = "craft_disenchant".into();
            meta["net_unit_value"] =
                crate::disenchant::net_per_piece(&band, |id| quotes[&id].sale_price())
                    .and_then(|n| num_traits::ToPrimitive::to_f64(&n))
                    .into();
            meta["ready"] = ready.into();
            meta["advice"] = advice.into();
            meta["enchanting_rank"] = skill.into();
            meta["outputs"] = drops.into();
            routes
                .entry(recipe.output)
                .or_default()
                .push(finish(meta, current, proceeds, false));
        }
        if let Some(path) = sourcing.plan(index) {
            let group = routes.get_mut(&recipe.output).expect("craft route");
            let mut chained = vec![];
            for direct in &group[first_route..] {
                if direct["stock"] != "insufficient"
                    && direct["cost"].as_u64().is_some_and(|n| n <= path.cost)
                {
                    continue;
                }
                let extra = match direct["kind"].as_str() {
                    Some("craft_auction") => vec![recipe.output],
                    Some("craft_disenchant") => direct["outputs"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v["id"].as_u64().map(|id| id as u32))
                        .collect(),
                    _ => vec![],
                };
                let mut variant = finish(
                    direct.clone(),
                    path.inputs.clone(),
                    direct["proceeds"].as_u64(),
                    extra.is_empty(),
                );
                variant["stages"] = json!(path.stages);
                variant["expected_inputs"] = json!(path.expected);
                let joint_de = if direct["kind"] == "craft_disenchant" {
                    let Some(check) = path.final_de_access.as_ref() else {
                        continue;
                    };
                    Some(check)
                } else {
                    None
                };
                variant["ready"] = json!(
                    direct["ready"] == true
                        && path.ready
                        && joint_de.is_none_or(|(ready, _)| *ready)
                );
                variant["final_inputs"] = json!(recipe
                    .mats
                    .iter()
                    .map(|(id, n)| json!({"id":id,"name":quotes[id].name,"quantity":n}))
                    .collect::<Vec<_>>());
                let mut skills: Set<&str> = path.skills.iter().map(String::as_str).collect();
                skills.extend(req["profession"].as_str());
                if direct["kind"] == "craft_disenchant" {
                    skills.insert("Enchanting");
                }
                let slots = crate::professions::slot_advice(s, &skills);
                let notes = [
                    slots.as_str(),
                    direct["advice"].as_str().unwrap_or(""),
                    &path.advice,
                    joint_de.map_or("", |(_, msg)| msg.as_str()),
                ];
                variant["advice"] = json!(notes
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" "));
                if path.expected && variant["stock"] == "verified" {
                    variant["stock"] = "estimated".into();
                }
                candidate(
                    &mut candidates,
                    recipe.output,
                    &path.inputs,
                    direct["proceeds"].as_u64(),
                    &extra,
                );
                chained.push(variant);
            }
            group.extend(chained);
        }
    }
    for route in routes.values_mut().flatten() {
        route["required_character_level"] = crate::professions::route_level(route).into();
        if let Some(timing) = timing::estimate(route) {
            route["timing"] = timing;
        }
    }
    candidates.sort_by(|a, b| {
        b.profit
            .cmp(&a.profit)
            .then(a.item.cmp(&b.item))
            .then(a.scan_ids.cmp(&b.scan_ids))
    });
    let mut queue = Set::new();
    let mut queue_at = now;
    for c in candidates {
        if c.purchases.iter().all(|id| quotes[id].fresh_price)
            && queue.len() + c.scan_ids.difference(&queue).count() <= 250
        {
            // The purchase quotes limit this queue's lifetime. Sale outputs may have only history.
            for purchase in c.purchases.iter().filter_map(|id| quotes[id].latest) {
                queue_at = queue_at.min(purchase.at);
            }
            queue.extend(c.scan_ids)
        }
    }
    let queue_at = if queue.is_empty() { 0 } else { queue_at };
    let items: Vec<_> = quotes
        .into_iter()
        .map(|(id, q)| {
            json!({
                "id": id, "name": q.name,
                "estimate": q.latest.map(Observation::unit),
                "sale_average": q.sale_average,
                "estimate_at": q.latest.map(|p| p.at),
                "estimate_source": q.latest.map(|p| p.source.label()),
                "estimate_stale": q.latest.is_some() && !q.fresh_price,
                "auctionable": !q.bound(),
                "estimated_auctions": q.latest.and_then(|p| p.auctions),
                "broker_price": broker.items.get(&id),
                "checked_price": q.check.map(|p| p.total_buyout as f64 / p.units as f64),
                "checked_at": q.at, "listed_units": q.units(),
                "lots": q.check.map(|p| &p.lots),
                "checked_auctions": q.at.map(|_| q.check.map_or(0, |p| p.auctions)),
                "vendor_buy": q.item.and_then(|i| i.vendor_buy),
                "vendor_sell": q.item.and_then(|i| i.vendor_sell),
                "max_stack": q.item.and_then(|i| i.max_stack),
                "routes": routes.remove(&id).unwrap_or_default(),
            })
        })
        .collect();
    let tsm = json!({"source":if desktop{"Desktop AppHelper"}else if est_at>0{"Public DBRecent"}else{"None"},"state":if active{"fresh"}else if est_at>0{"stale"}else{"waiting"},"count":if desktop{obs.estimate_prices.len()}else{feed.items.len()},"observed_at":est_at});
    let broker_status = json!({"total":broker.items.len(),
        "fresh":broker.items.values().filter(|p|fresh(p.observed_at, now, age)).count(),
        "latest_at":broker.items.values().map(|p|p.observed_at).max()});
    json!({"region":region,"market":market,"generated_at":now,"upload_revision":b.map(|b|b.revision),"status":"responsive","tsm":tsm,"booty_bay_broker":broker_status,"items":items,"scan_queue":queue,"shopping_max_age":age.min(900),"queue_estimate_at":queue_at})
}
