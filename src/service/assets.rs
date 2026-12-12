//! Embedded assets share one compressed representation across all markets.
use super::*;
use flate2::{write::GzEncoder, Compression};
use std::{
    hash::{DefaultHasher, Hasher},
    sync::LazyLock,
};

#[derive(Clone)]
pub(super) struct Body {
    pub plain: Arc<[u8]>,
    pub gzip: Arc<[u8]>,
}
impl Body {
    pub fn encode(plain: Vec<u8>) -> Self {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&plain).expect("memory buffer");
        Self {
            plain: plain.into(),
            gzip: encoder.finish().expect("memory buffer").into(),
        }
    }
}

pub(super) fn accepts_gzip(r: &Request) -> bool {
    let mut wildcard = false;
    for value in header(r, "Accept-Encoding") {
        for coding in value.split(',') {
            let mut parts = coding.trim().split(';');
            let name = parts.next().unwrap_or("").trim();
            let allowed = parts
                .filter_map(|p| p.trim().split_once('='))
                .filter(|(k, _)| k.trim().eq_ignore_ascii_case("q"))
                .all(|(_, q)| q.trim().parse::<f32>().is_ok_and(|n| n > 0. && n <= 1.));
            if name.eq_ignore_ascii_case("gzip") {
                return allowed;
            }
            if name == "*" {
                wildcard = allowed;
            }
        }
    }
    wildcard
}

pub(super) fn matches_tag(r: &Request, tag: &str) -> bool {
    header(r, "If-None-Match")
        .iter()
        .flat_map(|value| value.split(','))
        .any(|value| {
            let value = value.trim();
            value == "*" || value.trim_start_matches("W/") == tag.trim_start_matches("W/")
        })
}

pub(super) struct Asset {
    body: Body,
    mime: &'static str,
    tag: String,
    query: String,
}

static ASSETS: LazyLock<HashMap<&'static str, Asset>> = LazyLock::new(|| {
    let files: &[(&str, &[u8])] = &[
        ("/app.css", include_bytes!("../../web/app.css")),
        ("/characters.js", include_bytes!("../../web/characters.js")),
        (
            "/auction-hall.webp",
            include_bytes!("../../web/auction-hall.webp"),
        ),
        (
            "/auction-hall-small.webp",
            include_bytes!("../../web/auction-hall-small.webp"),
        ),
        ("/app.js", include_bytes!("../../web/app.js")),
        (
            "/calculations.js",
            include_bytes!("../../web/calculations.js"),
        ),
        (
            "/craft-order.js",
            include_bytes!("../../web/craft-order.js"),
        ),
        ("/history.js", include_bytes!("../../web/history.js")),
        ("/daily.js", include_bytes!("../../web/daily.js")),
        ("/item.js", include_bytes!("../../web/item.js")),
        (
            "/price-depth.js",
            include_bytes!("../../web/price-depth.js"),
        ),
        (
            "/price-simulation.js",
            include_bytes!("../../web/price-simulation.js"),
        ),
        ("/route.js", include_bytes!("../../web/route.js")),
        ("/shopping.js", include_bytes!("../../web/shopping.js")),
        (
            "/supply-demand.js",
            include_bytes!("../../web/supply-demand.js"),
        ),
        ("/warm.js", include_bytes!("../../web/warm.js")),
        (
            "/auction.wasm",
            include_bytes!(concat!(env!("OUT_DIR"), "/auction.wasm")),
        ),
    ];
    files
        .iter()
        .map(|&(path, bytes)| {
            let mut hash = DefaultHasher::new();
            hash.write(bytes);
            let version = format!("{:016x}", hash.finish());
            let mime = if path.ends_with(".css") {
                "text/css"
            } else if path.ends_with(".webp") {
                "image/webp"
            } else if path.ends_with(".wasm") {
                "application/wasm"
            } else {
                "text/javascript"
            };
            (
                path,
                Asset {
                    body: Body::encode(bytes.to_vec()),
                    mime,
                    tag: format!("W/\"{version}\""),
                    query: format!("v={version}"),
                },
            )
        })
        .collect()
});

