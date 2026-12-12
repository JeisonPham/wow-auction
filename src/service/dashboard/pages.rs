//! Prepared JSON fragments are shared by detail pages that use the same reagent.
use super::*;
use std::collections::{BTreeSet, HashMap};

struct Item {
    fields: Vec<u8>,
    routes: Vec<u8>,
    materials: BTreeSet<u64>,
    slots: BTreeSet<usize>,
}
pub(super) struct Pages {
    pub overview: Body,
    pub market: Body,
    pub home: Body,
    pub home_rows: String,
    meta: Vec<u8>,
    items: HashMap<u64, Item>,
    trials: Vec<Vec<u8>>,
}
fn project(value: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|&k| Some((k.to_owned(), value.get(k)?.clone())))
            .collect(),
    )
}
fn bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).expect("dashboard JSON")
}
fn add_ids(ids: &mut BTreeSet<u64>, lines: &Value) {
    ids.extend(
        lines
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["id"].as_u64()),
    );
}
impl Pages {
    pub fn build(report: &mut Value, prefix: &str) -> Self {
        // The caller already encoded the complete API document. Move large fields into
        // disjoint fragments so shared materials and trial distributions are stored once.
        let Value::Array(items) = report["items"].take() else {
            unreachable!("dashboard items")
        };
        let trials = report["trial_results"].take();
        report.as_object_mut().unwrap().remove("scan_queue");
        report["total_items"] = json!(items.len());
        report["coverage_count"] = json!(items
            .iter()
            .filter(|i| i["listed_units"].is_number())
            .count());
        let daily = report.as_object_mut().unwrap().remove("daily_market");
        let mut meta_doc = report.clone();
        meta_doc.as_object_mut().unwrap().remove("items");
        meta_doc.as_object_mut().unwrap().remove("trial_results");
        meta_doc["delivery"] = json!("item");
        let mut meta = bytes(&meta_doc);
        meta.pop(); // append the requested items and slots to this object
        let mut market_rows = Vec::with_capacity(items.len());
        let mut overview = Vec::new();
        let mut ingredient_ids = BTreeSet::new();
        let mut summaries = serde_json::Map::new();
        let mut parts = HashMap::new();
        for mut item in items {
            let id = item["id"].as_u64().unwrap();
            let routes = item["routes"].take();
            item.as_object_mut().unwrap().remove("routes");
            let mut small = project(
                &item,
                &[
                    "id",
                    "name",
                    "checked_at",
                    "checked_price",
                    "listed_units",
                    "estimate",
                    "estimate_at",
                    "estimate_source",
                    "estimate_stale",
                    "estimated_auctions",
                    "checked_auctions",
                    "broker_price",
                    "vendor_sell",
                    "unit_trial",
                ],
            );
            small
                .as_object_mut()
                .unwrap()
                .retain(|_, value| !value.is_null());
            small["routes"] = json!([]);
            market_rows.push(small);
            let mut slots = BTreeSet::new();
            let mut materials = BTreeSet::new();
            if let Some(n) = item["unit_trial"].as_u64() {
                slots.insert(n as usize);
            }
            let mut rows = vec![];
            for r in routes.as_array().into_iter().flatten() {
                let mut row = project(
                    r,
                    &[
                        "kind",
                        "name",
                        "recipe_id",
                        "quantity",
                        "quantity_min",
                        "quantity_max",
                        "profession",
                        "ready",
                        "required_character_level",
                        "advice",
                        "stock",
                        "cost",
                        "profit",
                        "proceeds",
                        "screening",
                    ],
                );
                if r["timing"].is_object() {
                    row["timing"] = project(&r["timing"], &["elapsed_seconds", "assumed_cast"]);
                }
                row["required_skills"] = json!(crate::professions::route_skills(r));
                let mut inputs = BTreeSet::new();
                if let Some(stages) = r["stages"].as_array().filter(|s| !s.is_empty()) {
                    row["stages"] = json!([true]);
                    for stage in stages {
                        materials.extend(stage["item"].as_u64());
                        add_ids(&mut inputs, &stage["inputs"]);
                        add_ids(&mut materials, &stage["outputs"]);
                    }
                }
                add_ids(&mut inputs, &r["inputs"]);
                add_ids(&mut inputs, &r["final_inputs"]);
                materials.extend(&inputs);
                add_ids(&mut materials, &r["outputs"]);
                // Only consumed reagents belong in the filter. A vendor flip or
                // standalone disenchant also has a purchase, but no recipe.
                if matches!(
                    r["kind"].as_str(),
                    Some("craft" | "craft_auction" | "craft_disenchant")
                ) {
                    ingredient_ids.extend(inputs.iter().copied());
                    row["material_ids"] = json!(inputs);
                }
                for slot in r["trials"]
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.values())
                    .filter_map(Value::as_u64)
                {
                    slots.insert(slot as usize);
                }
                if let Some(slot) = r["trials"]["optimal"].as_u64() {
                    row["trials"] = json!({"optimal":slot});
                    summaries.entry(slot.to_string()).or_insert_with(|| {
                        project(
                            &trials[slot as usize],
                            &[
                                "casts",
                                "profit",
                                "hourlyMean",
                                "hourlyStd",
                                "p5",
                                "winPercent",
                                "fillPercent",
                                "recordedSpend",
                                "error",
                            ],
                        )
                    });
                }
                rows.push(row);
            }
            materials.remove(&id);
            let mut fields = bytes(&item);
            fields.pop();
            parts.insert(
                id,
                Item {
                    fields,
                    routes: bytes(&routes),
                    materials,
                    slots,
                },
            );
            if !rows.is_empty() {
                overview.push(json!({"id":id, "name":item["name"], "routes":rows}));
            }
        }
        // The overview does not render raw history or simulate new prices.
        let object = report.as_object_mut().unwrap();
        for key in ["covered_hours", "empty_calendar"] {
            object.remove(key);
        }
        market_rows.sort_by_cached_key(|item| {
            (
                item["name"].as_str().unwrap_or("").to_lowercase(),
                item["id"].as_u64(),
            )
        });
        let mut material_names = serde_json::Map::new();
        for (rank, item) in market_rows.iter_mut().enumerate() {
            item["market_rank"] = json!(rank);
            let id = item["id"].as_u64().unwrap();
            if ingredient_ids.contains(&id) {
                material_names.insert(id.to_string(), item["name"].clone());
            }
        }
        if let Some(daily) = daily {
            report["daily_market"] = daily;
        }
        let mut home = report.clone();
        home["delivery"] = json!("home");
        let first = &market_rows[..market_rows.len().min(40)];
        let home_rows = first.iter().map(|row| home_row(row, prefix)).collect();
        home["items"] = json!(first);
        report["delivery"] = json!("market");
        report["items"] = market_rows.into();
        let market = Body::encode(bytes(report));
        report.as_object_mut().unwrap().remove("daily_market");
        report["delivery"] = json!("overview");
        report["material_names"] = material_names.into();
        report["items"] = overview.into();
        report["trial_results"] = summaries.into();
        Self {
            overview: Body::encode(bytes(report)),
            market,
            home: Body::encode(bytes(&home)),
            home_rows,
            meta,
            items: parts,
            trials: trials.as_array().into_iter().flatten().map(bytes).collect(),
        }
    }
    pub fn item(&self, id: u64) -> Body {
        let mut out = self.meta.clone();
        out.extend_from_slice(format!(",\"focus_item\":{id},\"items\":[").as_bytes());
        if let Some(root) = self.items.get(&id) {
            out.extend_from_slice(&root.fields);
            out.extend_from_slice(b",\"routes\":");
            out.extend_from_slice(&root.routes);
            out.push(b'}');
            for dep in root.materials.iter().filter_map(|id| self.items.get(id)) {
                out.push(b',');
                out.extend_from_slice(&dep.fields);
                out.extend_from_slice(b",\"routes\":[]}");
            }
        }
        out.extend_from_slice(b"],\"trial_results\":{");
        if let Some(root) = self.items.get(&id) {
            for (idx, slot) in root.slots.iter().enumerate() {
                if idx != 0 {
                    out.push(b',');
                }
                out.extend_from_slice(format!("\"{slot}\":").as_bytes());
                out.extend_from_slice(&self.trials[*slot]);
            }
        }
        out.extend_from_slice(b"}}");
        Body::encode(out)
    }
}

