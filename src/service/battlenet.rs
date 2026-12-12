//! Browser-specific Battle.net rosters never enter a shared market snapshot.
use super::{env_or, header, markets::Market};
use crate::now;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    io::Write,
    process::{Command, Stdio},
    sync::Mutex,
};
use tiny_http::{Header, Request, Response, StatusCode};

pub(super) const CALLBACK: &str = "/auth/battlenet/callback";
const LOGIN_SECONDS: u64 = 600;
const SESSION_SECONDS: u64 = 8 * 3600;
const MAX_ENTRIES: usize = 1024;

#[derive(Deserialize, Serialize)]
struct Character {
    id: u64,
    name: String,
    level: Option<u32>,
    faction: Option<String>,
    ruleset: Option<String>,
    class: Option<String>,
    professions: Option<BTreeMap<String, u32>>,
}

struct Login {
    state: String,
    region: String,
    prefix: String,
    view: &'static str,
    expires: u64,
}
impl Login {
    fn redirect(&self, req: Request, outcome: &str, cookies: &[String]) {
        let url = format!("{}/?bnet={outcome}#{}", self.prefix, self.view);
        send(req, 303, Value::Null, Some(&url), cookies);
    }
}

struct Session {
    characters: Vec<Character>,
    region: String,
    expires: u64,
}
#[derive(Default)]
struct Store {
    logins: HashMap<String, Login>,
    sessions: HashMap<String, Session>,
    exchanging: usize,
}

pub(super) struct Accounts {
    client_id: String,
    origin: Option<String>,
    store: Mutex<Store>,
}

fn callback_origin(uri: &str) -> Option<String> {
    let origin = uri.strip_suffix(CALLBACK)?;
    let (scheme, authority) = origin.split_once("://")?;
    let (hostname, port) = authority.split_once(':').unwrap_or((authority, "443"));
    if hostname.is_empty()
        || !hostname
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        || port.parse::<u16>().ok()? == 0
    {
        return None;
    }
    let local = scheme == "http" && matches!(hostname, "localhost" | "127.0.0.1");
    (scheme == "https" || local).then(|| origin.to_owned())
}

fn random_key() -> Option<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn encode(value: &str) -> String {
    let mut output = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            output.push(b as char);
        } else {
            output.push_str(&format!("%{b:02X}"));
        }
    }
    output
}

// State is always unreserved hexadecimal. Authorization codes may be form encoded.
fn parameter<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    let mut values = query.split('&').filter_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then_some(value)
    });
    let value = values.next()?;
    (!value.is_empty() && values.next().is_none()).then_some(value)
}
fn decode_code(value: &str) -> Option<String> {
    if value.len() > 4096 {
        return None;
    }
    let mut code = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        let decoded = match c {
            '%' => char::from_u32(chars.next()?.to_digit(16)? * 16 + chars.next()?.to_digit(16)?)?,
            '+' => ' ',
            c => c,
        };
        if !decoded.is_ascii_graphic() {
            return None;
        }
        code.push(decoded);
    }
    Some(code)
}

