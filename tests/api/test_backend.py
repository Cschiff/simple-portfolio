"""API tests for F26 (backend prices) and F30 (unused metrics endpoint)."""

from __future__ import annotations

import gc
import http.client
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "backend"
sys.path.insert(0, str(BACKEND))

import server  # noqa: E402


DUMMY_FINNHUB_KEY = "phase4-dummy-finnhub-key"
DUMMY_COINGECKO_KEY = "phase4-dummy-coingecko-key"


def _json_request(method: str, url: str, payload: dict | None = None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    if payload is not None:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=5) as response:
        body = response.read()
        content_type = response.headers.get("Content-Type", "")
        parsed = json.loads(body.decode("utf-8")) if "json" in content_type else body
        return response.status, parsed


def _raw_get(url: str):
    with urllib.request.urlopen(url, timeout=5) as response:
        return response.status, response.read(), response.headers.get("Content-Type", "")


def _json_error(method: str, url: str, payload: dict | None = None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    if payload is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            body = response.read()
            parsed = json.loads(body.decode("utf-8"))
            return response.status, parsed, response.headers
    except urllib.error.HTTPError as exc:
        body = exc.read()
        parsed = json.loads(body.decode("utf-8")) if body else {}
        return exc.code, parsed, exc.headers


class BackendApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls._db_path = Path(cls._tmpdir.name) / "prices.db"
        cls._old_db = server.DB_PATH
        server.DB_PATH = cls._db_path
        server.init_db()

        cls._old_finnhub = os.environ.get("FINNHUB_API_KEY")
        cls._old_gecko = os.environ.get("COINGECKO_API_KEY")
        os.environ["FINNHUB_API_KEY"] = DUMMY_FINNHUB_KEY
        os.environ["COINGECKO_API_KEY"] = DUMMY_COINGECKO_KEY

        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%s" % cls.port
        cls._thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls._thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls._thread.join(timeout=2)
        server.DB_PATH = cls._old_db
        gc.collect()
        time.sleep(0.05)
        if cls._old_finnhub is None:
            os.environ.pop("FINNHUB_API_KEY", None)
        else:
            os.environ["FINNHUB_API_KEY"] = cls._old_finnhub
        if cls._old_gecko is None:
            os.environ.pop("COINGECKO_API_KEY", None)
        else:
            os.environ["COINGECKO_API_KEY"] = cls._old_gecko
        cls._tmpdir.cleanup()

    def _make_fake_http(self):
        def fake_http_get_json(url, headers=None):
            self.provider_calls.append(url)
            if "api.coingecko.com" not in url and "finnhub.io" not in url:
                raise AssertionError("unexpected provider URL: %s" % url)
            if self.provider_mode == "fail":
                raise RuntimeError("provider unavailable")
            if self.provider_mode == "429":
                raise server.ProviderRateLimitError(
                    "HTTP 429: rate limited (Retry-After: 45)",
                    retry_after="45",
                )
            parsed = urllib.parse.urlparse(url)
            query = urllib.parse.parse_qs(parsed.query)
            if "coingecko.com" in url and parsed.path.endswith("/simple/price"):
                ids = (query.get("ids") or [""])[0].split(",")
                vs = (query.get("vs_currencies") or ["usd"])[0]
                payload = {}
                for coin_id in ids:
                    if coin_id:
                        payload[coin_id] = {vs: 42000.5 if coin_id == "bitcoin" else 12.0}
                return payload
            if "finnhub.io" in url and parsed.path.endswith("/quote"):
                return {"c": 190.25, "t": 1711929600}
            raise AssertionError("unhandled provider URL: %s" % url)

        return fake_http_get_json

    def setUp(self):
        self.provider_mode = "ok"
        self.provider_calls = []
        with sqlite3.connect(server.DB_PATH) as conn:
            conn.execute("DELETE FROM daily_prices")
            conn.commit()

        self._http_patch = patch.object(
            server, "http_get_json", side_effect=self._make_fake_http()
        )
        self._http_patch.start()

    def tearDown(self):
        self._http_patch.stop()

    def test_shipped_bind_address_is_localhost_8000(self):
        self.assertEqual(server.HOST, "127.0.0.1")
        self.assertEqual(server.PORT, 8000)

    def test_f26_serves_static_app_files(self):
        for path, needle, content_type in (
            ("/", b"Finance Portfolios", "text/html"),
            ("/index.html", b"id=\"btn-refresh-prices\"", "text/html"),
            ("/app.js", b"refreshPrices", "javascript"),
            ("/orders.js", b"PortfolioOrders", "javascript"),
            ("/storage.js", b"PortfolioStorage", "javascript"),
            ("/quotes.js", b"PortfolioQuotes", "javascript"),
            ("/styles.css", b".value-static", "text/css"),
        ):
            status, body, ctype = _raw_get(self.base + path)
            self.assertEqual(status, 200, path)
            self.assertIn(needle, body, path)
            self.assertIn(content_type, ctype, path)

    def test_f26_quotes_store_prices_and_reuse_cache_on_provider_failure(self):
        status, payload = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "btc", "provider": "coingecko", "ticker": "bitcoin"},
                    {"id": "aapl", "provider": "finnhub", "ticker": "AAPL"},
                ],
            },
        )
        self.assertEqual(status, 200)
        by_id = {item["id"]: item for item in payload["quotes"]}
        self.assertEqual(by_id["btc"]["price"], 42000.5)
        self.assertEqual(by_id["aapl"]["price"], 190.25)
        self.assertIsNone(by_id["btc"]["error"])
        self.assertTrue(self.provider_calls)
        for url in self.provider_calls:
            self.assertNotIn("backend/.env.dev", url)

        with sqlite3.connect(server.DB_PATH) as conn:
            rows = conn.execute(
                "SELECT provider, ticker, price, currency FROM daily_prices ORDER BY ticker"
            ).fetchall()
        stored = {(row[0], row[1]): row[2] for row in rows}
        self.assertEqual(stored[("coingecko", "bitcoin")], 42000.5)
        self.assertEqual(stored[("finnhub", "AAPL")], 190.25)

        status, history = _json_request(
            "GET",
            self.base + "/api/history?provider=coingecko&ticker=bitcoin",
        )
        self.assertEqual(status, 200)
        self.assertEqual(history["ticker"], "bitcoin")
        self.assertEqual(len(history["points"]), 1)
        self.assertEqual(history["points"][0]["price"], 42000.5)

        self.provider_mode = "fail"
        status, failed = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "btc", "provider": "coingecko", "ticker": "bitcoin"},
                    {"id": "aapl", "provider": "finnhub", "ticker": "AAPL"},
                ],
            },
        )
        self.assertEqual(status, 200)
        failed_by_id = {item["id"]: item for item in failed["quotes"]}
        self.assertEqual(failed_by_id["btc"]["price"], 42000.5)
        self.assertTrue(failed_by_id["btc"]["cached"])
        self.assertIn("Using last stored price.", failed_by_id["btc"]["error"])
        self.assertEqual(failed_by_id["aapl"]["price"], 190.25)
        self.assertTrue(failed_by_id["aapl"]["cached"])
        self.assertIn("Using last stored price.", failed_by_id["aapl"]["error"])
        self.assertEqual(failed_by_id["btc"]["asOf"], server.utc_today())
        self.assertEqual(failed_by_id["aapl"]["asOf"], server.utc_today())

    def test_phase5_cache_reuse_respects_max_age(self):
        status, payload = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "btc", "provider": "coingecko", "ticker": "bitcoin"},
                    {"id": "aapl", "provider": "finnhub", "ticker": "AAPL"},
                ],
            },
        )
        self.assertEqual(status, 200)
        by_id = {item["id"]: item for item in payload["quotes"]}
        self.assertEqual(by_id["btc"]["price"], 42000.5)
        self.assertEqual(by_id["aapl"]["price"], 190.25)

        utc_today = datetime.now(timezone.utc).date()
        within_age = (utc_today - timedelta(days=server.MAX_CACHE_AGE_DAYS)).isoformat()
        too_old = (utc_today - timedelta(days=server.MAX_CACHE_AGE_DAYS + 1)).isoformat()

        with sqlite3.connect(server.DB_PATH) as conn:
            conn.execute(
                "UPDATE daily_prices SET date = ? WHERE provider = ? AND ticker = ?",
                (within_age, "coingecko", "bitcoin"),
            )
            conn.execute(
                "UPDATE daily_prices SET date = ? WHERE provider = ? AND ticker = ?",
                (too_old, "finnhub", "AAPL"),
            )
            conn.commit()

        self.provider_mode = "fail"
        status, failed = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "btc", "provider": "coingecko", "ticker": "bitcoin"},
                    {"id": "aapl", "provider": "finnhub", "ticker": "AAPL"},
                ],
            },
        )
        self.assertEqual(status, 200)
        failed_by_id = {item["id"]: item for item in failed["quotes"]}

        self.assertEqual(failed_by_id["btc"]["price"], 42000.5)
        self.assertTrue(failed_by_id["btc"]["cached"])
        self.assertEqual(failed_by_id["btc"]["asOf"], within_age)
        self.assertIn("Using last stored price.", failed_by_id["btc"]["error"])

        self.assertIsNone(failed_by_id["aapl"]["price"])
        self.assertFalse(failed_by_id["aapl"]["cached"])
        self.assertIn("older than 7 days", failed_by_id["aapl"]["error"])
        self.assertIn(too_old, failed_by_id["aapl"]["error"])
        self.assertNotIn("Using last stored price.", failed_by_id["aapl"]["error"])

        with sqlite3.connect(server.DB_PATH) as conn:
            rows = conn.execute(
                "SELECT provider, ticker, date, price FROM daily_prices ORDER BY ticker"
            ).fetchall()
        stored = {(row[0], row[1]): (row[2], row[3]) for row in rows}
        self.assertEqual(stored[("coingecko", "bitcoin")], (within_age, 42000.5))
        self.assertEqual(stored[("finnhub", "AAPL")], (too_old, 190.25))

    def test_f26_load_env_files_from_temp_dir_not_real_secrets(self):
        real_env = BACKEND / ".env.dev"
        with tempfile.TemporaryDirectory() as tmp:
            temp_root = Path(tmp)
            (temp_root / ".env.dev").write_text(
                "PHASE4_FAKE_ENV_KEY=from-temp-env-dev\n",
                encoding="utf-8",
            )
            old_root = server.ROOT
            old_value = os.environ.pop("PHASE4_FAKE_ENV_KEY", None)
            try:
                server.ROOT = temp_root
                loaded = server.load_env_files()
                self.assertEqual(loaded, [".env.dev"])
                self.assertEqual(os.environ.get("PHASE4_FAKE_ENV_KEY"), "from-temp-env-dev")
                self.assertNotEqual(server.ROOT, BACKEND)
                if real_env.exists():
                    # Isolation check only: the loader used the temp dir, not this path.
                    self.assertFalse((server.ROOT / ".env.dev").samefile(real_env))
            finally:
                server.ROOT = old_root
                os.environ.pop("PHASE4_FAKE_ENV_KEY", None)
                if old_value is not None:
                    os.environ["PHASE4_FAKE_ENV_KEY"] = old_value

    def test_f30_metrics_uses_quantity_times_entry_price(self):
        status, payload = _json_request(
            "POST",
            self.base + "/api/metrics",
            {
                "currency": "USD",
                "holdings": [
                    {
                        "id": "abc",
                        "name": "ABC",
                        "quantity": 5,
                        "entryPrice": 120,
                        "lastPrice": 130,
                        "value": 0,
                    },
                    {
                        "id": "cash",
                        "name": "Cash",
                        "value": 200,
                    },
                ],
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["currency"], "USD")
        self.assertEqual(payload["marketValue"], 5 * 130 + 200)
        self.assertEqual(payload["costBasis"], 5 * 120)
        self.assertEqual(payload["pnl"], 5 * 130 - 5 * 120)
        self.assertAlmostEqual(payload["pnlPercent"], (50 / 600) * 100)
        by_id = {item["id"]: item for item in payload["holdings"]}
        self.assertEqual(by_id["abc"]["marketValue"], 650)
        self.assertEqual(by_id["abc"]["costBasis"], 600)
        self.assertEqual(by_id["abc"]["pnl"], 50)
        self.assertEqual(by_id["cash"]["marketValue"], 200)
        self.assertIsNone(by_id["cash"]["costBasis"])
        self.assertIsNone(by_id["cash"]["pnl"])

    def test_f30_ui_source_does_not_call_metrics(self):
        app_js = (REPO / "app.js").read_text(encoding="utf-8")
        self.assertNotIn("/api/metrics", app_js)
        self.assertNotIn("api/metrics", app_js)

    def test_phase1_finnhub_dedupes_duplicate_tickers(self):
        status, payload = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "a1", "provider": "finnhub", "ticker": "AAPL"},
                    {"id": "a2", "provider": "finnhub", "ticker": "aapl"},
                    {"id": "m1", "provider": "finnhub", "ticker": "MSFT"},
                    {"id": "btc", "provider": "coingecko", "ticker": "bitcoin"},
                    {"id": "btc2", "provider": "coingecko", "ticker": "bitcoin"},
                ],
            },
        )
        self.assertEqual(status, 200)
        by_id = {item["id"]: item for item in payload["quotes"]}
        self.assertEqual(by_id["a1"]["price"], 190.25)
        self.assertEqual(by_id["a2"]["price"], 190.25)
        self.assertEqual(by_id["m1"]["price"], 190.25)
        self.assertEqual(by_id["btc"]["price"], 42000.5)
        self.assertEqual(by_id["btc2"]["price"], 42000.5)

        finnhub_quote_urls = [
            url
            for url in self.provider_calls
            if "finnhub.io" in url and "/quote" in url
        ]
        symbols = []
        for url in finnhub_quote_urls:
            query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            symbols.append((query.get("symbol") or [""])[0].upper())
        self.assertEqual(sorted(symbols), ["AAPL", "MSFT"])

        gecko_urls = [
            url
            for url in self.provider_calls
            if "coingecko.com" in url and "/simple/price" in url
        ]
        self.assertEqual(len(gecko_urls), 1)

    def test_phase1_http_429_is_hard_error_with_retry_after(self):
        self.provider_mode = "429"
        status, payload = _json_request(
            "POST",
            self.base + "/api/quotes",
            {
                "currency": "USD",
                "quotes": [
                    {"id": "a1", "provider": "finnhub", "ticker": "AAPL"},
                    {"id": "a2", "provider": "finnhub", "ticker": "AAPL"},
                ],
            },
        )
        self.assertEqual(status, 200)
        by_id = {item["id"]: item for item in payload["quotes"]}
        for asset_id in ("a1", "a2"):
            self.assertTrue(by_id[asset_id].get("rateLimited"))
            self.assertFalse(by_id[asset_id].get("timeout"))
            self.assertEqual(by_id[asset_id].get("retryAfter"), "45")
            self.assertIn("Retry-After: 45", by_id[asset_id]["error"])
        finnhub_quote_urls = [
            url
            for url in self.provider_calls
            if "finnhub.io" in url and "/quote" in url
        ]
        self.assertEqual(len(finnhub_quote_urls), 1)

    def _lookup_http(self, url, headers=None):
        self.provider_calls.append(url)
        if self.provider_mode == "fail":
            raise RuntimeError("provider unavailable")
        if self.provider_mode == "429":
            raise server.ProviderRateLimitError(
                "HTTP 429: rate limited (Retry-After: 45)",
                retry_after="45",
            )
        if self.provider_mode == "timeout":
            raise server.ProviderTimeoutError("Provider request timed out")
        parsed = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qs(parsed.query)
        if "coingecko.com" in url and parsed.path.endswith("/simple/price"):
            ids = (query.get("ids") or [""])[0].split(",")
            payload = {}
            for coin_id in ids:
                if coin_id == "bitcoin":
                    payload[coin_id] = {"usd": 42000.5}
            return payload
        if "coingecko.com" in url and parsed.path.endswith("/search"):
            q = (query.get("query") or [""])[0].lower()
            if q == "bitcoin":
                return {
                    "coins": [
                        {"id": "bitcoin", "name": "Bitcoin", "symbol": "btc"}
                    ]
                }
            return {
                "coins": [
                    {"id": "bitconnect", "name": "BitConnect", "symbol": "bcc"}
                ]
            }
        if "finnhub.io" in url and parsed.path.endswith("/search"):
            symbol = (query.get("q") or [""])[0].upper()
            if symbol == "AAPL":
                return {
                    "result": [
                        {"symbol": "AAPL", "description": "Apple Inc"}
                    ]
                }
            return {
                "result": [
                    {"symbol": "AAP", "description": "Advance Auto Parts"}
                ]
            }
        raise AssertionError("unhandled lookup URL: %s" % url)

    def test_phase4_lookup_taxonomy(self):
        with patch.object(server, "http_get_json", side_effect=self._lookup_http):
            status, valid = _json_request(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=AAPL",
            )
            self.assertEqual(status, 200)
            self.assertTrue(valid["valid"])
            self.assertEqual(valid["ticker"], "AAPL")
            self.assertNotIn("errorClass", valid)

            status, invalid = _json_request(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=ZZZZ",
            )
            self.assertEqual(status, 200)
            self.assertFalse(invalid["valid"])
            self.assertEqual(invalid["errorClass"], "invalid_symbol")
            self.assertIn("No Finnhub symbol", invalid["error"])
            self.assertTrue(invalid.get("suggestions"))

            status, gecko_bad = _json_request(
                "GET",
                self.base + "/api/lookup?provider=coingecko&ticker=not-a-coin",
            )
            self.assertEqual(status, 200)
            self.assertFalse(gecko_bad["valid"])
            self.assertEqual(gecko_bad["errorClass"], "invalid_symbol")

            self.provider_mode = "fail"
            status, provider_err = _json_request(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=AAPL",
            )
            self.assertEqual(status, 200)
            self.assertFalse(provider_err["valid"])
            self.assertEqual(provider_err["errorClass"], "provider_error")

            self.provider_mode = "429"
            status, limited = _json_request(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=AAPL",
            )
            self.assertEqual(status, 200)
            self.assertFalse(limited["valid"])
            self.assertEqual(limited["errorClass"], "rate_limited")
            self.assertEqual(limited.get("retryAfter"), "45")

            self.provider_mode = "timeout"
            status, timed = _json_request(
                "GET",
                self.base + "/api/lookup?provider=coingecko&ticker=bitcoin",
            )
            self.assertEqual(status, 200)
            self.assertFalse(timed["valid"])
            self.assertEqual(timed["errorClass"], "timeout")

        old_key = os.environ.get("FINNHUB_API_KEY")
        os.environ.pop("FINNHUB_API_KEY", None)
        try:
            status, missing = _json_request(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=AAPL",
            )
            self.assertEqual(status, 200)
            self.assertFalse(missing["valid"])
            self.assertEqual(missing["errorClass"], "config")
            self.assertIn("FINNHUB_API_KEY", missing["error"])
        finally:
            if old_key is None:
                os.environ.pop("FINNHUB_API_KEY", None)
            else:
                os.environ["FINNHUB_API_KEY"] = old_key

    def test_phase7_forced_handler_exception_returns_json_500(self):
        with patch.object(server, "handle_lookup", side_effect=RuntimeError("forced lookup crash")):
            status, payload, headers = _json_error(
                "GET",
                self.base + "/api/lookup?provider=finnhub&ticker=AAPL",
            )
        self.assertEqual(status, 500)
        self.assertIn("json", headers.get("Content-Type", ""))
        self.assertEqual(payload.get("error"), "forced lookup crash")

        with patch.object(server, "handle_quotes", side_effect=RuntimeError("forced quotes crash")):
            status, payload, headers = _json_error(
                "POST",
                self.base + "/api/quotes",
                {"currency": "USD", "quotes": []},
            )
        self.assertEqual(status, 500)
        self.assertIn("json", headers.get("Content-Type", ""))
        self.assertEqual(payload.get("error"), "forced quotes crash")

        status, health = _json_request("GET", self.base + "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])

    def test_phase7_oversized_post_rejected_without_hanging(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            conn.putrequest("POST", "/api/quotes")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", str(server.MAX_JSON_BODY_BYTES + 1))
            conn.endheaders()
            # Intentionally omit the body: the server must reject from Content-Length.
            response = conn.getresponse()
            body = response.read()
        finally:
            conn.close()
        self.assertEqual(response.status, 413)
        payload = json.loads(body.decode("utf-8"))
        self.assertIn("error", payload)
        self.assertIn("too large", payload["error"].lower())

        status, health = _json_request("GET", self.base + "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])

    def test_phase7_sqlite_closes_and_sets_busy_timeout(self):
        conn = server.connect()
        try:
            timeout = conn.execute("PRAGMA busy_timeout").fetchone()[0]
            self.assertEqual(int(timeout), server.SQLITE_BUSY_TIMEOUT_MS)
        finally:
            conn.close()

        with server.db_connection() as held:
            held.execute("SELECT 1")
        with self.assertRaises(sqlite3.ProgrammingError):
            held.execute("SELECT 1")

        status, payload = _json_request(
            "GET",
            self.base + "/api/history?provider=coingecko&ticker=bitcoin",
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["ticker"], "bitcoin")

    def test_phase7_cors_allows_served_origin(self):
        self.assertEqual(server.ALLOWED_ORIGIN, "http://127.0.0.1:8000")
        request = urllib.request.Request(self.base + "/api/health")
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(
                response.headers.get("Access-Control-Allow-Origin"),
                "http://127.0.0.1:8000",
            )
            self.assertNotEqual(response.headers.get("Access-Control-Allow-Origin"), "*")

        options = urllib.request.Request(self.base + "/api/quotes", method="OPTIONS")
        with urllib.request.urlopen(options, timeout=5) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(
                response.headers.get("Access-Control-Allow-Origin"),
                "http://127.0.0.1:8000",
            )


if __name__ == "__main__":
    unittest.main()