// Return actual table rows in the initial HTML, before browser scripts or Wasm load.
fn home_row(item: &Value, prefix: &str) -> String {
    fn money(price: Option<f64>) -> String {
        let Some(n) = price else { return "—".into() };
        let gold = (n / 10000.).floor() as u64;
        let silver = ((n % 10000.) / 100.).floor() as u64;
        let copper = ((n % 100.) * 100.).round() / 100.;
        let mut parts = Vec::new();
        if gold > 0 {
            parts.push(format!("{gold}g"));
        }
        if silver > 0 {
            parts.push(format!("{silver}s"));
        }
        parts.push(format!("{copper}c"));
        parts.join(" ")
    }
    let name = item["name"]
        .as_str()
        .unwrap_or("")
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let id = item["id"].as_u64().unwrap();
    let units = item["listed_units"]
        .as_u64()
        .map_or_else(|| "—".into(), |n| n.to_string());
    let pst = chrono::FixedOffset::east_opt((auction_calculations::PST_OFFSET_HOURS * 3600) as i32)
        .unwrap();
    let checked = item["checked_at"]
        .as_i64()
        .and_then(|v| chrono::DateTime::from_timestamp(v, 0))
        .map_or_else(
            || "—".into(),
            |v| {
                v.with_timezone(&pst)
                    .format("%Y-%m-%d %H:%M PST")
                    .to_string()
            },
        );
    format!("<tr><td><a class=\"rowname\" href=\"{prefix}/item?item={id}&amp;from=market\">{name} <span class=\"id\">#{id}</span></a></td><td>{}</td><td>{}</td><td>{units}</td><td>{checked}</td></tr>",
        money(item["estimate"].as_f64()),money(item["checked_price"].as_f64()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overview_indexes_only_consumed_reagents_and_all_required_ranks() {
        // A saved full dashboard has ingredients and stages, without filter fields.
        let mut report = json!({"trial_results": [], "items": [
            {"id":1, "name":"Ore", "routes":[]},
            {"id":2, "name":"Bar", "routes":[]},
            {"id":3, "name":"Dust", "routes":[]},
            {"id":4, "name":"Shard", "routes":[]},
            {"id":5, "name":"Ring", "routes":[
                {"kind":"craft_disenchant", "requirements":{"profession":"Blacksmithing","skill":65},
                 "enchanting_rank":25, "inputs":[{"id":1}], "final_inputs":[{"id":2},{"id":3}],
                 "outputs":[{"id":4}], "stages":[
                    {"action":"craft","requirements":{"profession":"Blacksmithing","skill":"80"},"inputs":[{"id":1}]},
                    {"action":"craft","requirements":{"profession":"Tailoring","skill":15},"inputs":[{"id":2}]},
                    {"action":"disenchant","skill":50,"outputs":[{"id":3},{"id":4}]}
                 ]},
                {"kind":"craft", "profession":"Tailoring","requirements":{"skill":110},
                 "stages":[{"action":"craft", "requirements":{"profession":"Tailoring"}}]},
                {"kind":"craft_auction","inputs":[{"id":1}]},
                {"kind":"disenchant","requirements":{"skill":25},"inputs":[{"id":5}]},
                {"kind":"vendor","inputs":[{"id":5}]}
            ]}
        ]});
        let pages = Pages::build(&mut report, "");
        let overview: Value = serde_json::from_slice(&pages.overview.plain).unwrap();
        assert_eq!(
            overview["material_names"],
            json!({"1":"Ore","2":"Bar","3":"Dust"})
        );
        let routes = &overview["items"][0]["routes"];
        assert_eq!(routes[0]["material_ids"], json!([1, 2, 3]));
        assert_eq!(
            routes[0]["required_skills"],
            json!({"Blacksmithing":80,"Enchanting":50,"Tailoring":15})
        );
        assert_eq!(routes[1]["required_skills"], json!({"Tailoring":null}));
        assert_eq!(routes[2]["required_skills"], json!({"Crafting":null}));
        assert_eq!(routes[3]["required_skills"], json!({"Enchanting":25}));
        assert_eq!(routes[4]["required_skills"], json!({}));
        assert!(routes[3].get("material_ids").is_none());
        assert!(routes[4].get("material_ids").is_none());
        let home: Value = serde_json::from_slice(&pages.home.plain).unwrap();
        assert!(home.get("material_names").is_none());
    }
}