fn load_characters(code: &str, redirect_uri: &str, region: &str) -> Option<Vec<Character>> {
    #[derive(Deserialize)]
    struct Roster {
        characters: Vec<Character>,
    }
    let python = env_or(
        "WOW_BLIZZARD_PYTHON",
        if cfg!(windows) { "python" } else { "python3" },
    );
    let mut child = Command::new(python)
        .args(["-I", "-c", include_str!("battlenet.py")])
        .env_remove("WOW_UPLOAD_TOKEN")
        .env_remove("WOW_UPLOAD_TOKEN_FILE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let request = json!({"code":code, "redirect_uri":redirect_uri, "region":region});
    let written = child
        .stdin
        .take()?
        .write_all(request.to_string().as_bytes());
    let result = child.wait_with_output().ok()?;
    if written.is_err() || !result.status.success() || result.stdout.len() > 1 << 20 {
        return None;
    }
    let roster: Roster = serde_json::from_slice(&result.stdout).ok()?;
    Some(roster.characters)
}

fn send(req: Request, status: u16, data: Value, location: Option<&str>, cookies: &[String]) {
    let mut response = Response::from_data(serde_json::to_vec(&data).unwrap())
        .with_status_code(StatusCode(status));
    for (name, value) in [
        ("Content-Type", "application/json"),
        ("Cache-Control", "private, no-store"),
        ("Referrer-Policy", "no-referrer"),
        ("X-Content-Type-Options", "nosniff"),
    ] {
        response.add_header(Header::from_bytes(name, value).unwrap());
    }
    if let Some(url) = location {
        response.add_header(Header::from_bytes("Location", url).unwrap());
    }
    for cookie in cookies {
        response.add_header(Header::from_bytes("Set-Cookie", cookie.as_bytes()).unwrap());
    }
    let _ = req.respond(response);
}

impl Accounts {
    pub fn new() -> Self {
        let client_id = env_or("WOW_BLIZZARD_CLIENT_ID", "").trim().to_owned();
        let uri = env_or("WOW_BATTLENET_REDIRECT_URI", "");
        let origin = callback_origin(uri.trim()).filter(|_| {
            !client_id.is_empty() && !env_or("WOW_BLIZZARD_CLIENT_SECRET", "").trim().is_empty()
        });
        if !uri.trim().is_empty() && origin.is_none() {
            eprintln!("Battle.net login disabled. Check the registered callback URL and both Blizzard client credentials.");
        }
        Self {
            client_id,
            origin,
            store: Mutex::default(),
        }
    }

    fn secure(&self) -> bool {
        self.origin
            .as_ref()
            .is_some_and(|s| s.starts_with("https://"))
    }
    fn cookie_name(&self, suffix: &str) -> String {
        let prefix = if self.secure() { "__Host-" } else { "" };
        format!("{prefix}wam-{suffix}")
    }
    fn cookie(&self, suffix: &str, key: &str, seconds: u64) -> String {
        let name = self.cookie_name(suffix);
        let secure = if self.secure() { "; Secure" } else { "" };
        format!("{name}={key}; Max-Age={seconds}; Path=/; HttpOnly; SameSite=Lax{secure}")
    }
    fn read_cookie(&self, req: &Request, suffix: &str) -> Option<String> {
        let name = self.cookie_name(suffix);
        for line in header(req, "Cookie") {
            for pair in line.split(';') {
                if let Some((key, value)) = pair.trim().split_once('=') {
                    if key == name
                        && value.len() == 64
                        && value.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        return Some(value.to_owned());
                    }
                }
            }
        }
        None
    }

    fn finish(&self, req: Request, origin: &str, sid: &str, pending: &str) {
        let query = req.url().split_once('?').map_or("", |(_, q)| q);
        let state = parameter(query, "state");
        let mut store = self.store.lock().unwrap();
        let Some(login) = store
            .logins
            .get_mut(pending)
            .filter(|login| login.expires > now() && Some(login.state.as_str()) == state)
        else {
            drop(store);
            return send(
                req,
                303,
                Value::Null,
                Some("/?bnet=expired#opportunities"),
                &[],
            );
        };
        // Consume the one-time state now. Leave the pending entry cancellable
        // by a new sign-in or a sign-out while the provider is responding.
        login.state.clear();
        let region = login.region.clone();
        let clear = self.cookie("login", "", 0);
        let error = parameter(query, "error");
        let code = parameter(query, "code").and_then(decode_code);
        let Some(code) = code.filter(|_| {
            error.is_none()
                && store.exchanging < 2
                && store.sessions.len() + store.exchanging < MAX_ENTRIES
        }) else {
            let login = store.logins.remove(pending).unwrap();
            let reason = if error == Some("access_denied") {
                "cancelled"
            } else {
                "failed"
            };
            drop(store);
            return login.redirect(req, reason, &[clear]);
        };
        // Leave two request workers available for the dashboard during profile lookups.
        store.exchanging += 1;
        drop(store);
        let roster = load_characters(&code, &format!("{origin}{CALLBACK}"), &region);
        let mut store = self.store.lock().unwrap();
        store.exchanging -= 1;
        let Some(login) = store
            .logins
            .remove(pending)
            .filter(|login| login.expires > now())
        else {
            drop(store);
            return send(
                req,
                303,
                Value::Null,
                Some("/?bnet=expired#opportunities"),
                &[],
            );
        };
        let (Some(characters), Some(key)) = (roster, random_key()) else {
            drop(store);
            return login.redirect(req, "failed", &[clear]);
        };
        store.sessions.remove(sid);
        store.sessions.insert(
            key.clone(),
            Session {
                characters,
                region,
                expires: now() + SESSION_SECONDS,
            },
        );
        drop(store);
        login.redirect(
            req,
            "ok",
            &[clear, self.cookie("session", &key, SESSION_SECONDS)],
        );
    }

    fn begin(&self, req: Request, market: &Market, origin: &str, pending: &str) {
        let (Some(state), Some(key)) = (random_key(), random_key()) else {
            return send(
                req,
                503,
                json!({"error":"Could not start sign-in."}),
                None,
                &[],
            );
        };
        let view = if header(&req, "X-WoW-View") == ["professions"] {
            "professions"
        } else {
            "opportunities"
        };
        let prefix = if req.url().starts_with("/m/") {
            market.prefix.clone()
        } else {
            String::new()
        };
        let redirect = encode(&format!("{origin}{CALLBACK}"));
        let client = encode(&self.client_id);
        let url = format!("https://oauth.battle.net/authorize?client_id={client}&redirect_uri={redirect}&response_type=code&scope=wow.profile&state={state}");
        let mut store = self.store.lock().unwrap();
        store.logins.remove(pending);
        if store.logins.len() >= MAX_ENTRIES || store.sessions.len() >= MAX_ENTRIES {
            drop(store);
            return send(
                req,
                503,
                json!({"error":"Sign-in is busy. Try again later."}),
                None,
                &[],
            );
        }
        store.logins.insert(
            key.clone(),
            Login {
                state,
                region: market.config.region.clone(),
                prefix,
                view,
                expires: now() + LOGIN_SECONDS,
            },
        );
        drop(store);
        send(
            req,
            200,
            json!({"url":url}),
            None,
            &[self.cookie("login", &key, LOGIN_SECONDS)],
        );
    }

    pub fn serve(&self, req: Request, market: &Market, route: &str) {
        let region = &market.config.region;
        let supported = matches!(
            region.as_str(),
            "Forever-US" | "Forever-EU" | "Forever-KR" | "Forever-TW"
        );
        let method = req.method().as_str();
        let sid = self.read_cookie(&req, "session").unwrap_or_default();
        let pending = self.read_cookie(&req, "login").unwrap_or_default();
        let t = now();
        let mut store = self.store.lock().unwrap();
        store.logins.retain(|_, login| login.expires > t);
        store.sessions.retain(|_, session| session.expires > t);
        if route == "/api/characters" && method == "GET" {
            let session = store.sessions.get(&sid);
            let roster = session.filter(|s| s.region == *region);
            let body = json!({
                "enabled": self.origin.is_some() && supported,
                "region": region,
                "signed_in": session.is_some(),
                "session_region": session.map(|s| &s.region),
                "expires_in": session.map(|s| s.expires - t),
                "characters": roster.map(|s| s.characters.as_slice()).unwrap_or_default()
            });
            drop(store);
            return send(req, 200, body, None, &[]);
        }
        drop(store);
        let Some(origin) = self.origin.as_deref() else {
            return send(
                req,
                503,
                json!({"error":"Battle.net login is not configured."}),
                None,
                &[],
            );
        };
        if route == CALLBACK && method == "GET" {
            return self.finish(req, origin, &sid, &pending);
        }
        if method != "POST" || !matches!(route, "/auth/battlenet/login" | "/auth/battlenet/logout")
        {
            return send(req, 405, json!({"error":"Unsupported method"}), None, &[]);
        }
        if header(&req, "Origin") != [origin] || header(&req, "X-WoW-Character") != ["1"] {
            return send(
                req,
                403,
                json!({"error":"Open the dashboard at the registered Battle.net origin."}),
                None,
                &[],
            );
        }
        if route == "/auth/battlenet/logout" {
            let mut store = self.store.lock().unwrap();
            store.logins.remove(&pending);
            store.sessions.remove(&sid);
            drop(store);
            return send(
                req,
                200,
                json!({"signed_in":false}),
                None,
                &[self.cookie("login", "", 0), self.cookie("session", "", 0)],
            );
        }
        if !supported {
            return send(
                req,
                503,
                json!({"error":"Battle.net is unavailable for this region."}),
                None,
                &[],
            );
        }
        self.begin(req, market, origin, &pending);
    }
}
