#!/usr/bin/env python3
import argparse
from contextlib import contextmanager
import gzip
import hashlib
import io
import ipaddress
import json
import os
import re
import sys
import time
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from addon import addon_path, atomic, install
from snapshot import NoMarketData, SAVED_DATABASES, compress, export, fingerprint


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("Server redirected the request")


def endpoint(url, *, exact=False):
    u = urlsplit(url)
    try:
        loopback = ipaddress.ip_address(u.hostname or "").is_loopback
    except ValueError:
        loopback = u.hostname == "localhost"
    if (
        not u.hostname
        or u.username is not None
        or u.password is not None
        or (u.query and not exact)
        or u.fragment
        or not (u.scheme == "https" or u.scheme == "http" and loopback)
    ):
        raise ValueError("Use HTTPS or a loopback HTTP server")
    return url if exact else url.rstrip("/")


def token(*, scanner=True):
    filename = os.environ.get("WOW_UPLOAD_TOKEN_FILE")
    value = (
        Path(filename).read_text().rstrip("\r\n")
        if filename
        else os.environ.get("WOW_UPLOAD_TOKEN", "")
    )
    if (
        not value
        or (scanner and not 32 <= len(value) <= 512)
        or any(not 33 <= ord(c) <= 126 for c in value)
    ):
        raise ValueError("Set WOW_UPLOAD_TOKEN or WOW_UPLOAD_TOKEN_FILE")
    return value


def request(url, secret, body=None, *, allow_empty=False, content_type="application/gzip", scope=None):
    headers = {"Authorization": "Bearer " + secret}
    if scope:
        headers.update({"X-WoW-Region": scope[0], "X-WoW-Market": scope[1]})
    if body is not None:
        headers["Content-Type"] = content_type
    req = Request(url, data=body, headers=headers)
    try:
        with build_opener(NoRedirect()).open(req, timeout=90) as response:
            raw = response.read()
            if allow_empty and not raw:
                return None
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise ValueError("Expected a JSON object from the API")
            return result
    except HTTPError as e:
        raise ValueError(
            f"HTTP {e.code}: {e.read(4096).decode(errors='replace')}"
        ) from e


