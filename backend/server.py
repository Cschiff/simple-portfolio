from __future__ import annotations

import json
import os
import socket
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class ProviderTimeoutError(RuntimeError):
    """Provider request timed out — client may retry (F25)."""


class ProviderRateLimitError(RuntimeError):
    """HTTP 429 from a quote/lookup provider — hard error; do not retry (F25)."""

    def __init__(self, message: str, retry_after: str | None = None):
        super().__init__(message)
        self.retry_after = retry_after


ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
DB_PATH = ROOT / "data" / "prices.db"
COINGECKO_URL = "https://api.coingecko.com/api/v3/simple/price"
COINGECKO_SEARCH_URL = "https://api.coingecko.com/api/v3/search"
FINNHUB_URL = "https://finnhub.io/api/v1/quote"
FINNHUB_SEARCH_URL = "https://finnhub.io/api/v1/search"
HOST = "127.0.0.1"
PORT = 8000
# UI is served from this process; do not advertise a wildcard CORS origin.
ALLOWED_ORIGIN = "http://%s:%s" % (HOST, PORT)
# Max concurrent Finnhub /quote calls per POST /api/quotes (Phase 1).
FINNHUB_WORKERS = 3
# Reuse SQLite fallback prices only when the stored UTC date is within this many days.
MAX_CACHE_AGE_DAYS = 7
# Cap JSON POST bodies (quotes/metrics). Portfolio files stay well under this.
MAX_JSON_BODY_BYTES = 1 * 1024 * 1024
# Wait this long for a locked SQLite database before failing the request.
SQLITE_BUSY_TIMEOUT_MS = 3000


class JsonBodyError(Exception):
    """Client JSON body rejected (size, Content-Length, or parse)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def load_env(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def load_env_files() -> list[str]:
    loaded = []
    for name in (".env", ".env.dev", ".env.local"):
        path = ROOT / name
        if path.exists():
            load_env(path)
            loaded.append(name)
    return loaded


def utc_today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=SQLITE_BUSY_TIMEOUT_MS / 1000)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = %d" % SQLITE_BUSY_TIMEOUT_MS)
    return conn


@contextmanager
def db_connection():
    """Open a SQLite connection and always close it (the sqlite3 context manager does not)."""
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()


def init_db() -> None:
    with db_connection() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_prices (
                provider TEXT NOT NULL,
                ticker TEXT NOT NULL,
                date TEXT NOT NULL,
                price REAL NOT NULL,
                currency TEXT NOT NULL,
                PRIMARY KEY (provider, ticker, date)
            )
            """
        )
        conn.commit()