pub(super) static INDEX: LazyLock<String> = LazyLock::new(|| {
    let mut html = include_str!("../../web/index.html").to_owned();
    for (path, asset) in ASSETS.iter() {
        html = html.replace(
            &format!("\"{path}\""),
            &format!("\"{path}?{}\"", asset.query),
        );
    }
    html
});

pub(super) fn get(path: &str) -> Option<&'static Asset> {
    ASSETS.get(path)
}

impl Asset {
    pub fn serve(&self, r: Request) {
        let response = self.response(&r);
        let _ = r.respond(response);
    }

    fn response(&self, r: &Request) -> Response<std::io::Cursor<Arc<[u8]>>> {
        let immutable = r
            .url()
            .split_once('?')
            .is_some_and(|(_, q)| q == self.query);
        let matched = matches_tag(r, &self.tag);
        let gzip = self.body.gzip.len() < self.body.plain.len() && accepts_gzip(r);
        let data = if matched {
            Arc::from([])
        } else if gzip {
            self.body.gzip.clone()
        } else {
            self.body.plain.clone()
        };
        let size = data.len();
        let policy = if immutable {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        let mut response = Response::new(
            tiny_http::StatusCode(if matched { 304 } else { 200 }),
            vec![
                Header::from_bytes("Content-Type", self.mime).unwrap(),
                Header::from_bytes("Cache-Control", policy).unwrap(),
                Header::from_bytes("ETag", self.tag.as_bytes()).unwrap(),
                Header::from_bytes("Vary", "Accept-Encoding").unwrap(),
            ],
            std::io::Cursor::new(data),
            Some(size),
            None,
        );
        if gzip && !matched {
            response.add_header(Header::from_bytes("Content-Encoding", "gzip").unwrap());
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_http::TestRequest;

    #[test]
    fn versioned_assets_support_compression_and_revalidation() {
        let asset = get("/app.js").unwrap();
        let path = format!("/app.js?{}", asset.query);
        assert!(INDEX.contains(&format!("src=\"{path}\"")));
        let request = TestRequest::new()
            .with_path(&path)
            .with_header(Header::from_bytes("Accept-Encoding", "br, gzip").unwrap());
        let response = asset.response(&request.into());
        assert_eq!(response.status_code().0, 200);
        let has = |headers: &[Header], key: &'static str, value: &str| {
            headers
                .iter()
                .any(|h| h.field.equiv(key) && h.value.as_str() == value)
        };
        assert!(has(
            response.headers(),
            "Cache-Control",
            "public, max-age=31536000, immutable"
        ));
        assert!(has(response.headers(), "Content-Encoding", "gzip"));
        assert!(has(response.headers(), "Vary", "Accept-Encoding"));
        let mut decoded = Vec::new();
        flate2::read::GzDecoder::new(response.into_reader())
            .read_to_end(&mut decoded)
            .unwrap();
        assert_eq!(decoded, include_bytes!("../../web/app.js"));

        let obsolete = TestRequest::new()
            .with_path("/app.js?v=old")
            .with_header(Header::from_bytes("Accept-Encoding", "gzip;q=0, *;q=1").unwrap());
        let response = asset.response(&obsolete.into());
        assert!(has(response.headers(), "Cache-Control", "no-cache"));
        assert_eq!(response.into_reader().into_inner().as_ref(), decoded);

        let cached = TestRequest::new()
            .with_path("/app.js")
            .with_header(Header::from_bytes("If-None-Match", asset.tag.as_bytes()).unwrap());
        let response = asset.response(&cached.into());
        assert_eq!(response.status_code().0, 304);
        assert!(has(response.headers(), "ETag", &asset.tag));
        assert_eq!(response.data_length(), Some(0));
    }
}
