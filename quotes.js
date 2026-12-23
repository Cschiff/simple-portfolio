/**
 * Quote refresh helpers. Same timeout, dedupe, retry, and daily-date rules as
 * the previous private functions in app.js. Browser loads this after storage.js
 * and before app.js; Node tests require it.
 */
(function (root) {
  "use strict";

  /** Floor for client quote abort; backend per-call timeout is 20s (F25 / Phase 1). */
  var QUOTE_TIMEOUT_FLOOR_MS = 25000;
  /** Soft cap so a huge Finnhub set cannot hang the UI forever. */
  var QUOTE_TIMEOUT_CAP_MS = 120000;
  /** Matches backend FINNHUB_WORKERS — used to size the client abort budget. */
  var FINNHUB_CONCURRENCY = 3;
  var BACKEND_PROVIDER_TIMEOUT_MS = 20000;
  /** @deprecated Prefer quoteFetchTimeoutMs(uniqueFinnhubCount); kept as floor default. */
  var QUOTE_FETCH_TIMEOUT_MS = QUOTE_TIMEOUT_FLOOR_MS;
  /** Total attempts for timeout failures only — hard errors try once (F25). */
  var QUOTE_MAX_ATTEMPTS = 3;

  /**
   * Client abort budget from unique Finnhub symbols and concurrency:
   * max(25s, ceil(uniqueFinnhub / workers) * 20s + 5s), soft-capped at 120s.
   */
  function quoteFetchTimeoutMs(uniqueFinnhubCount) {
    var count = Math.max(0, Number(uniqueFinnhubCount) || 0);
    var waves = count === 0 ? 1 : Math.ceil(count / FINNHUB_CONCURRENCY);
    var sized = waves * BACKEND_PROVIDER_TIMEOUT_MS + 5000;
    return Math.min(QUOTE_TIMEOUT_CAP_MS, Math.max(QUOTE_TIMEOUT_FLOOR_MS, sized));
  }

  function normalizeQuoteTicker(provider, ticker) {
    var value = String(ticker || "").trim();
    if (String(provider || "").toLowerCase() === "finnhub") {
      return value.toUpperCase();
    }
    return value;
  }

  function quoteDedupeKey(req) {
    if (!req) return "";
    var provider = String(req.provider || "")
      .trim()
      .toLowerCase();
    var ticker = normalizeQuoteTicker(provider, req.ticker);
    if (!provider || !ticker) return "";
    return provider + "\0" + ticker;
  }

  function countUniqueFinnhub(requests) {
    var seen = {};
    var n = 0;
    (requests || []).forEach(function (req) {
      if (!req || String(req.provider || "").toLowerCase() !== "finnhub") return;
      var key = String(req.ticker || "")
        .trim()
        .toUpperCase();
      if (!key || seen[key]) return;
      seen[key] = true;
      n += 1;
    });
    return n;
  }

  function hasCoinGeckoQuote(requests) {
    return (requests || []).some(function (req) {
      if (!req || String(req.provider || "").toLowerCase() !== "coingecko") {
        return false;
      }
      return !!String(req.ticker || "").trim();
    });
  }

  /**
   * Request-aware client abort budget. Finnhub-only and empty lists keep
   * quoteFetchTimeoutMs(uniqueFinnhub). When any CoinGecko quote is pending,
   * add one sequential 20s provider timeout, then Finnhub waves * 20s, plus 5s,
   * still floored at 25s and soft-capped at 120s. CoinGecko-only stays on the
   * 25s floor because one 20s call plus 5s fits.
   */
  function quoteFetchTimeoutMsForRequests(requests) {
    var uniqueFinnhub = countUniqueFinnhub(requests);
    if (!hasCoinGeckoQuote(requests)) {
      return quoteFetchTimeoutMs(uniqueFinnhub);
    }
    var finnhubWaves =
      uniqueFinnhub === 0 ? 0 : Math.ceil(uniqueFinnhub / FINNHUB_CONCURRENCY);
    var sized =
      BACKEND_PROVIDER_TIMEOUT_MS +
      finnhubWaves * BACKEND_PROVIDER_TIMEOUT_MS +
      5000;
    return Math.min(
      QUOTE_TIMEOUT_CAP_MS,
      Math.max(QUOTE_TIMEOUT_FLOOR_MS, sized)
    );
  }

  /**
   * Group quote requests by (provider, ticker). Client POST still sends one row
   * per asset id; grouping is for timeout sizing and tests.
   */
  function groupQuoteRequests(requests) {
    var order = [];
    var byKey = {};
    (requests || []).forEach(function (req) {
      var key = quoteDedupeKey(req);
      if (!key) return;
      if (!byKey[key]) {
        byKey[key] = {
          key: key,
          provider: String(req.provider || "")
            .trim()
            .toLowerCase(),
          ticker: normalizeQuoteTicker(req.provider, req.ticker),
          ids: [],
          requests: []
        };
        order.push(key);
      }
      if (req.id != null) byKey[key].ids.push(req.id);
      byKey[key].requests.push(req);
    });
    return order.map(function (key) {
      return byKey[key];
    });
  }

  function uniqueQuoteRequests(requests) {
    return groupQuoteRequests(requests).map(function (group) {
      return {
        id: group.ids[0],
        provider: group.provider,
        ticker: group.ticker
      };
    });
  }

  function buildQuoteRequests(assets) {
    return (assets || [])
      .filter(function (asset) {
        return asset && !asset.custom && asset.provider && asset.ticker;
      })
      .map(function (asset) {
        return {
          id: asset.id,
          provider: asset.provider,
          ticker: asset.ticker
        };
      });
  }

  /** Client abort and/or backend-tagged timeout — only these use the 3-attempt path (F25). */
  function isTimeoutError(err) {
    if (!err) return false;
    if (err.name === "AbortError" || err.code === "TIMEOUT") return true;
    var msg = String(err.message || err).toLowerCase();
    // HTTP 429 / rate-limit is a hard error — never treat as timeout (F25 / Phase 1).
    if (
      msg.indexOf("429") !== -1 ||
      msg.indexOf("rate limit") !== -1 ||
      msg.indexOf("rate limited") !== -1 ||
      msg.indexOf("retry-after") !== -1
    ) {
      return false;
    }
    return msg.indexOf("timed out") !== -1 || msg.indexOf("timeout") !== -1;
  }

  function isQuoteTimeout(quote) {
    if (!quote) return false;
    if (quote.rateLimited === true) return false;
    if (quote.timeout === true) return true;
    return !!(quote.error && isTimeoutError({ message: quote.error }));
  }

  /**
   * Split one refresh attempt into retries vs quotes to apply. Missing rows and
   * timeout quotes retry until QUOTE_MAX_ATTEMPTS; other errors apply immediately.
   */
  function partitionQuoteAttempt(pending, quotes, attempt, maxAttempts) {
    var limit = maxAttempts == null ? QUOTE_MAX_ATTEMPTS : maxAttempts;
    var byId = {};
    (quotes || []).forEach(function (quote) {
      if (quote && quote.id != null) byId[quote.id] = quote;
    });
    var retries = [];
    var applied = [];
    (pending || []).forEach(function (req) {
      var quote = req ? byId[req.id] : null;
      if (!quote) {
        if (attempt < limit) {
          retries.push(req);
        } else {
          applied.push({
            req: req,
            quote: { error: "No quote returned.", currency: "USD" },
            missing: true
          });
        }
        return;
      }
      if (isQuoteTimeout(quote) && attempt < limit) {
        retries.push(req);
        return;
      }
      applied.push({ req: req, quote: quote, missing: false });
    });
    return { retries: retries, applied: applied };
  }

  function shouldRetryTimeout(err, attempt, maxAttempts) {
    var limit = maxAttempts == null ? QUOTE_MAX_ATTEMPTS : maxAttempts;
    return isTimeoutError(err) && attempt < limit;
  }

  function quoteTimeoutExhaustedMessage(maxAttempts) {
    var limit = maxAttempts == null ? QUOTE_MAX_ATTEMPTS : maxAttempts;
    return "Request timed out after " + limit + " attempts.";
  }

  /**
   * Daily refresh may start only when enabled, backend is up, today is unused,
   * and neither the daily cycle nor a manual refresh is already running.
   */
  function canStartDailyRefresh(opts) {
    opts = opts || {};
    if (!opts.enabled) return false;
    if (opts.dailyInFlight) return false;
    if (opts.backendOnline !== true) return false;
    if (opts.lastDailyRefreshDate === opts.today) return false;
    if (opts.refreshInFlight) return false;
    return true;
  }

  /**
   * Commit lastDailyRefreshDate after a settled cycle (success, per-asset hard
   * errors, or empty skip). Do not commit when the mutex skipped because another
   * refresh is already in flight.
   */
  function shouldCommitDailyRefreshDate(cycleResult) {
    if (!cycleResult) return true;
    if (cycleResult.skipped && cycleResult.reason === "mutex") return false;
    if (cycleResult.skipped && cycleResult.reason === "in-flight") return false;
    return true;
  }

  function dailyRefreshDateAfterCycle(today, cycleResult) {
    return shouldCommitDailyRefreshDate(cycleResult) ? today : null;
  }

  var api = {
    QUOTE_TIMEOUT_FLOOR_MS: QUOTE_TIMEOUT_FLOOR_MS,
    QUOTE_TIMEOUT_CAP_MS: QUOTE_TIMEOUT_CAP_MS,
    FINNHUB_CONCURRENCY: FINNHUB_CONCURRENCY,
    BACKEND_PROVIDER_TIMEOUT_MS: BACKEND_PROVIDER_TIMEOUT_MS,
    QUOTE_FETCH_TIMEOUT_MS: QUOTE_FETCH_TIMEOUT_MS,
    QUOTE_MAX_ATTEMPTS: QUOTE_MAX_ATTEMPTS,
    quoteFetchTimeoutMs: quoteFetchTimeoutMs,
    quoteFetchTimeoutMsForRequests: quoteFetchTimeoutMsForRequests,
    normalizeQuoteTicker: normalizeQuoteTicker,
    quoteDedupeKey: quoteDedupeKey,
    countUniqueFinnhub: countUniqueFinnhub,
    groupQuoteRequests: groupQuoteRequests,
    uniqueQuoteRequests: uniqueQuoteRequests,
    buildQuoteRequests: buildQuoteRequests,
    isTimeoutError: isTimeoutError,
    isQuoteTimeout: isQuoteTimeout,
    partitionQuoteAttempt: partitionQuoteAttempt,
    shouldRetryTimeout: shouldRetryTimeout,
    quoteTimeoutExhaustedMessage: quoteTimeoutExhaustedMessage,
    canStartDailyRefresh: canStartDailyRefresh,
    shouldCommitDailyRefreshDate: shouldCommitDailyRefreshDate,
    dailyRefreshDateAfterCycle: dailyRefreshDateAfterCycle
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.PortfolioQuotes = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
