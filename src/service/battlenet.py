"""Exchange a one-time Battle.net code for a minimal WoW Forever roster.

The server embeds this file and runs it once per sign-in. The authorization
code arrives on stdin. Tokens and raw account documents stay in this process.
"""

import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
from http.client import HTTPException
import json
import os
import sys
from threading import Event, Timer
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zlib


REGIONS = {"Forever-US": "us", "Forever-EU": "eu", "Forever-KR": "kr", "Forever-TW": "tw"}
RULESETS = {1: "PvP", 2: "Normal", 3: "Roleplay", 15: "Roleplay PvP"}
MAX_CHARACTERS = 256
TIME_BUDGET = 20


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_json(opener, request, deadline, limit):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    try:
        response = opener.open(request, timeout=min(6, remaining))
    except HTTPError as error:
        error.close()
        raise
    with response:
        stream = response
        if response.headers.get("Content-Encoding", "").lower() == "gzip":
            stream = gzip.GzipFile(fileobj=response)
        body = stream.read(limit + 1)
    if len(body) > limit:
        raise ValueError("Oversized response")
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError("Invalid response")
    return data


def exchange_code(args, opener, deadline):
    client_id = os.environ["WOW_BLIZZARD_CLIENT_ID"].strip()
    secret = os.environ["WOW_BLIZZARD_CLIENT_SECRET"].strip()
    if not client_id or not secret or not args["code"] or not args["redirect_uri"]:
        raise ValueError("Missing OAuth parameters")
    credentials = base64.b64encode(f"{client_id}:{secret}".encode()).decode("ascii")
    body = urlencode({"grant_type": "authorization_code", "code": args["code"],
                      "redirect_uri": args["redirect_uri"]}).encode()
    auth = Request("https://oauth.battle.net/token", data=body,
                   headers={"Authorization": "Basic " + credentials})
    result = request_json(opener, auth, deadline, 65536)
    token = result.get("access_token")
    if not isinstance(token, str) or not token.isascii() or not token.isprintable() or not token.strip():
        raise ValueError("Missing token")
    if "scope" in result and "wow.profile" not in result["scope"].split():
        raise ValueError("Missing character permission")
    return token


def text(value):
    if isinstance(value, dict):
        value = value.get("en_US") or value.get("en_GB")
    if isinstance(value, str) and value.isprintable() and len(value) <= 96:
        return value.strip() or None
    return None


def attributes(row):
    faction = row.get("faction") or {}
    side = faction.get("type") or text(faction.get("name"))
    ruleset = row.get("ruleset") or {}
    rule = RULESETS.get(ruleset.get("id")) or text(ruleset.get("name"))
    level = row.get("level")
    return {
        "level": level if type(level) is int and 0 < level <= 255 else None,
        "class": text((row.get("playable_class") or row.get("character_class") or {}).get("name")),
        "faction": {"ALLIANCE": "Alliance", "HORDE": "Horde"}.get((side or "").upper()),
        "ruleset": rule if rule in RULESETS.values() else None,
    }


def profession_ranks(document):
    ranks = {}
    has_entries = False
    for group in ("primaries", "secondaries"):
        for entry in document.get(group, []):
            has_entries = True
            name = text((entry.get("profession") or {}).get("name"))
            # Forever normally has one skill tier. Some professions report
            # their points directly on the profession instead.
            points = [entry.get("skill_points")]
            points.extend(tier.get("skill_points") for tier in entry.get("tiers") or [])
            for rank in points:
                if name and type(rank) is int and 0 < rank <= 65535:
                    ranks[name] = max(ranks.get(name, 0), rank)
    # A profession without any reported skill points cannot establish rank.
    return None if has_entries and not ranks else ranks


def fetch(args, opener):
    region = REGIONS[args["region"]]
    deadline = time.monotonic() + TIME_BUDGET
    token = exchange_code(args, opener, deadline)
    throttled = Event()

    def profile(path):
        # Build every URL locally. Account documents also contain links to
        # protected resources that aren't needed for the opportunity filters.
        query = f"namespace=profile-forever-{region}&locale=en_US"
        url = f"https://{region}.api.blizzard.com/profile/{path}?{query}"
        request = Request(url, headers={"Authorization": "Bearer " + token, "Accept-Encoding": "gzip"})
        return request_json(opener, request, deadline, 4 << 20)

    try:
        roster = profile("user/wow")
    except HTTPError as error:
        if error.code == 404:
            return {"characters": []}
        raise

    characters = {}
    for account in roster["wow_accounts"]:
        for row in account.get("characters", []):
            character_id = row.get("id")
            first, last = text(row.get("name")), text(row.get("surname"))
            if not first or type(character_id) is not int or not 0 < character_id < 2**53:
                continue
            name = first + " " + last if last else first
            characters[character_id] = {"id": character_id, "name": name, **attributes(row),
                                        "professions": None}
            if len(characters) > MAX_CHARACTERS:
                raise ValueError("Oversized roster")

    def enrich(character):
        slug = quote(character["name"].lower().replace(" ", "-"), safe="")
        path = "wow/character/" + slug
        for suffix in ("/professions", ""):
            if throttled.is_set() or time.monotonic() >= deadline:
                return
            if not suffix and all(character.get(field) for field in ("ruleset", "faction", "level", "class")):
                return
            try:
                document = profile(path + suffix)
                ref = document["character"] if suffix else document
                if ref.get("id") != character["id"]:
                    return
                for field, value in attributes(ref).items():
                    if value is not None:
                        character[field] = value
                if suffix:
                    character["professions"] = profession_ranks(document)
            except HTTPError as error:
                if error.code in (401, 429, 503):
                    throttled.set()
                if error.code == 404:
                    return
            except (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError, EOFError, zlib.error):
                # Missing or stale public profiles must not remove characters
                # from the private account roster.
                continue

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(enrich, characters.values()))
    return {"characters": list(characters.values())}


def main():
    # A socket timeout alone does not bound DNS lookup or a trickling reply.
    watchdog = Timer(TIME_BUDGET + 5, os._exit, args=(1,))
    watchdog.daemon = True
    watchdog.start()
    try:
        raw = sys.stdin.buffer.read(16385)
        if len(raw) > 16384:
            return 1
        result = fetch(json.loads(raw), build_opener(NoRedirect()))
        json.dump(result, sys.stdout, separators=(",", ":"))
        return 0
    except Exception:
        # urllib exceptions and provider error documents may contain secrets.
        return 1
    finally:
        watchdog.cancel()


if __name__ == "__main__":
    sys.exit(main())
