import base64
import gzip
import importlib.util
import io
import json
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit


module = importlib.util.spec_from_file_location(
    "battlenet", Path(__file__).resolve().parents[1] / "src/service/battlenet.py")
battlenet = importlib.util.module_from_spec(module)
module.loader.exec_module(battlenet)

LOGIN = {"code": "once+only&test", "region": "Forever-US",
         "redirect_uri": "https://dashboard.example/auth/battlenet/callback"}


def response(data, compress=False):
    raw = json.dumps(data).encode()
    stream = io.BytesIO(gzip.compress(raw) if compress else raw)
    stream.headers = {"Content-Encoding": "gzip"} if compress else {}
    return stream


def error(status):
    return HTTPError("https://example.invalid/", status, "private-error-text", {}, None)


@patch.dict("os.environ", WOW_BLIZZARD_CLIENT_ID="test-client", WOW_BLIZZARD_CLIENT_SECRET="secret")
class BattleNetTests(unittest.TestCase):
    def test_user_token_and_forever_character_professions(self):
        roster = {"wow_accounts": [
            {"id": 10, "characters": [
                {"id": 100, "name": "Pröud", "surname": "Mage", "level": 31,
                 "faction": {"type": "ALLIANCE"}, "playable_class": {"name": "Mage"},
                 "protected_character": {"href": "https://example.invalid/private"}}]},
            {"id": 11, "characters": [
                {"id": 101, "name": "Young", "surname": "Alt", "level": 4,
                 "faction": {"type": "HORDE"}, "ruleset": {"id": 15}}]}]}
        data = {
            "/token": {"access_token": "user-token", "scope": "openid wow.profile"},
            "/profile/user/wow": roster,
            "/profile/wow/character/pr%C3%B6ud-mage/professions": {
                "character": {"id": 100},
                "primaries": [{"profession": {"name": "Tailoring"},
                               "tiers": [{"skill_points": 125, "max_skill_points": 225,
                                          "known_recipes": [{"name": "Extra data"}]}]}],
                "secondaries": [{"profession": {"name": {"en_US": "Cooking"}},
                                 "skill_points": 50, "max_skill_points": 75}]},
            "/profile/wow/character/pr%C3%B6ud-mage": {"id": 100, "level": 32, "ruleset": {"id": 2}},
        }

        def open_request(request, timeout):
            self.assertTrue(0 < timeout <= 6)
            uri = urlsplit(request.full_url)
            if uri.path == "/token":
                self.assertEqual(request.full_url, "https://oauth.battle.net/token")
                credentials = base64.b64encode(b"test-client:secret").decode()
                self.assertEqual(request.get_header("Authorization"), "Basic " + credentials)
                self.assertEqual(parse_qs(request.data.decode()), {
                    "grant_type": ["authorization_code"], "code": [LOGIN["code"]],
                    "redirect_uri": [LOGIN["redirect_uri"]]})
            else:
                self.assertEqual((uri.scheme, uri.netloc), ("https", "us.api.blizzard.com"))
                self.assertEqual(parse_qs(uri.query), {"namespace": ["profile-forever-us"], "locale": ["en_US"]})
                self.assertEqual(request.get_header("Authorization"), "Bearer user-token")
            if uri.path == "/profile/wow/character/young-alt/professions":
                raise error(404)
            return response(data[uri.path], compress=True)

        opener = Mock()
        opener.open.side_effect = open_request
        result = battlenet.fetch(LOGIN, opener)
        self.assertEqual(opener.open.call_count, 5)
        self.assertEqual(result, {"characters": [
            {"id": 100, "name": "Pröud Mage", "level": 32, "class": "Mage", "faction": "Alliance",
             "ruleset": "Normal", "professions": {"Tailoring": 125, "Cooking": 50}},
            {"id": 101, "name": "Young Alt", "level": 4, "class": None, "faction": "Horde",
             "ruleset": "Roleplay PvP", "professions": None},
        ]})

    def test_missing_roster_and_revoked_access_are_distinct(self):
        opener = Mock()
        for status in (404, 401, 429):
            opener.open.side_effect = [response({"access_token": "user-token"}), error(status)]
            if status == 404:
                self.assertEqual(battlenet.fetch(LOGIN, opener), {"characters": []})
            else:
                with self.assertRaises(HTTPError):
                    battlenet.fetch(LOGIN, opener)

    def test_profile_mismatch_and_unavailable_details(self):
        character = {"name": "Example", "surname": "Alt", "id": 7, "ruleset": {"name": "PvP"},
                     "level": 20, "playable_class": {"name": "Hunter"}, "faction": {"type": "HORDE"}}
        for details, expected in [
            (response({"character": {"id": 7}}), {}),
            (response({"character": {"id": 7}, "primaries": [
                {"profession": {"name": "Mining"}, "max_skill_points": 300}]}), None),
            (response({"character": {"id": 8}, "primaries": [
                {"profession": {"name": "Mining"}, "skill_points": 250}]}), None),
            (error(503), None), (TimeoutError(), None),
        ]:
            opener = Mock()
            opener.open.side_effect = [response({"access_token": "user-token"}),
                                       response({"wow_accounts": [{"characters": [character]}]}), details]
            result = battlenet.fetch(dict(LOGIN, region="Forever-EU"), opener)
            self.assertEqual(result["characters"][0]["professions"], expected)
            self.assertEqual(result["characters"][0]["ruleset"], "PvP")
            self.assertIn("namespace=profile-forever-eu", opener.open.call_args.args[0].full_url)

    def test_bad_scope_or_unsupported_region_avoids_account_request(self):
        opener = Mock()
        with self.assertRaises(KeyError):
            battlenet.fetch(dict(LOGIN, region="Forever-other"), opener)
        opener.open.assert_not_called()
        opener.open.return_value = response({"access_token": "fake", "scope": "openid"})
        with self.assertRaises(ValueError):
            battlenet.fetch(LOGIN, opener)
        self.assertEqual(opener.open.call_count, 1)

    def test_deadline_and_decompressed_size_limit(self):
        opener = Mock()
        with self.assertRaises(TimeoutError):
            battlenet.request_json(opener, None, time.monotonic() - 1, 100)
        opener.open.assert_not_called()
        opener.open.return_value = response({"payload": "x" * 2000}, compress=True)
        with self.assertRaises(ValueError):
            battlenet.request_json(opener, None, time.monotonic() + 2, 100)

    def test_failure_does_not_print_credentials_or_provider_errors(self):
        stdin = io.TextIOWrapper(io.BytesIO(json.dumps(LOGIN).encode()))
        with patch.object(sys, "stdin", stdin), patch.object(sys, "stdout", io.StringIO()) as stdout, \
                patch.object(sys, "stderr", io.StringIO()) as stderr, patch.object(battlenet, "build_opener") as build:
            build.return_value.open.side_effect = error(403)
            self.assertEqual(battlenet.main(), 1)
            self.assertEqual((stdout.getvalue(), stderr.getvalue()), ("", ""))