@contextmanager
def queue_lock(dest):
    # Separate lock file so replacing Queue.lua atomically cannot release the writer lock.
    with dest.with_suffix(".lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            if lock.tell() == 0:
                lock.write(b"0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def write_queue(game, q, b):
    for key in ("region", "market"):
        if q[key] != b[key] or not all(
            ch.isascii() and (ch.isalnum() or ch in " -") for ch in q[key]
        ):
            raise ValueError("Queue scope mismatch")
    if q["upload_revision"] != b["revision"]:
        raise ValueError("Queue revision changed")
    ids = q["items"]
    if (
        not isinstance(ids, list)
        or len(ids) > 250
        or any(type(i) is not int or not 1 <= i <= 0xFFFFFFFF for i in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("Invalid queue item IDs")
    at, end = q["estimate_at"], q["expires_at"]
    if (
        type(at) is not int
        or type(end) is not int
        or (
            ids
            and not (0 < at <= time.time() + 300 and end >= time.time() and end >= at)
        )
        or (not ids and (at or end))
    ):
        raise ValueError("Invalid or expired queue")
    sale_hour = q.get("sale_hour", 0)
    prices = q.get("sale_prices", {})
    if (("sale_hour" in q) != ("sale_prices" in q) or type(sale_hour) is not int
            or not 0 <= sale_hour <= (time.time() + 300) // 3600 or not isinstance(prices, dict)):
        raise ValueError("Invalid sale price history")
    values = {}
    for key, price in prices.items():
        if (not isinstance(key, str) or not re.fullmatch(r"[1-9][0-9]{0,9}", key)
                or int(key) > 0xFFFFFFFF or type(price) not in (int, float)
                or not 0 < price <= 2**53-1):
            raise ValueError("Invalid historical item price")
        values[int(key)] = price
    sales = ",".join(f"[{item}]={values[item]}" for item in sorted(values))
    record = ('{region="%s",market="%s",generatedAt=%d,expiresAt=%d,items={%s},saleHour=%d,salePrices={%s}}'
              % (q["region"], q["market"], at, end, ",".join(map(str, ids)), sale_hour, sales))
    dest = addon_path(game) / "Queue.lua"
    with queue_lock(dest):
        update_queue_file(dest, q["region"] + "/" + q["market"], record, len(ids))


def update_queue_file(dest, key, record, count):
    # Read both legacy and current generated entries when merging other markets.
    previous = dest.read_text(encoding="utf-8") if dest.is_file() else ""
    pattern = (r'\{region="([A-Za-z0-9 -]+)",market="([A-Za-z0-9 -]+)",generatedAt=\d+,'
               r'expiresAt=\d+,items=\{[0-9,]*\}(?:,saleHour=\d+,salePrices=\{[0-9eE.,+=\[\]\-]*\})?\}')
    queues = {entry[1] + "/" + entry[2]: entry[0] for entry in re.finditer(pattern, previous)}
    if queues.get(key) == record:
        return
    queues[key] = record
    lines = ['WowAuctionSyncQueues = {'] + [f'  ["{k}"]={v},' for k,v in sorted(queues.items())]
    lines += ['}', 'WowAuctionSyncQueue = WowAuctionSyncQueues["' + key + '"]', '']
    atomic(dest, "\n".join(lines).encode())
    print(f"Updated queue for {key} ({count} items). Type /reload in game.", flush=True)


def selected_markets(region, market, extra):
    scopes = [(region, market)]
    for entry in filter(None, (v.strip() for v in extra.split(","))):
        pair = entry.split("/", 1) if "/" in entry else (region, entry)
        scopes.append(tuple(v.strip() for v in pair))
    for r, m in scopes:
        if not re.fullmatch(r"Forever-[A-Za-z0-9]+", r) or not re.fullmatch(r"[A-Za-z0-9]+(?:[- ][A-Za-z0-9]+)*-[A-Za-z0-9]+", m):
            raise ValueError(f"Invalid region or market: {r} / {m}")
    return list(dict.fromkeys(scopes))


def read_bundle(path):
    if path.stat().st_size > 32 << 20:
        raise ValueError("Bundle exceeds compressed size limit")
    raw = path.read_bytes()
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as f:
        doc = f.read((128 << 20) + 1)
    if len(doc) > 128 << 20:
        raise ValueError("Expanded bundle exceeds limit")
    return json.loads(doc), raw


def send_bundle(url, secret, raw, bundle, custom, scoped_api):
    scope = bundle["region"], bundle["market"]
    receipt = request(url, secret, raw, allow_empty=bool(custom), scope=scope if scoped_api else None)
    if receipt is not None and receipt.get("revision") != bundle["revision"]:
        raise ValueError("Server acknowledged a different revision")
    snap = bundle["snapshot"]
    checks = {item for capture in bundle.get("targeted", []) for item in capture["listed_units"]}
    summary = f"full-scan items {len(snap.get('prices', {}))}, targeted items {len(checks)}"
    if snap.get("estimate_prices"):
        summary += f", {len(snap['estimate_prices'])} Desktop AppHelper prices"
    status = (receipt or {}).get("status", "uploaded")
    print(f"{status} revision {bundle['revision']} · {summary} for {scope[0]} / {scope[1]}", flush=True)
    return {key: bundle[key] for key in ("region", "market", "revision")}


def sync(args):
    custom = getattr(args, "upload_url", None)
    base = None if custom else endpoint(args.server)
    upload_url = endpoint(custom, exact=True) if custom else base + "/api/scans"
    queue_url = None if custom else base + "/api/scan-queue"
    scoped_api = not custom or urlsplit(upload_url).path.rstrip("/").endswith("/api/scans")
    secret = token(scanner=not custom)
    auction_only = getattr(args, "auction_house_only", False)
    extra = getattr(args, "markets", "")
    if extra is None:
        extra = "" if custom or args.bundle else "Normal-Alliance,Normal-Horde,PvP-Alliance,PvP-Horde"
    scopes = selected_markets(args.region, args.market, extra) if not args.bundle else [(args.region, args.market)]
    previous, accepted, contents = {}, {}, {}

    def signature():
        if args.bundle:
            stat = args.bundle.stat()
            return stat.st_mtime_ns, stat.st_size
        return fingerprint(args.wow_dir, include_apphelper=not auction_only)

    while True:
        try:
            sig = signature()
            if not args.bundle and auction_only and not any(p.name.lower() in SAVED_DATABASES for p, _, _ in sig):
                raise NoMarketData("Waiting for in-game data. Finish /wamsync full or /wamsync roster, then /reload in WoW.")
            cache, errors, missing = {}, [], []
            for key in scopes:
                region, market = key
                try:
                    if previous.get(key) != sig:
                        if args.bundle:
                            bundle, raw = read_bundle(args.bundle)
                        else:
                            bundle = export(sig, region, market, allow_unscoped=region == args.region, cache=cache)
                            if getattr(args, "require_desktop", False) and not bundle["snapshot"].get("estimate_prices"):
                                raise NoMarketData(f"Waiting for Desktop AppHelper prices for {region} / {market}.")
                        if sig != signature():
                            break
                        # A save for another character changes the shared file timestamp.
                        # Keep this market's acknowledged revision until its own observations change.
                        digest = None
                        if len(scopes) > 1 and not args.bundle:
                            if key != scopes[0] and not (bundle["targeted"] or any(bundle["snapshot"].get(field)
                                for field in ("newest_price_at", "estimate_prices", "character_levels", "items"))):
                                raise NoMarketData(f"Waiting for observations for {region} / {market}.")
                            content = json.dumps([bundle["snapshot"], bundle["targeted"]], sort_keys=True, separators=(",", ":"))
                            digest = hashlib.sha256(content.encode()).digest()
                        if digest is None or contents.get(key) != digest:
                            if not args.bundle:
                                raw = compress(bundle)
                            accepted[key] = send_bundle(upload_url, secret, raw, bundle, custom, scoped_api)
                            contents[key] = digest
                        previous[key] = sig
                    if queue_url and key in accepted and args.wow_dir and addon_path(args.wow_dir).is_dir():
                        b = accepted[key]
                        write_queue(args.wow_dir, request(queue_url, secret, scope=(b["region"], b["market"])), b)
                except NoMarketData as e:
                    accepted.pop(key, None)
                    contents.pop(key, None)
                    previous[key] = sig
                    missing.append(str(e))
                except (OSError, HTTPException, ValueError, KeyError, IndexError) as e:
                    if sig != signature():
                        break
                    previous.pop(key, None)
                    contents.pop(key, None)
                    errors.append(f"{region} / {market}: {e}")
            else:
                if errors:
                    raise ValueError("\n".join(errors))
                if not accepted:
                    raise NoMarketData(missing[0] if missing else "Waiting for saved data for the selected markets.")
                if not args.watch:
                    return
                time.sleep(args.poll)
                continue
            # The files changed during export. Start another pass from a consistent fingerprint.
            continue
        except (OSError, HTTPException, ValueError, KeyError, IndexError) as e:
            if not args.watch:
                raise
            print(e, file=sys.stderr, flush=True)
        time.sleep(args.poll)


def main():
    p = argparse.ArgumentParser(description="Install and synchronize WoW Auction Sync")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("install").add_argument("--wow-dir", required=True, type=Path)
    s = sub.add_parser("sync")
    s.add_argument("--wow-dir", type=Path)
    s.add_argument("--bundle", type=Path)
    target = s.add_mutually_exclusive_group()
    target.add_argument(
        "--server", default="http://127.0.0.1:8765", help="Scanner base URL"
    )
    target.add_argument("--upload-url", help="Full HTTPS upload endpoint (upload only)")
    s.add_argument("--region", default="Forever-US")
    s.add_argument("--market", default="Normal-Alliance")
    s.add_argument("--markets", default=os.getenv("WOW_MARKETS"), help="Additional comma-separated markets, optionally prefixed with Forever-REGION/")
    s.add_argument("--watch", action="store_true")
    sources = s.add_mutually_exclusive_group()
    sources.add_argument("--auction-house-only", action="store_true",
                         help="Read saved in-game observations and character data; skip TSM price files")
    sources.add_argument(
        "--require-desktop",
        action="store_true",
        help="Wait for a populated AppHelper book before uploading game files",
    )
    s.add_argument("--poll", type=int, default=15)
    args = p.parse_args()
    if args.command == "install":
        install(args.wow_dir)
    else:
        if (not args.wow_dir and not args.bundle) or args.poll < 1:
            p.error("sync needs --wow-dir or --bundle and a positive polling interval")
        sync(args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, HTTPException, ValueError, KeyError, IndexError) as e:
        sys.exit(str(e))