def json_body(handler: BaseHTTPRequestHandler) -> dict:
    raw_length = handler.headers.get("Content-Length", "0")
    try:
        length = int(raw_length)
    except (TypeError, ValueError) as exc:
        raise JsonBodyError(400, "Invalid Content-Length") from exc
    if length < 0:
        raise JsonBodyError(400, "Invalid Content-Length")
    if length > MAX_JSON_BODY_BYTES:
        # Reject from the header so a huge body cannot stall the handler thread.
        handler.close_connection = True
        raise JsonBodyError(413, "Request body too large")
    raw = handler.rfile.read(length) if length else b"{}"
    if not raw:
        return {}
    try:
        return json.loads(raw.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise JsonBodyError(400, "Invalid JSON") from exc


def send_json(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    data = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type")
    handler.end_headers()
    handler.wfile.write(data)


def send_file(handler: BaseHTTPRequestHandler, path: Path, content_type: str) -> None:
    data = path.read_bytes()
    handler.send_response(200)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    handler.wfile.write(data)


def normalize_ticker(provider: str, ticker: str) -> str:
    value = (ticker or "").strip()
    if provider == "coingecko":
        return value.lower()
    if provider == "finnhub":
        return value.upper()
    return value


def store_price(provider: str, ticker: str, price: float, currency: str) -> None:
    with db_connection() as conn:
        conn.execute(
            """
            INSERT INTO daily_prices (provider, ticker, date, price, currency)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(provider, ticker, date) DO UPDATE SET
                price = excluded.price,
                currency = excluded.currency
            """,
            (provider, ticker, utc_today(), price, currency),
        )
        conn.commit()


def stored_quote_age_days(as_of: str) -> int | None:
    """Calendar-day age of a stored YYYY-MM-DD quote versus UTC today."""
    text = str(as_of or "").strip()[:10]
    try:
        stored = date.fromisoformat(text)
    except ValueError:
        return None
    return (datetime.now(timezone.utc).date() - stored).days


def cache_reusable(as_of: str, max_age_days: int = MAX_CACHE_AGE_DAYS) -> bool:
    age = stored_quote_age_days(as_of)
    return age is not None and age <= max_age_days


def latest_stored(
    provider: str, ticker: str, max_age_days: int | None = None
) -> dict | None:
    with db_connection() as conn:
        row = conn.execute(
            """
            SELECT price, currency, date
            FROM daily_prices
            WHERE provider = ? AND ticker = ?
            ORDER BY date DESC
            LIMIT 1
            """,
            (provider, ticker),
        ).fetchone()
    if not row:
        return None
    payload = {
        "price": row["price"],
        "currency": row["currency"],
        "asOf": row["date"],
        "cached": True,
    }
    if max_age_days is not None and not cache_reusable(payload["asOf"], max_age_days):
        return None
    return payload


def is_timeout_exception(exc: BaseException) -> bool:
    if isinstance(exc, (TimeoutError, socket.timeout, ProviderTimeoutError)):
        return True
    if isinstance(exc, urllib.error.URLError):
        reason = exc.reason
        if isinstance(reason, (TimeoutError, socket.timeout)):
            return True
        text = str(reason).lower()
        return "timed out" in text or "timeout" in text
    text = str(exc).lower()
    return "timed out" in text or "timeout" in text


def http_get_json(url: str, headers: dict | None = None) -> dict:
    request = urllib.request.Request(url, headers=headers or {"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read()
        try:
            return json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise RuntimeError("Provider returned invalid JSON") from exc
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        if exc.code == 429:
            retry_after = None
            if exc.headers:
                retry_after = exc.headers.get("Retry-After") or exc.headers.get("retry-after")
            message = f"HTTP 429: {detail[:200]}" if detail.strip() else "HTTP 429: rate limited"
            if retry_after:
                message = f"{message} (Retry-After: {retry_after})"
            raise ProviderRateLimitError(message, retry_after=retry_after) from exc
        raise RuntimeError(f"HTTP {exc.code}: {detail[:200]}") from exc
    except urllib.error.URLError as exc:
        if is_timeout_exception(exc):
            raise ProviderTimeoutError("Provider request timed out") from exc
        raise RuntimeError(str(exc.reason)) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise ProviderTimeoutError("Provider request timed out") from exc


def coingecko_headers() -> dict[str, str]:
    headers = {"Accept": "application/json"}
    api_key = os.getenv("COINGECKO_API_KEY", "").strip()
    if api_key:
        headers["x-cg-demo-api-key"] = api_key
    return headers


def fetch_coingecko(tickers: list[str], currency: str) -> dict[str, dict]:
    ids = ",".join(sorted(set(tickers)))
    if not ids:
        return {}
    params = urllib.parse.urlencode({"ids": ids, "vs_currencies": currency.lower()})
    payload = http_get_json(f"{COINGECKO_URL}?{params}", coingecko_headers())
    results = {}
    vs = currency.lower()
    for ticker in tickers:
        price = payload.get(ticker, {}).get(vs)
        if isinstance(price, (int, float)):
            results[ticker] = {"price": float(price), "currency": currency.upper()}
    return results


def fetch_finnhub(ticker: str) -> dict:
    api_key = os.getenv("FINNHUB_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing FINNHUB_API_KEY in backend/.env or backend/.env.dev")
    params = urllib.parse.urlencode({"symbol": ticker, "token": api_key})
    payload = http_get_json(f"{FINNHUB_URL}?{params}")
    price = payload.get("c")
    if not isinstance(price, (int, float)) or price <= 0:
        raise RuntimeError(f"No Finnhub price for {ticker}")
    as_of = payload.get("t")
    return {
        "price": float(price),
        "currency": "USD",
        "asOf": datetime.fromtimestamp(as_of, tz=timezone.utc).isoformat() if as_of else utc_today(),
    }


def coin_suggestion(coin: dict) -> dict:
    return {
        "id": coin.get("id") or "",
        "name": coin.get("name") or "",
        "symbol": str(coin.get("symbol") or "").upper(),
    }


def lookup_coingecko(ticker: str) -> dict:
    ticker = ticker.lower()
    params = urllib.parse.urlencode({"ids": ticker, "vs_currencies": "usd"})
    payload = http_get_json(f"{COINGECKO_URL}?{params}", coingecko_headers())
    if ticker in payload and isinstance(payload[ticker].get("usd"), (int, float)):
        return {
            "valid": True,
            "provider": "coingecko",
            "ticker": ticker,
            "name": ticker,
        }
    search = http_get_json(
        f"{COINGECKO_SEARCH_URL}?{urllib.parse.urlencode({'query': ticker})}",
        coingecko_headers(),
    )
    coins = search.get("coins") or []
    exact_id = next(
        (coin for coin in coins if str(coin.get("id") or "").lower() == ticker),
        None,
    )
    if exact_id:
        return {
            "valid": True,
            "provider": "coingecko",
            "ticker": exact_id.get("id"),
            "name": exact_id.get("name"),
            "symbol": str(exact_id.get("symbol") or "").upper(),
        }
    symbol_matches = [
        coin for coin in coins if str(coin.get("symbol") or "").lower() == ticker
    ]
    if len(symbol_matches) == 1:
        match = symbol_matches[0]
        return {
            "valid": True,
            "provider": "coingecko",
            "ticker": match.get("id"),
            "name": match.get("name"),
            "symbol": str(match.get("symbol") or "").upper(),
        }
    return {
        "valid": False,
        "provider": "coingecko",
        "ticker": ticker,
        "errorClass": "invalid_symbol",
        "error": f"No CoinGecko coin id '{ticker}'. Use the API id (bitcoin), not the symbol, unless it is unique.",
        "suggestions": [coin_suggestion(coin) for coin in coins[:5]],
    }


def lookup_finnhub(ticker: str) -> dict:
    ticker = ticker.upper()
    api_key = os.getenv("FINNHUB_API_KEY", "").strip()
    if not api_key:
        return {
            "valid": False,
            "provider": "finnhub",
            "ticker": ticker,
            "errorClass": "config",
            "error": "Missing or invalid FINNHUB_API_KEY in backend/.env.dev",
        }
    params = urllib.parse.urlencode({"q": ticker, "token": api_key})
    payload = http_get_json(f"{FINNHUB_SEARCH_URL}?{params}")
    results = payload.get("result") or []
    exact = next(
        (item for item in results if str(item.get("symbol") or "").upper() == ticker),
        None,
    )
    if exact:
        return {
            "valid": True,
            "provider": "finnhub",
            "ticker": exact.get("symbol"),
            "name": exact.get("description"),
            "symbol": exact.get("symbol"),
        }
    return {
        "valid": False,
        "provider": "finnhub",
        "ticker": ticker,
        "errorClass": "invalid_symbol",
        "error": f"No Finnhub symbol '{ticker}'.",
        "suggestions": [
            {
                "id": item.get("symbol") or "",
                "name": item.get("description") or "",
                "symbol": item.get("symbol") or "",
            }
            for item in results[:5]
        ],
    }


def lookup_failure(
    provider: str,
    ticker: str,
    error_class: str,
    error: str,
    extra: dict | None = None,
) -> dict:
    payload = {
        "valid": False,
        "provider": provider,
        "ticker": ticker,
        "errorClass": error_class,
        "error": error,
    }
    if extra:
        payload.update(extra)
    return payload


def classify_lookup_exception(provider: str, ticker: str, exc: BaseException) -> dict:
    """Map provider lookup failures to a stable errorClass. Keep valid: false."""
    if isinstance(exc, ProviderRateLimitError):
        extra = {}
        if exc.retry_after:
            extra["retryAfter"] = exc.retry_after
        return lookup_failure(provider, ticker, "rate_limited", str(exc), extra)
    if isinstance(exc, ProviderTimeoutError) or is_timeout_exception(exc):
        return lookup_failure(provider, ticker, "timeout", str(exc) or "Provider request timed out")
    return lookup_failure(provider, ticker, "provider_error", str(exc) or "Provider lookup failed")


def handle_lookup(query: dict[str, list[str]]) -> dict:
    provider = (query.get("provider") or [""])[0].strip().lower()
    ticker = normalize_ticker(provider, (query.get("ticker") or [""])[0])
    if provider not in {"coingecko", "finnhub"}:
        return {"valid": False, "error": "Choose CoinGecko or Finnhub."}
    if not ticker:
        return {"valid": False, "provider": provider, "error": "Enter a ticker or coin id."}
    try:
        if provider == "coingecko":
            return lookup_coingecko(ticker)
        return lookup_finnhub(ticker)
    except (
        ProviderTimeoutError,
        ProviderRateLimitError,
        RuntimeError,
        json.JSONDecodeError,
        UnicodeDecodeError,
    ) as exc:
        return classify_lookup_exception(provider, ticker, exc)


def apply_quote_failure(result: dict, exc: Exception) -> None:
    stored = latest_stored(result["provider"], result["ticker"])
    if stored and cache_reusable(stored["asOf"]):
        result.update(stored)
        result["error"] = f"{exc} Using last stored price."
    elif stored:
        as_of = stored.get("asOf") or "unknown date"
        result["error"] = (
            f"{exc} Last stored price is older than {MAX_CACHE_AGE_DAYS} days "
            f"(as of {as_of})."
        )
    else:
        result["error"] = str(exc)
    if isinstance(exc, ProviderRateLimitError):
        result["timeout"] = False
        result["rateLimited"] = True
        if exc.retry_after:
            result["retryAfter"] = exc.retry_after
        return
    if isinstance(exc, ProviderTimeoutError) or is_timeout_exception(exc):
        result["timeout"] = True


def _fetch_finnhub_unique(tickers: list[str]) -> dict[str, tuple[dict | None, Exception | None]]:
    """Fetch each unique Finnhub symbol once with a small worker pool."""
    outcomes: dict[str, tuple[dict | None, Exception | None]] = {}
    if not tickers:
        return outcomes

    def _one(symbol: str) -> tuple[str, dict | None, Exception | None]:
        try:
            return symbol, fetch_finnhub(symbol), None
        except Exception as exc:  # noqa: BLE001 — classified per ticker below
            return symbol, None, exc

    workers = min(FINNHUB_WORKERS, len(tickers))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_one, ticker) for ticker in tickers]
        for future in as_completed(futures):
            symbol, quote, exc = future.result()
            outcomes[symbol] = (quote, exc)
    return outcomes


def handle_quotes(body: dict) -> dict:
    currency = (body.get("currency") or "USD").upper()
    items = body.get("quotes") or []

    prepared = []
    gecko_ids: list[str] = []
    finnhub_tickers: list[str] = []
    for item in items:
        provider = str(item.get("provider") or "").strip().lower()
        ticker = normalize_ticker(provider, str(item.get("ticker") or ""))
        prepared.append((item.get("id"), provider, ticker))
        if not ticker or provider not in {"coingecko", "finnhub"}:
            continue
        if provider == "coingecko":
            gecko_ids.append(ticker)
        else:
            finnhub_tickers.append(ticker)

    gecko_prices = {}
    gecko_error = None
    gecko_timeout = False
    gecko_rate_limit_exc: ProviderRateLimitError | None = None
    if gecko_ids:
        try:
            # One batched simple/price for all CoinGecko ids (deduped inside fetch).
            gecko_prices = fetch_coingecko(gecko_ids, currency)
        except ProviderTimeoutError as exc:
            gecko_error = str(exc)
            gecko_timeout = True
        except ProviderRateLimitError as exc:
            gecko_error = str(exc)
            gecko_rate_limit_exc = exc
        except (RuntimeError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            gecko_error = str(exc)
            gecko_timeout = is_timeout_exception(exc)

    unique_finnhub = sorted(set(finnhub_tickers))
    finnhub_outcomes = _fetch_finnhub_unique(unique_finnhub)
    stored_keys: set[tuple[str, str]] = set()

    results = []
    for asset_id, provider, ticker in prepared:
        result = {
            "id": asset_id,
            "provider": provider,
            "ticker": ticker,
            "price": None,
            "currency": currency,
            "asOf": utc_today(),
            "cached": False,
            "error": None,
            "timeout": False,
        }
        if not ticker or provider not in {"coingecko", "finnhub"}:
            result["error"] = "Set a provider and ticker first."
            results.append(result)
            continue
        try:
            if provider == "coingecko":
                if gecko_error:
                    if gecko_timeout:
                        raise ProviderTimeoutError(gecko_error)
                    if gecko_rate_limit_exc is not None:
                        raise gecko_rate_limit_exc
                    raise RuntimeError(gecko_error)
                quote = gecko_prices.get(ticker)
                if not quote:
                    raise RuntimeError(f"No CoinGecko price for {ticker}")
                result.update(quote)
            else:
                quote, exc = finnhub_outcomes.get(ticker, (None, RuntimeError(f"No Finnhub price for {ticker}")))
                if exc is not None:
                    raise exc
                if not quote:
                    raise RuntimeError(f"No Finnhub price for {ticker}")
                result.update(quote)
            key = (provider, ticker)
            if key not in stored_keys:
                store_price(provider, ticker, result["price"], result["currency"])
                stored_keys.add(key)
        except ProviderTimeoutError as exc:
            apply_quote_failure(result, exc)
        except ProviderRateLimitError as exc:
            apply_quote_failure(result, exc)
        except (RuntimeError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            apply_quote_failure(result, exc)
        results.append(result)
    return {"quotes": results}


def handle_history(query: dict[str, list[str]]) -> dict:
    provider = (query.get("provider") or [""])[0].strip().lower()
    ticker = normalize_ticker(provider, (query.get("ticker") or [""])[0])
    with db_connection() as conn:
        rows = conn.execute(
            """
            SELECT date, price, currency
            FROM daily_prices
            WHERE provider = ? AND ticker = ?
            ORDER BY date
            """,
            (provider, ticker),
        ).fetchall()
    return {
        "provider": provider,
        "ticker": ticker,
        "points": [dict(row) for row in rows],
    }


def handle_metrics(body: dict) -> dict:
    holdings_out = []
    market_total = 0.0
    tracked_market = 0.0
    cost_total = 0.0
    cost_count = 0
    for item in body.get("holdings") or []:
        quantity = item.get("quantity")
        entry_price = item.get("entryPrice")
        live = item.get("lastPrice")
        value = float(item.get("value") or 0)
        market = quantity * live if quantity and live else value
        cost = quantity * entry_price if quantity and entry_price else None
        pnl = market - cost if cost is not None else None
        pnl_percent = (pnl / cost * 100) if pnl is not None and cost else None
        market_total += market or 0
        if cost is not None:
            cost_total += cost
            cost_count += 1
            tracked_market += market or 0
        holdings_out.append(
            {
                "id": item.get("id"),
                "name": item.get("name"),
                "marketValue": market,
                "costBasis": cost,
                "pnl": pnl,
                "pnlPercent": pnl_percent,
                "price": live,
            }
        )
    pnl = tracked_market - cost_total if cost_count else None
    return {
        "currency": body.get("currency") or "USD",
        "marketValue": market_total,
        "costBasis": cost_total if cost_count else None,
        "pnl": pnl,
        "pnlPercent": (pnl / cost_total * 100) if pnl is not None and cost_total else None,
        "holdings": holdings_out,
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        print("[%s] %s" % (self.log_date_time_string(), format % args))

    def _send_internal_error(self, exc: BaseException) -> None:
        message = str(exc).strip() or "Internal server error"
        try:
            send_json(self, 500, {"error": message})
        except Exception:
            # Headers may already be on the wire; do not raise a second time.
            pass

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self) -> None:
        try:
            self._do_GET()
        except Exception as exc:  # noqa: BLE001 — keep the connection; return JSON 500
            self._send_internal_error(exc)

    def _do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            send_json(
                self,
                200,
                {
                    "ok": True,
                    "finnhub": bool(os.getenv("FINNHUB_API_KEY", "").strip()),
                    "coingecko": bool(os.getenv("COINGECKO_API_KEY", "").strip()),
                },
            )
            return
        if parsed.path == "/api/history":
            send_json(self, 200, handle_history(urllib.parse.parse_qs(parsed.query)))
            return
        if parsed.path == "/api/lookup":
            send_json(self, 200, handle_lookup(urllib.parse.parse_qs(parsed.query)))
            return
        files = {
            "/": (PROJECT / "index.html", "text/html; charset=utf-8"),
            "/index.html": (PROJECT / "index.html", "text/html; charset=utf-8"),
            "/app.js": (PROJECT / "app.js", "text/javascript; charset=utf-8"),
            "/orders.js": (PROJECT / "orders.js", "text/javascript; charset=utf-8"),
            "/storage.js": (PROJECT / "storage.js", "text/javascript; charset=utf-8"),
            "/quotes.js": (PROJECT / "quotes.js", "text/javascript; charset=utf-8"),
            "/styles.css": (PROJECT / "styles.css", "text/css; charset=utf-8"),
        }
        if parsed.path in files:
            path, content_type = files[parsed.path]
            send_file(self, path, content_type)
            return
        send_json(self, 404, {"error": "Not found"})

    def do_POST(self) -> None:
        try:
            self._do_POST()
        except JsonBodyError as exc:
            send_json(self, exc.status, {"error": exc.message})
        except Exception as exc:  # noqa: BLE001 — keep the connection; return JSON 500
            self._send_internal_error(exc)

    def _do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        body = json_body(self)
        if parsed.path == "/api/quotes":
            send_json(self, 200, handle_quotes(body))
            return
        if parsed.path == "/api/metrics":
            send_json(self, 200, handle_metrics(body))
            return
        send_json(self, 404, {"error": "Not found"})


def main() -> None:
    loaded = load_env_files()
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    env_note = ", ".join(loaded) if loaded else "no .env file"
    print(f"Portfolio backend on http://{HOST}:{PORT} ({env_note})")
    print(
        "Keys loaded: Finnhub=%s CoinGecko=%s"
        % (
            "yes" if os.getenv("FINNHUB_API_KEY", "").strip() else "no",
            "yes" if os.getenv("COINGECKO_API_KEY", "").strip() else "no",
        )
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
