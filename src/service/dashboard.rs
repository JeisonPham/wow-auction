//! Publish one immutable dashboard version. Navigation serves the previous completed version
//! while the next one is prepared, including during a burst of market updates.
use super::*;
mod daily;
mod pages;
use super::assets::{accepts_gzip, matches_tag, Body};
use flate2::read::GzDecoder;
use pages::Pages;
use std::sync::RwLock;

pub(super) struct Snapshot {
    tag: String,
    full: Body,
    html: Body,
    pages: Pages,
}
pub(super) type Published = RwLock<Option<Arc<Snapshot>>>;

// Version the prepared values as well as the wire format. Old pricing models
// must not be served on restart while a replacement is being calculated.
fn cache_file(c: &Config) -> String {
    format!(
        "prepared-dashboard-v6-{}-{}-{}h.json.gz",
        c.region, c.market, c.sale_horizon
    )
}

pub(super) fn restored(c: &Config, epoch: u128, template: &str, prefix: &str) -> Published {
    let load = || -> std::io::Result<Snapshot> {
        let gzip = fs::read(c.dir.join(cache_file(c)))?;
        let mut plain = Vec::new();
        GzDecoder::new(&gzip[..]).read_to_end(&mut plain)?;
        let mut doc: Value = serde_json::from_slice(&plain)?;
        let tag = format!("\"{epoch:x}-saved\"");
        let pages = Pages::build(&mut doc, prefix);
        Ok(Snapshot {
            html: homepage_html(template, &pages, &tag, &doc),
            tag,
            full: Body {
                plain: plain.into(),
                gzip: gzip.into(),
            },
            pages,
        })
    };
    let saved = match load() {
        Ok(snapshot) => Some(Arc::new(snapshot)),
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!(
                    "Reading prepared dashboard for {} / {}: {error}",
                    c.region, c.market
                );
            }
            None
        }
    };
    Published::new(saved)
}

struct Captured {
    version: (u64, u64),
    report: Value,
    archive: Value,
}

fn capture(c: &Config, s: &mut State, previous: Option<(u64, u64)>) -> Result<Option<Captured>> {
    let at = now();
    s.refresh(c, at)?;
    let version = (s.generation, at / 3600);
    if Some(version) == previous {
        return Ok(None);
    }
    let mut report: Value =
        serde_json::from_slice(&s.views["/api/report"]).map_err(|e| e.to_string())?;
    report["prepared_at"] = json!(at);
    let checks = scan::MarketChecks::new(s.bundle.as_ref(), at, u64::MAX);
    let items = report["items"].as_array_mut().unwrap();
    let mut ids = Vec::with_capacity(items.len());
    for item in items {
        let id = item["id"].as_u64().unwrap();
        ids.push(id);
        if let Some(book) =
            depth::ListingSnapshot::for_item(id as u32, &checks, &s.blizzard, at, u64::MAX)
        {
            let mut value = json!(book);
            value["stale"] = json!(!fresh(book.observed_at, at, c.age));
            value["count"] = json!(book.count());
            item["listing_snapshot"] = value;
        }
    }
    // Ingestion and history writes use this same state lock. Capture one consistent cut;
    // expensive pricing, chart calculation and compression happen after releasing it.
    let archive = history::archive(c, &ids)?;
    Ok(Some(Captured {
        version,
        report,
        archive,
    }))
}

pub(super) fn run(market: &markets::Market) {
    let (c, state, published) = (&market.config, &market.state, &market.published);
    let epoch = state.lock().unwrap().epoch;
    let mut previous = None;
    let mut editions = daily::Cache::default();
    let mut trials = auction_calculations::prepared::TrialCache::default();
    loop {
        let captured = capture(c, &mut state.lock().unwrap(), previous);
        match captured {
            Ok(Some(Captured {
                version,
                mut report,
                archive,
            })) => {
                report["daily_market"] = editions.report(&report, &archive);
                trials.update(&mut report);
                auction_calculations::prepared::dashboard(&mut report, archive);
                let full = Body::encode(serde_json::to_vec(&report).expect("dashboard JSON"));
                let gzip = full.gzip.clone();
                let pages = Pages::build(&mut report, &market.prefix);
                let tag = format!("\"{epoch:x}-{}-{}\"", version.0, version.1);
                let html = homepage_html(
                    std::str::from_utf8(&market.html).unwrap(),
                    &pages,
                    &tag,
                    &report,
                );
                *published.write().unwrap() = Some(Arc::new(Snapshot {
                    tag,
                    html,
                    full,
                    pages,
                }));
                if let Err(error) = save(&c.dir, &cache_file(c), &gzip) {
                    eprintln!(
                        "Saving prepared dashboard for {} / {}: {error}",
                        c.region, c.market
                    );
                }
                previous = Some(version);
            }
            Ok(None) => {}
            Err(e) => {
                eprintln!("Preparing dashboard: {e}");
                thread::sleep(Duration::from_secs(4));
            }
        }
        thread::sleep(Duration::from_millis(500));
    }
}

