//! Walk-forward forecasts of asking prices from distinct completed market hours.
use serde::Serialize;

// Prefer six hours on ties. The last two models are comparison benchmarks.
pub const HALF_LIVES: [u64; 3] = [6, 3, 12];
const WEEK: u64 = 168;
const MIN_PAIRS: usize = 12;

#[derive(Clone, Copy, Default, Serialize)]
pub struct Score {
    pub weighted_error_pct: f64,
    pub over_reserve_pct: f64,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct SaleForecast {
    pub unit: f64,
    pub hours: usize,
    pub half_life_hours: u64,
    pub horizon_hours: u64,
    pub last_quote_at: u64,
    pub last_quote_unit: f64,
    pub last_quote_source: Option<&'static str>,
    pub pairs: usize,
    pub spread_pct: Option<f64>,
    pub scores: Option<[Score; 5]>,
}

// Each candidate prediction uses only information through the origin hour. A later
// observation is used solely for scoring, and must match the exact selling horizon.
pub(crate) fn replay(
    samples: &[(u64, f64)],
    horizon: u64,
    mut compare: impl FnMut(u64, [f64; 5], f64),
) -> [f64; 3] {
    let mut levels = [0.; 3];
    let mut sorted_week: Vec<f64> = Vec::new();
    let (mut first, mut target) = (0, 0);
    let mut prior = None;
    for (index, &(h, price)) in samples.iter().enumerate() {
        while first < index && samples[first].0 + WEEK <= h {
            let expired = samples[first].1;
            let position = sorted_week.partition_point(|p| *p < expired);
            sorted_week.remove(position);
            first += 1;
        }
        let position = sorted_week.partition_point(|p| *p < price);
        sorted_week.insert(position, price);
        if sorted_week.len() < 3 {
            prior = None;
            continue;
        }
        let previous = samples[index - 1].1;
        let older = samples[index - 2].1;
        let median = older.clamp(price.min(previous), price.max(previous));
        if let Some(last) = prior {
            for (level, half_life) in levels.iter_mut().zip(HALF_LIVES) {
                let retention = 0.5_f64.powf((h - last) as f64 / half_life as f64);
                // Two lower quotes in the last three completed hours confirm
                // cheaper competition. Smooth recoveries and upward moves.
                *level = (median + (*level - median) * retention).min(median);
            }
        } else {
            levels.fill(median);
        }
        prior = Some(h);

        while target < samples.len() && samples[target].0 < h + horizon {
            target += 1;
        }
        if target == samples.len() || samples[target].0 != h + horizon {
            continue;
        }
        let actual = samples[target].1;
        let trim = (sorted_week.len() / 10).max(1);
        let middle = &sorted_week[trim..sorted_week.len() - trim];
        let trimmed = middle.iter().sum::<f64>() / middle.len() as f64;
        compare(h, [levels[0], levels[1], levels[2], price, trimmed], actual);
    }
    levels
}

// Inputs are chronological, unique by hour, positive, and exclude the open hour.
pub fn fit(samples: &[(u64, f64)], hour: u64, horizon: u64) -> Option<SaleForecast> {
    let recent = samples.partition_point(|&(h, _)| h < hour.saturating_sub(WEEK));
    let hours = samples.len() - recent;
    if hours < 3 {
        return None;
    }
    let mut scores = [Score::default(); 5];
    let mut errors: [Vec<f64>; 3] = Default::default();
    let levels = replay(samples, horizon, |_, predictions, actual| {
        for (i, estimate) in predictions.into_iter().enumerate() {
            let error = (estimate - actual) / actual;
            scores[i].weighted_error_pct += error.abs() * if error > 0. { 2. } else { 1. };
            if estimate * 0.85 > actual {
                scores[i].over_reserve_pct += 1.;
            }
            if i < 3 {
                errors[i].push((actual - estimate) / estimate);
            }
        }
    });
    let pairs = errors[0].len();
    let mut best = 0;
    let mut spread = None;
    if pairs >= MIN_PAIRS {
        for i in 1..3 {
            if scores[i].weighted_error_pct < scores[best].weighted_error_pct {
                best = i;
            }
        }
        // Keep downside errors. Limit the effect of rare extreme asks on the upside.
        let residuals = &mut errors[best];
        residuals.sort_unstable_by(f64::total_cmp);
        let upper = residuals[(pairs - 1) * 9 / 10].max(0.);
        let mean_square =
            residuals.iter().map(|&r| r.min(upper).powi(2)).sum::<f64>() / pairs as f64;
        spread = Some((100. * mean_square.sqrt()).min(100.));
    }
    for score in &mut scores {
        if pairs > 0 {
            score.weighted_error_pct *= 100. / pairs as f64;
            score.over_reserve_pct *= 100. / pairs as f64;
        }
    }
    Some(SaleForecast {
        unit: levels[best],
        hours,
        half_life_hours: HALF_LIVES[best],
        horizon_hours: horizon,
        last_quote_at: samples.last()?.0 * 3600,
        last_quote_unit: samples.last()?.1,
        last_quote_source: None,
        pairs,
        spread_pct: spread,
        scores: (pairs > 0).then_some(scores),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spikes_regimes_gaps_and_sparse_history() {
        let mut prices = vec![(10, 20.), (11, 20.), (12, 20.), (13, 80.)];
        assert_eq!(fit(&prices, 14, 6).unwrap().unit, 20.);
        prices.extend([(14, 30.), (15, 30.)]);
        let f = fit(&prices, 16, 6).unwrap();
        assert!((f.unit - (30. - 10. * 0.5_f64.powf(2. / 6.))).abs() < 1e-10);
        assert_eq!((f.pairs, f.half_life_hours, f.spread_pct), (0, 6, None));
        assert!(fit(&prices, 14 + 168, 6).is_none());
        prices.extend([(500, 1.), (510, 2.), (520, 3.)]);
        assert_eq!(fit(&prices, 521, 6).unwrap().unit, 2.);
    }
    #[test]
    fn compares_all_methods_at_matched_future_hours() {
        let rising: Vec<_> = (0..80).map(|h| (h, 100. + h as f64)).collect();
        let f = fit(&rising, 80, 3).unwrap();
        assert_eq!((f.half_life_hours, f.pairs), (3, 75));
        assert!(f.spread_pct.unwrap() > 0.);
        let scores = f.scores.unwrap();
        assert!(scores[1].weighted_error_pct < scores[0].weighted_error_pct);
        assert!(scores[3].weighted_error_pct < scores[1].weighted_error_pct);
        assert!(scores[4].weighted_error_pct > scores[3].weighted_error_pct);
        let flat: Vec<_> = (0..40).map(|h| (h, 10.)).collect();
        let f = fit(&flat, 40, 6).unwrap();
        assert_eq!((f.half_life_hours, f.spread_pct), (6, Some(0.)));
        let mut shock_market = flat;
        shock_market.last_mut().unwrap().1 = 500.;
        assert_eq!(fit(&shock_market, 40, 6).unwrap().spread_pct, Some(0.));
        shock_market.last_mut().unwrap().1 = 2.;
        assert!(fit(&shock_market, 40, 6).unwrap().spread_pct.unwrap() > 0.);
        // Once the target arrives it scores the earlier forecast. It cannot enter that prediction.
        let shock = [(0, 100.), (1, 100.), (2, 100.), (8, 50.)];
        let f = fit(&shock, 9, 6).unwrap();
        assert_eq!(f.pairs, 1);
        let score = f.scores.unwrap()[0];
        assert_eq!(
            (score.weighted_error_pct, score.over_reserve_pct),
            (200., 100.)
        );
    }

    #[test]
    fn shard_valuations_follow_confirmed_lower_asks() {
        // Unit prices in copper. Never special-case an item ID in the model.
        for (old, lower) in [(6900., 3800.), (7200., 6724.)] {
            let mut quotes: Vec<_> = (0..36).map(|h| (h, old)).collect();
            quotes.push((36, lower));
            assert_eq!(fit(&quotes, 37, 6).unwrap().unit, old);
            quotes.push((37, lower));
            let model = fit(&quotes, 38, 6).unwrap();
            assert_eq!((model.unit, model.last_quote_unit), (lower, lower));
            quotes.push((38, old * 10.));
            assert_eq!(fit(&quotes, 39, 6).unwrap().unit, lower);
        }
    }
}
