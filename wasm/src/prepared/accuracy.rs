//! Reprice one historical craft at the forecast origin and at its selling horizon.
use super::*;

struct Comparison {
    hour: u64,
    predictions: [f64; 5],
    later: f64,
}

#[derive(Default)]
pub(super) struct Replays(HashMap<u64, Vec<Comparison>>);

impl Replays {
    pub fn route(
        &mut self,
        id: u64,
        route: &V,
        archive: &V,
        closed: u64,
        horizon: u64,
    ) -> Option<RouteCheck<'_>> {
        let outputs = match route["kind"].as_str()? {
            "craft_auction" => vec![(id, num(&route["quantity"]))],
            "craft_disenchant" | "disenchant" => rows(&route["outputs"])
                .iter()
                .map(|o| (uint(&o["id"]), num(&o["quantity"])))
                .collect(),
            _ => return None,
        };
        if horizon == 0 || outputs.is_empty() {
            return None;
        }
        for (item, _) in &outputs {
            self.0.entry(*item).or_insert_with(|| {
                let series: Vec<_> = rows(&archive[item.to_string()])
                    .iter()
                    .filter_map(|row| {
                        row[1].as_f64()?; // Excludes sold-out hours.
                        let sale = row.get(5).unwrap_or(&row[1]).as_f64()?;
                        Some((row[0].as_u64()? / 3600, sale))
                    })
                    .filter(|(h, p)| *h < closed && *p > 0.)
                    .collect();
                let mut comparisons = Vec::new();
                sale_forecast::replay(&series, horizon, |hour, predictions, later| {
                    comparisons.push(Comparison {
                        hour,
                        predictions,
                        later,
                    })
                });
                comparisons
            });
            if self.0[item].is_empty() {
                return None;
            }
        }
        Some(RouteCheck {
            outputs: outputs
                .into_iter()
                .map(|(id, qty)| (self.0[&id].as_slice(), qty))
                .collect(),
            hours: 0,
            profitable: [0; 5],
            losses: [0; 5],
        })
    }
}

pub(super) struct RouteCheck<'a> {
    outputs: Vec<(&'a [Comparison], f64)>,
    pub hours: u32,
    pub profitable: [u32; 5],
    pub losses: [u32; 5],
}
impl RouteCheck<'_> {
    pub fn observe(&mut self, hour: u64, cost: f64) {
        let mut gross = [0.; 5];
        let mut actual = 0.;
        for (series, qty) in &self.outputs {
            let Ok(i) = series.binary_search_by_key(&hour, |p| p.hour) else {
                return;
            };
            let point = &series[i];
            actual += point.later * qty;
            for (sum, prediction) in gross.iter_mut().zip(point.predictions) {
                *sum += prediction * qty;
            }
        }
        self.hours += 1;
        let loss = (actual * 323. / 400.).floor() < cost;
        for (i, estimate) in gross.into_iter().enumerate() {
            if (estimate * 323. / 400.).floor() > cost {
                self.profitable[i] += 1;
                self.losses[i] += u32::from(loss);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replays_competitive_quotes_and_excludes_unknown_or_empty_scans() {
        let raw = json!({"2":[[0,3335,null,null,null,2.5],
            [3600,3335,null,null,null,2.5],[7200,3335,null,null,null,2.5],
            [10800,3335,null,null,null,null],[14400,null,0,0,null,80],
            [18000,3]]});
        let mut replays = Replays::default();
        let route = json!({"kind":"craft_auction","quantity":1});
        let mut check = replays.route(2, &route, &raw, 6, 3).unwrap();
        check.observe(2, 10.);
        assert_eq!((check.hours, check.profitable), (1, [0; 5]));
    }
    #[test]
    fn counts_profitable_calls_that_turn_into_losses_after_deductions() {
        let raw = json!({"2":[[0,100],[3600,100],[7200,100],[14400,40]],
                         "3":[[0,20],[3600,20],[7200,20],[14400,20]]});
        let mut replays = Replays::default();
        let auction = json!({"kind":"craft_auction","quantity":1});
        let mut check = replays.route(2, &auction, &raw, 5, 2).unwrap();
        check.observe(1, 60.); // No matching prediction at this origin.
        check.observe(2, 60.);
        assert_eq!(
            (check.hours, check.profitable, check.losses),
            (1, [1; 5], [1; 5])
        );
        let de = json!({"kind":"craft_disenchant","outputs":[{"id":2,"quantity":0.5},{"id":3,"quantity":2}]});
        let mut check = replays.route(9, &de, &raw, 5, 2).unwrap();
        check.observe(2, 45.); // Later basket pays 48c, still profitable.
        assert_eq!(
            (check.hours, check.profitable, check.losses),
            (1, [1; 5], [0; 5])
        );
        let mut fresh = Replays::default();
        assert!(fresh.route(2, &auction, &raw, 4, 2).is_none()); // Target hour still open.
    }
}
