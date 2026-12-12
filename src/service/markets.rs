//! Route a single listener to independently persisted market scanners.
use super::*;
use serde::Deserialize;

#[derive(Clone, Deserialize, serde::Serialize, Eq, PartialEq)]
struct Scope {
    region: String,
    market: String,
}

impl Scope {
    fn path(&self) -> String {
        format!("/m/{}/{}", self.region, self.market.replace(' ', "%20"))
    }
}

pub(super) struct Market {
    pub config: Arc<Config>,
    pub state: Arc<Mutex<State>>,
    pub published: dashboard::Published,
    pub html: Arc<[u8]>,
    pub(super) prefix: String,
}

pub(super) struct Registry {
    pub entries: Vec<Arc<Market>>,
    index: Arc<[u8]>,
    accounts: battlenet::Accounts,
}

fn home_scope(root: &Path, primary: &Scope) -> Result<Scope> {
    // The original single-market layout stays intact even when its market stops being the default.
    for file in [
        "market-home.json",
        "scan-upload.json.gz",
        "bootybay-prices.json",
        "tsm-public.json",
    ] {
        let input = match File::open(root.join(file)) {
            Ok(input) => input,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        let reader: Box<dyn Read> = if file.ends_with(".gz") {
            Box::new(flate2::read::GzDecoder::new(input))
        } else {
            Box::new(input)
        };
        match serde_json::from_reader(reader) {
            Ok(scope) => return Ok(scope),
            Err(_) if file == "tsm-public.json" => continue, // The public cache is optional.
            Err(e) => return Err(format!("Cannot identify market in {file}: {e}")),
        }
    }
    // Before the first upload a Blizzard-only installation may have just a scoped
    // book or hourly archive. Recover its home if the default is changed on upgrade.
    let mut stored = Vec::new();
    for file in fs::read_dir(root).map_err(|e| e.to_string())? {
        let name = file.map_err(|e| e.to_string())?.file_name();
        let Some(name) = name.to_str() else { continue };
        let suffix = name
            .strip_prefix("hourly-Forever-")
            .and_then(|n| n.strip_suffix(".sqlite3"))
            .or_else(|| {
                name.strip_prefix("blizzard-Forever-")
                    .and_then(|n| n.strip_suffix(".json"))
            });
        if let Some((code, market)) = suffix.and_then(|s| s.split_once('-')) {
            let s = Scope {
                region: format!("Forever-{code}"),
                market: market.replace('_', " "),
            };
            if feed::url(&s.region, &s.market).is_ok() && !stored.contains(&s) {
                stored.push(s);
            }
        }
    }
    if stored.len() == 1 {
        return Ok(stored.remove(0));
    }
    Ok(primary.clone())
}

impl Registry {
    pub fn open(base: Config) -> Result<Self> {
        let primary = Scope {
            region: base.region.clone(),
            market: base.market.clone(),
        };
        let mut scopes = vec![primary.clone()];
        for entry in env_or(
            "WOW_MARKETS",
            "Normal-Alliance,Normal-Horde,PvP-Alliance,PvP-Horde",
        )
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        {
            let (region, market) = entry.split_once('/').unwrap_or((&primary.region, entry));
            let scope = Scope {
                region: region.trim().into(),
                market: market.trim().into(),
            };
            feed::url(&scope.region, &scope.market)?;
            if !scopes.contains(&scope) {
                scopes.push(scope);
            }
        }
        let mut slugs = std::collections::HashSet::new();
        for scope in &scopes {
            if !slugs.insert(feed::url(&scope.region, &scope.market)?) {
                return Err(format!(
                    "Duplicate market spelling: {} / {}",
                    scope.region, scope.market
                ));
            }
        }
        let home = home_scope(&base.dir, &primary)?;
        let index = json!({"markets":scopes.iter().map(|s| json!({"region":s.region,"market":s.market,"path":s.path()})).collect::<Vec<_>>(),
            "default":primary});
        let mut entries = Vec::new();
        for s in &scopes {
            let mut c = base.clone();
            c.region.clone_from(&s.region);
            c.market.clone_from(&s.market);
            if *s != home {
                c.dir = base.dir.join("markets").join(&s.region).join(&s.market);
            }
            fs::create_dir_all(&c.dir).map_err(|e| e.to_string())?;
            // feed::url accepts only ASCII words, spaces and hyphens in these labels.
            let options: String = scopes
                .iter()
                .map(|o| {
                    format!(
                        "<option value=\"{}\" {}>{} / {}</option>",
                        o.path(),
                        if o == s { "selected" } else { "" },
                        o.region,
                        o.market
                    )
                })
                .collect();
            let html = assets::INDEX
                .replace("<!-- market options -->", &options)
                .replace("href=\"/#", &format!("href=\"{}/#", s.path()))
                .replace(
                    "<span id=\"scope\">World of Warcraft</span>",
                    &format!("<span id=\"scope\">{} / {}</span>", s.region, s.market),
                );
            let state = restore(&c)?;
            let published = dashboard::restored(&c, state.epoch, &html, &s.path());
            entries.push(Arc::new(Market {
                state: Arc::new(Mutex::new(state)),
                config: Arc::new(c),
                published,
                prefix: s.path(),
                html: html.into_bytes().into(),
            }));
        }
        if !base.dir.join("market-home.json").exists() {
            save(
                &base.dir,
                "market-home.json",
                &serde_json::to_vec(&home).map_err(|e| e.to_string())?,
            )?;
        }
        Ok(Self {
            entries,
            index: serde_json::to_vec(&index).unwrap().into(),
            accounts: battlenet::Accounts::new(),
        })
    }

    pub fn serve(&self, req: Request) {
        let path = req.url().split('?').next().unwrap_or("").to_owned();
        if path == "/api/markets" && matches!(req.method().as_str(), "GET" | "HEAD") {
            return respond(req, 200, "application/json", self.index.clone(), None);
        }
        let (mut market, route) = if path.starts_with("/m/") {
            let Some((m, route)) = self.entries.iter().find_map(|m| {
                let suffix = path.strip_prefix(&m.prefix)?;
                (suffix.is_empty() || suffix.starts_with('/'))
                    .then_some((m, if suffix.is_empty() { "/" } else { suffix }))
            }) else {
                return fail(req, 404, "Market is not configured in WOW_MARKETS");
            };
            (m, route)
        } else {
            (&self.entries[0], path.as_str())
        };
        let r = header(&req, "X-WoW-Region");
        let m = header(&req, "X-WoW-Market");
        if !r.is_empty() || !m.is_empty() {
            if r.len() != 1 || m.len() != 1 {
                return fail(req, 400, "Expected one region and market header");
            }
            let Some(selected) = self
                .entries
                .iter()
                .find(|s| s.config.region == r[0] && s.config.market == m[0])
            else {
                return fail(req, 404, "Market is not configured in WOW_MARKETS");
            };
            if route != path && selected.prefix != market.prefix {
                return fail(req, 422, "URL and request market differ");
            }
            market = selected;
        }
        if matches!(
            route,
            "/api/characters" | "/auth/battlenet/login" | "/auth/battlenet/logout"
        ) || path == battlenet::CALLBACK
        {
            return self.accounts.serve(req, market, route);
        }
        handle(req, market, route);
    }
}