fn homepage_html(template: &str, pages: &Pages, tag: &str, report: &Value) -> Body {
    let initial = std::str::from_utf8(&pages.home.plain)
        .unwrap()
        .replace('<', "\\u003c");
    let embedded = format!(
        "<script id=\"home-data\" type=\"application/json\" data-version='{}'>{initial}</script>",
        tag
    );
    let mut html = template
        .replace("<body>", "<body class=\"market-view\">")
        .replace("<h1>Market prices</h1>", "<h1>The Auction <em>House</em></h1>")
        .replace("<!-- homepage data -->",&embedded)
        .replace("<thead id=\"head\"></thead>", "<thead id=\"head\"><tr><th>Item</th><th>Latest unit price</th><th>Checked average</th><th>Checked units</th><th>Last check</th></tr></thead>")
        .replace("<tbody id=\"body\"></tbody>",&format!("<tbody id=\"body\">{}</tbody>",pages.home_rows));
    for (id, count) in [
        ("catalog-size", &report["total_items"]),
        ("recipe-count", &report["catalog"]["recipes"]),
        ("coverage", &report["coverage_count"]),
    ] {
        if let Some(n) = count.as_u64() {
            let digits = n.to_string();
            let mut grouped = String::new();
            for (i, digit) in digits.char_indices() {
                if i > 0 && (digits.len() - i) % 3 == 0 {
                    grouped.push(',');
                }
                grouped.push(digit);
            }
            let start = format!("<dd id=\"{id}\">");
            html = html.replace(&format!("{start}—"), &format!("{start}{grouped}"));
        }
    }
    Body::encode(html.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn homepage_contains_market_totals_prices_and_versioned_art_before_scripts_run() {
        let mut report = json!({
            "catalog": {"recipes": 2051}, "trial_results": [],
            "items": [{"id": 2840, "name": "Copper Bar", "estimate": 23, "listed_units": 0, "checked_at":946684800, "routes": []}]
        });
        let pages = Pages::build(&mut report, "/m/Forever-US/Normal-Alliance");
        let body = homepage_html(&assets::INDEX, &pages, "\"test\"", &report);
        let html = std::str::from_utf8(&body.plain).unwrap();
        for fragment in [
            "<body class=\"market-view\">",
            "<dd id=\"catalog-size\">1</dd>",
            "<dd id=\"recipe-count\">2,051</dd>",
            "<dd id=\"coverage\">1</dd>",
            "/m/Forever-US/Normal-Alliance/item?item=2840",
            "<td>23c</td>",
            "<td>1999-12-31 16:00 PST</td>",
            "url(\"/auction-hall.webp?v=",
            "url(\"/auction-hall-small.webp?v=",
        ] {
            assert!(html.contains(fragment), "{fragment}");
        }
    }
}

pub(super) fn serve(r: Request, market: &markets::Market, html: bool) {
    let gzip = accepts_gzip(&r);
    let Some(view) = market.published.read().unwrap().clone() else {
        if html {
            return respond(
                r,
                200,
                "text/html; charset=utf-8",
                market.html.clone(),
                None,
            );
        }
        return reply(r, 202, json!({"status":"preparing"}));
    };
    let requested = header(&r, "X-WoW-Dashboard");
    let scope = if html {
        "html"
    } else {
        requested.first().map(String::as_str).unwrap_or("full")
    };
    let item = scope
        .strip_prefix("item/")
        .and_then(|s| s.parse::<u32>().ok());
    if !html && !matches!(scope, "full" | "overview" | "home" | "market") && item.is_none() {
        return fail(r, 400, "unknown dashboard view");
    }
    let tag = format!("W/\"{}/{}\"", view.tag.trim_matches('"'), scope);
    let matched = matches_tag(&r, &tag);
    let data = if matched {
        Arc::from([])
    } else {
        let detail;
        let body = if html {
            &view.html
        } else if let Some(id) = item {
            detail = view.pages.item(id.into());
            &detail
        } else if scope == "home" {
            &view.pages.home
        } else if scope == "market" {
            &view.pages.market
        } else if scope == "overview" {
            &view.pages.overview
        } else {
            &view.full
        };
        if gzip {
            body.gzip.clone()
        } else {
            body.plain.clone()
        }
    };
    let mut response = Response::new(
        tiny_http::StatusCode(if matched { 304 } else { 200 }),
        vec![
            Header::from_bytes(
                "Content-Type",
                if html {
                    "text/html; charset=utf-8"
                } else {
                    "application/json"
                },
            )
            .unwrap(),
            Header::from_bytes("ETag", tag).unwrap(),
            Header::from_bytes("X-WoW-Version", view.tag.as_bytes()).unwrap(),
            Header::from_bytes("Cache-Control", "no-cache").unwrap(),
            Header::from_bytes(
                "Vary",
                "Accept-Encoding, X-WoW-Dashboard, X-WoW-Region, X-WoW-Market",
            )
            .unwrap(),
        ],
        std::io::Cursor::new(data.clone()),
        Some(data.len()),
        None,
    );
    if gzip && !matched {
        response.add_header(Header::from_bytes("Content-Encoding", "gzip").unwrap());
    }
    let _ = r.respond(response);
}
