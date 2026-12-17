(function () {
  "use strict";

  var STORAGE_KEY = "finance-portfolios-v1";
  var DEFAULT_TYPES = ["Cash", "Stocks", "Bonds", "Crypto", "Real Estate", "Other"];
  var DEFAULT_PLATFORMS = ["Binance", "Nexo", "Interactive Brokers"];
  var RISK_LEVELS = ["Low", "Medium", "High"];
  /** Client abort budget for quote fetch; backend provider timeout is 20s (F25). */
  var QUOTE_FETCH_TIMEOUT_MS = 25000;
  /** Total attempts for timeout failures only — hard errors try once (F25). */
  var QUOTE_MAX_ATTEMPTS = 3;
  /** Coarse same-day check while the page stays open (F28); not frequent polling. */
  var DAILY_REFRESH_CHECK_MS = 60 * 60 * 1000;
  var TYPE_CLASS = {
    Cash: "type-cash",
    Stocks: "type-stocks",
    Bonds: "type-bonds",
    Crypto: "type-crypto",
    "Real Estate": "type-real-estate",
    Other: "type-other"
  };
  var RISK_BADGE = {
    Low: "risk-low",
    Medium: "risk-medium",
    High: "risk-high"
  };
  var RISK_BAR = {
    Low: "risk-bar-low",
    Medium: "risk-bar-medium",
    High: "risk-bar-high"
  };

  var els = {
    overview: document.getElementById("view-overview"),
    detail: document.getElementById("view-detail"),
    grandTotal: document.getElementById("grand-total"),
    overviewAllocations: document.getElementById("overview-allocations"),
    portfolioGrid: document.getElementById("portfolio-grid"),
    overviewEmpty: document.getElementById("overview-empty"),
    currencySelect: document.getElementById("currency-select"),
    importFile: document.getElementById("import-file"),
    portfolioName: document.getElementById("portfolio-name"),
    detailMeta: document.getElementById("detail-meta"),
    portfolioTotal: document.getElementById("portfolio-total"),
    detailAllocations: document.getElementById("detail-allocations"),
    assetTableBody: document.getElementById("asset-table-body"),
    assetsEmpty: document.getElementById("assets-empty"),
    assetDialog: document.getElementById("asset-dialog"),
    assetForm: document.getElementById("asset-form"),
    assetDialogTitle: document.getElementById("asset-dialog-title"),
    assetName: document.getElementById("asset-name"),
    assetPlatform: document.getElementById("asset-platform"),
    assetType: document.getElementById("asset-type"),
    assetRisk: document.getElementById("asset-risk"),
    assetValue: document.getElementById("asset-value"),
    assetPriceUrl: document.getElementById("asset-price-url"),
    assetProvider: document.getElementById("asset-provider"),
    assetTicker: document.getElementById("asset-ticker"),
    assetCustom: document.getElementById("asset-custom"),
    priceApiFields: document.getElementById("price-api-fields"),
    tickerStatus: document.getElementById("ticker-status"),
    assetSubmit: document.querySelector("#asset-form button[type='submit']"),
    assetQuantity: document.getElementById("asset-quantity"),
    assetEntryPrice: document.getElementById("asset-entry-price"),
    pnlSummary: document.getElementById("pnl-summary"),
    detailPnl: document.getElementById("detail-pnl"),
    priceStatus: document.getElementById("price-status"),
    dailyRefreshEnabled: document.getElementById("daily-refresh-enabled"),
    newPlatformRow: document.getElementById("new-platform-row"),
    newPlatformName: document.getElementById("new-platform-name"),
    newTypeRow: document.getElementById("new-type-row"),
    newTypeName: document.getElementById("new-type-name")
  };

  var API_BASE =
    window.location.protocol === "http:" && window.location.port === "8000"
      ? ""
      : "http://127.0.0.1:8000";

  var state = loadState();
  var selectedPortfolioId = null;
  var editingAssetId = null;
  var inlineEdit = null;
  /** null = unknown, true/false after last health check (F27 recovery). */
  var backendOnline = null;
  var healthWatchTimer = null;
  var dailyRefreshTimer = null;
  var dailyRefreshInFlight = false;
  var revalidateInFlight = null;

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function defaultState() {
    return {
      version: 1,
      currency: "USD",
      assetTypes: DEFAULT_TYPES.slice(),
      platforms: DEFAULT_PLATFORMS.slice(),
      // F28: optional daily schedule (off by default); last run is local YYYY-MM-DD
      dailyRefreshEnabled: false,
      lastDailyRefreshDate: null,
      portfolios: []
    };
  }

  function localDateString(date) {
    var d = date || new Date();
    var month = d.getMonth() + 1;
    var day = d.getDate();
    return (
      d.getFullYear() +
      "-" +
      (month < 10 ? "0" : "") +
      month +
      "-" +
      (day < 10 ? "0" : "") +
      day
    );
  }

  function normalizeDailyRefreshDate(value) {
    if (typeof value !== "string") return null;
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  }

  function isValidState(data) {
    if (!data || typeof data !== "object") return false;
    if (data.version !== 1) return false;
    if (!Array.isArray(data.portfolios)) return false;
    return data.portfolios.every(function (portfolio) {
      return (
        portfolio &&
        typeof portfolio === "object" &&
        typeof portfolio.id === "string" &&
        typeof portfolio.name === "string" &&
        Array.isArray(portfolio.assets) &&
        portfolio.assets.every(function (asset) {
          return (
            asset &&
            typeof asset === "object" &&
            typeof asset.id === "string" &&
            typeof asset.name === "string" &&
            typeof asset.type === "string" &&
            typeof asset.risk === "string" &&
            typeof asset.value === "number" &&
            isFinite(asset.value)
          );
        })
      );
    });
  }

  function normalizeState(data) {
    var next = defaultState();
    next.currency = typeof data.currency === "string" ? data.currency : "USD";
    next.dailyRefreshEnabled = !!data.dailyRefreshEnabled;
    next.lastDailyRefreshDate = normalizeDailyRefreshDate(data.lastDailyRefreshDate);
    next.assetTypes = mergeAssetTypes(data.assetTypes, data.portfolios);
    next.platforms = mergePlatforms(data.platforms, data.portfolios);
    next.portfolios = data.portfolios.map(function (portfolio) {
      return {
        id: portfolio.id,
        name: portfolio.name,
        assets: portfolio.assets.map(function (asset) {
          return {
            id: asset.id,
            name: asset.name,
            platform: typeof asset.platform === "string" ? asset.platform : "",
            type: asset.type,
            risk: asset.risk,
            value: Number(asset.value),
            priceUrl: typeof asset.priceUrl === "string" ? asset.priceUrl : "",
            custom: !!asset.custom,
            provider: typeof asset.provider === "string" ? asset.provider : "",
            ticker: typeof asset.ticker === "string" ? asset.ticker : "",
            quantity: optionalNumber(asset.quantity),
            entryPrice: optionalNumber(asset.entryPrice),
            lastQuote: asset.lastQuote && typeof asset.lastQuote === "object" ? asset.lastQuote : null,
            // F27: saved while backend was unreachable; re-checked on recovery
            tickerUnvalidated: !asset.custom && !!asset.tickerUnvalidated
          };
        })
      };
    });
    return next;
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      if (!isValidState(parsed)) return defaultState();
      return normalizeState(parsed);
    } catch (err) {
      return defaultState();
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function optionalNumber(value) {
    if (value === "" || value == null) return null;
    var number = Number(value);
    return isFinite(number) ? number : null;
  }

  function marketValue(asset) {
    if (asset.quantity && asset.lastQuote && typeof asset.lastQuote.price === "number") {
      return asset.quantity * asset.lastQuote.price;
    }
    return Number(asset.value) || 0;
  }

  /** Live-priced rows use quantity × lastQuote; inline value edit is disabled (F4). */
  function isLivePriced(asset) {
    if (!asset || asset.custom) return false;
    return Boolean(
      asset.quantity &&
        asset.lastQuote &&
        typeof asset.lastQuote.price === "number"
    );
  }

  function costBasis(asset) {
    if (asset.quantity && asset.entryPrice) {
      return asset.quantity * asset.entryPrice;
    }
    return null;
  }

  function pnlClass(value) {
    if (value == null || value === 0) return "";
    return value > 0 ? "pnl-up" : "pnl-down";
  }

  function assetPnl(asset) {
    var cost = costBasis(asset);
    if (cost == null) return null;
    return marketValue(asset) - cost;
  }

  function formatPnl(asset) {
    var pnl = assetPnl(asset);
    if (pnl == null) return "—";
    var sign = pnl > 0 ? "+" : pnl < 0 ? "−" : "";
    var cost = costBasis(asset);
    var pct = cost
      ? " (" + sign + Math.abs((pnl / cost) * 100).toFixed(1) + "%)"
      : "";
    return sign + money(Math.abs(pnl)) + pct;
  }

  function fillPnl(el, assets) {
    if (!el) return;
    var cost = 0;
    var trackedMarket = 0;
    var hasCost = false;
    (assets || []).forEach(function (asset) {
      var basis = costBasis(asset);
      if (basis == null) return;
      hasCost = true;
      cost += basis;
      trackedMarket += marketValue(asset);
    });
    if (!hasCost) {
      el.textContent = "";
      el.className = "muted";
      return;
    }
    var pnl = trackedMarket - cost;
    var sign = pnl > 0 ? "+" : pnl < 0 ? "−" : "";
    el.className = "muted " + pnlClass(pnl);
    el.textContent =
      "P/L " +
      sign +
      money(Math.abs(pnl)) +
      " vs cost " +
      money(cost);
  }

  function renderPnlSummary() {
    fillPnl(els.pnlSummary, allAssets());
    var portfolio = selectedPortfolioId && findPortfolio(selectedPortfolioId);
    fillPnl(els.detailPnl, portfolio ? portfolio.assets : []);
  }

  function defaultProvider(type) {
    if (type === "Stocks" || type === "Bonds") return "finnhub";
    // Unknown / custom types behave like Other: CoinGecko if not custom.
    return "coingecko";
  }

  function defaultCustom(type) {
    // Unknown / custom types behave like Other: manual value by default.
    return (
      type === "Cash" ||
      type === "Real Estate" ||
      type === "Other" ||
      DEFAULT_TYPES.indexOf(type) === -1
    );
  }

  function isCustomAsset(asset) {
    if (!asset) return false;
    if (asset.custom) return true;
    return !asset.provider && !asset.ticker;
  }

  function setTickerStatus(message, opts) {
    if (!els.tickerStatus) return;
    opts = opts || {};
    var isError = !!opts.error;
    var isWarning = !!opts.warning && !isError;
    els.tickerStatus.textContent = "";
    els.tickerStatus.className =
      "field-hint" +
      (isError ? " ticker-error" : isWarning ? " ticker-warning" : message ? " ticker-ok" : "");
    if (message) {
      var text = document.createElement("span");
      text.textContent = message;
      els.tickerStatus.appendChild(text);
    }
    (opts.suggestions || []).forEach(function (item) {
      if (!item || !(item.id || item.symbol)) return;
      var button = document.createElement("button");
      button.type = "button";
      button.className = "ticker-suggestion";
      button.textContent =
        (item.id || item.symbol) + (item.name ? " — " + item.name : "");
      button.addEventListener("click", function () {
        els.assetTicker.value = item.id || item.symbol;
        els.assetTicker.focus();
        validateTickerField();
      });
      els.tickerStatus.appendChild(button);
    });
  }

  /** Network/unreachable only — HTTP error responses mean the backend answered (F27). */
  function isBackendUnresponsiveError(err) {
    if (!err) return true;
    if (err.name === "TypeError" || err.name === "AbortError") return true;
    var msg = String(err.message || "").toLowerCase();
    return (
      msg.indexOf("failed to fetch") !== -1 ||
      msg.indexOf("networkerror") !== -1 ||
      msg.indexOf("load failed") !== -1 ||
      msg.indexOf("network request failed") !== -1
    );
  }

  function hasUnvalidatedTickers() {
    return allAssets().some(function (asset) {
      return (
        asset.tickerUnvalidated &&
        !asset.custom &&
        asset.provider &&
        asset.ticker
      );
    });
  }

  function updateHealthWatch() {
    if (hasUnvalidatedTickers()) {
      if (!healthWatchTimer) {
        healthWatchTimer = setInterval(function () {
          checkBackend();
        }, 15000);
      }
    } else if (healthWatchTimer) {
      clearInterval(healthWatchTimer);
      healthWatchTimer = null;
    }
  }

  function revalidateUnvalidatedTickers() {
    if (revalidateInFlight) return revalidateInFlight;

    var flagged = allAssets().filter(function (asset) {
      return (
        asset.tickerUnvalidated &&
        !asset.custom &&
        asset.provider &&
        asset.ticker
      );
    });
    if (!flagged.length) {
      updateHealthWatch();
      return Promise.resolve();
    }

    var invalidNames = [];
    var stillUnreachable = false;
    var clearedAny = false;

    revalidateInFlight = Promise.all(
      flagged.map(function (asset) {
        return lookupTicker(asset.provider, asset.ticker)
          .then(function (result) {
            if (result && result.valid) {
              asset.tickerUnvalidated = false;
              clearedAny = true;
              if (result.ticker) asset.ticker = result.ticker;
            } else {
              // Validation completed (backend answered) — clear pending flag once
              asset.tickerUnvalidated = false;
              clearedAny = true;
              invalidNames.push(asset.name || asset.ticker);
              asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
                error: (result && result.error) || "Unknown ticker."
              });
            }
          })
          .catch(function (err) {
            if (isBackendUnresponsiveError(err)) {
              stillUnreachable = true;
              return;
            }
            asset.tickerUnvalidated = false;
            clearedAny = true;
            invalidNames.push(asset.name || asset.ticker);
            asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
              error: formatApiError(err && err.message) || "Ticker lookup failed."
            });
          });
      })
    )
      .then(function () {
        if (stillUnreachable && !clearedAny) {
          updateHealthWatch();
          return;
        }
        if (clearedAny) {
          saveState();
          render();
        }
        updateHealthWatch();
        if (invalidNames.length) {
          var list = invalidNames.join(", ");
          setPriceStatus(
            "Ticker invalid after backend recovery: " +
              list +
              ". Edit or mark Custom.",
            true
          );
          alert(
            "Ticker validation failed for: " +
              list +
              ".\n\nEdit those assets and fix the ticker, or mark them as Custom."
          );
        } else if (clearedAny) {
          setPriceStatus(
            "Backend online. Previously unvalidated tickers checked OK."
          );
        }
      })
      .then(
        function () {
          revalidateInFlight = null;
        },
        function () {
          revalidateInFlight = null;
        }
      );

    return revalidateInFlight;
  }

  function syncPriceFields() {
    var custom = els.assetCustom.checked;
    els.priceApiFields.hidden = custom;
    if (custom) setTickerStatus("");
    if (!custom && !els.assetProvider.value) {
      els.assetProvider.value = defaultProvider(els.assetType.value);
    }
  }

  function formatApiError(raw) {
    var text = String(raw || "").trim();
    if (!text) return "";
    var jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        var parsed = JSON.parse(jsonMatch[0]);
        var inner =
          parsed.error ||
          parsed.message ||
          (parsed.status && parsed.status.error_message) ||
          parsed.error_message;
        if (inner) {
          var http = text.match(/^HTTP \d+/);
          return (http ? http[0] + " — " : "") + inner;
        }
      } catch (err) {}
    }
    return text;
  }

  function fetchJson(url, options) {
    return fetch(url, options).then(function (response) {
      return response.text().then(function (text) {
        var data = {};
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (err) {
            if (!response.ok) {
              throw new Error(text || "HTTP " + response.status);
            }
            throw new Error("Invalid JSON from the backend.");
          }
        }
        if (!response.ok) {
          throw new Error(
            formatApiError(data.error || data.message) ||
              "Request failed (HTTP " + response.status + ")."
          );
        }
        return data;
      });
    });
  }

  /** Client abort and/or backend-tagged timeout — only these use the 3-attempt path (F25). */
  function isTimeoutError(err) {
    if (!err) return false;
    if (err.name === "AbortError" || err.code === "TIMEOUT") return true;
    var msg = String(err.message || err).toLowerCase();
    return msg.indexOf("timed out") !== -1 || msg.indexOf("timeout") !== -1;
  }

  function isQuoteTimeout(quote) {
    if (!quote) return false;
    if (quote.timeout === true) return true;
    return !!(quote.error && isTimeoutError({ message: quote.error }));
  }

  function fetchJsonWithTimeout(url, options, timeoutMs) {
    var controller = new AbortController();
    var ms = timeoutMs || QUOTE_FETCH_TIMEOUT_MS;
    var timer = setTimeout(function () {
      controller.abort();
    }, ms);
    var opts = Object.assign({}, options || {}, { signal: controller.signal });
    return fetchJson(url, opts).then(
      function (data) {
        clearTimeout(timer);
        return data;
      },
      function (err) {
        clearTimeout(timer);
        if (err && err.name === "AbortError") {
          var timeoutErr = new Error("Request timed out");
          timeoutErr.name = "AbortError";
          timeoutErr.code = "TIMEOUT";
          throw timeoutErr;
        }
        throw err;
      }
    );
  }

  function lookupTicker(provider, ticker) {
    var params = new URLSearchParams({
      provider: provider,
      ticker: ticker
    });
    return fetchJson(API_BASE + "/api/lookup?" + params.toString());
  }

  function validateTickerField() {
    if (els.assetCustom.checked) {
      setTickerStatus("");
      return Promise.resolve({ valid: true, custom: true });
    }
    var provider = els.assetProvider.value;
    var ticker = els.assetTicker.value.trim();
    if (!provider) {
      setTickerStatus("Choose CoinGecko or Finnhub.", { error: true });
      return Promise.resolve({ valid: false });
    }
    if (!ticker) {
      setTickerStatus("Enter a ticker or coin id.", { error: true });
      return Promise.resolve({ valid: false });
    }
    setTickerStatus("Checking ticker…");
    return lookupTicker(provider, ticker)
      .then(function (result) {
        if (result.valid) {
          if (result.ticker && result.ticker !== ticker) {
            els.assetTicker.value = result.ticker;
          }
          var label = result.name
            ? result.ticker + " — " + result.name
            : result.ticker || ticker;
          setTickerStatus("Found " + label);
          return result;
        }
        setTickerStatus(result.error || "Unknown ticker.", {
          error: true,
          suggestions: result.suggestions
        });
        return result;
      })
      .catch(function (err) {
        if (isBackendUnresponsiveError(err)) {
          setTickerStatus(
            "Backend unreachable. You can save with a warning; validation will retry when it is back.",
            { warning: true }
          );
          return { valid: false, backendUnresponsive: true };
        }
        setTickerStatus(
          formatApiError(err && err.message) || "Ticker lookup failed.",
          { error: true }
        );
        return { valid: false };
      });
  }

  function setPriceStatus(message, isError) {
    if (!els.priceStatus) return;
    els.priceStatus.textContent = message || "";
    els.priceStatus.className =
      "muted price-status" + (isError && message ? " ticker-error" : "");
  }

  function checkBackend() {
    return fetchJson(API_BASE + "/api/health")
      .then(function (data) {
        backendOnline = true;
        if (!data.finnhub) {
          setPriceStatus("Backend online. Add FINNHUB_API_KEY in backend/.env.dev to refresh stocks.");
        } else {
          setPriceStatus("Backend online.");
        }
        if (hasUnvalidatedTickers()) {
          return revalidateUnvalidatedTickers().then(function () {
            return data;
          });
        }
        updateHealthWatch();
        return data;
      })
      .catch(function (err) {
        backendOnline = false;
        setPriceStatus(
          (err && err.message
            ? err.message
            : "Backend offline.") + " Start it with python backend/server.py",
          true
        );
        updateHealthWatch();
        return null;
      });
  }

  function applyQuoteToAsset(asset, quote) {
    if (!asset || !quote) return;
    if (typeof quote.price === "number") {
      asset.lastQuote = {
        price: quote.price,
        currency: quote.currency,
        asOf: quote.asOf,
        cached: !!quote.cached,
        error: quote.error || null
      };
      if (asset.quantity) {
        asset.value = asset.quantity * quote.price;
      }
      return;
    }
    if (quote.error) {
      asset.lastQuote = {
        price:
          asset.lastQuote && typeof asset.lastQuote.price === "number"
            ? asset.lastQuote.price
            : null,
        currency: quote.currency,
        asOf: quote.asOf,
        cached: !!quote.cached,
        error: quote.error
      };
    }
  }

  function markAssetsQuoteError(requests, message) {
    var byId = {};
    allAssets().forEach(function (asset) {
      byId[asset.id] = asset;
    });
    requests.forEach(function (req) {
      var asset = byId[req.id];
      if (!asset) return;
      asset.lastQuote = {
        price:
          asset.lastQuote && typeof asset.lastQuote.price === "number"
            ? asset.lastQuote.price
            : null,
        currency:
          (asset.lastQuote && asset.lastQuote.currency) || state.currency,
        asOf: (asset.lastQuote && asset.lastQuote.asOf) || null,
        cached: !!(asset.lastQuote && asset.lastQuote.cached),
        error: message
      };
    });
  }

  function refreshPrices() {
    var requests = allAssets()
      .filter(function (asset) {
        return !asset.custom && asset.provider && asset.ticker;
      })
      .map(function (asset) {
        return {
          id: asset.id,
          provider: asset.provider,
          ticker: asset.ticker
        };
      });
    if (!requests.length) {
      setPriceStatus("Add a price source and ticker to an asset first.");
      return;
    }

    var assetsById = {};
    allAssets().forEach(function (asset) {
      assetsById[asset.id] = asset;
    });
    var errorMessages = [];
    var pending = requests.slice();
    var attempt = 1;

    function finish() {
      saveState();
      render();
      setPriceStatus(
        errorMessages.length
          ? errorMessages.join(" · ")
          : "Prices updated and stored for today.",
        errorMessages.length > 0
      );
    }

    function pushAssetError(asset, quote, message) {
      var label =
        (asset && asset.name) ||
        (quote && quote.ticker) ||
        (asset && asset.ticker) ||
        "Asset";
      errorMessages.push(label + ": " + formatApiError(message));
    }

    function runAttempt() {
      setPriceStatus(
        attempt === 1
          ? "Refreshing prices..."
          : "Refreshing prices (attempt " +
              attempt +
              " of " +
              QUOTE_MAX_ATTEMPTS +
              ")..."
      );
      return fetchJsonWithTimeout(API_BASE + "/api/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quotes: pending, currency: state.currency })
      })
        .then(function (payload) {
          var byId = {};
          (payload.quotes || []).forEach(function (quote) {
            byId[quote.id] = quote;
          });
          var retryRequests = [];
          pending.forEach(function (req) {
            var quote = byId[req.id];
            var asset = assetsById[req.id];
            if (!quote) {
              if (attempt < QUOTE_MAX_ATTEMPTS) {
                retryRequests.push(req);
              } else if (asset) {
                applyQuoteToAsset(asset, {
                  error: "No quote returned.",
                  currency: state.currency
                });
                pushAssetError(asset, null, "No quote returned.");
              }
              return;
            }
            if (isQuoteTimeout(quote) && attempt < QUOTE_MAX_ATTEMPTS) {
              retryRequests.push(req);
              return;
            }
            applyQuoteToAsset(asset, quote);
            if (quote.error) {
              pushAssetError(asset, quote, quote.error);
            }
          });
          if (retryRequests.length) {
            pending = retryRequests;
            attempt += 1;
            return runAttempt();
          }
          finish();
        })
        .catch(function (err) {
          if (isTimeoutError(err) && attempt < QUOTE_MAX_ATTEMPTS) {
            attempt += 1;
            return runAttempt();
          }
          var message =
            formatApiError(err && err.message) ||
            "Could not reach the backend on " + API_BASE + ".";
          if (isTimeoutError(err)) {
            message = "Request timed out after " + QUOTE_MAX_ATTEMPTS + " attempts.";
          }
          markAssetsQuoteError(pending, message);
          pending.forEach(function (req) {
            var asset = assetsById[req.id];
            if (asset) pushAssetError(asset, null, message);
          });
          finish();
        });
    }

    runAttempt();
  }

  /** F28: one scheduled refresh per local day while the page is open (reuses F25). */
  function maybeRunDailyRefresh() {
    if (!state.dailyRefreshEnabled) return;
    if (dailyRefreshInFlight) return;
    if (backendOnline !== true) return;
    var today = localDateString();
    if (state.lastDailyRefreshDate === today) return;

    dailyRefreshInFlight = true;
    state.lastDailyRefreshDate = today;
    saveState();
    try {
      refreshPrices();
    } finally {
      dailyRefreshInFlight = false;
    }
  }

  function updateDailyRefreshWatch() {
    if (state.dailyRefreshEnabled) {
      if (!dailyRefreshTimer) {
        dailyRefreshTimer = setInterval(function () {
          if (!state.dailyRefreshEnabled) return;
          if (state.lastDailyRefreshDate === localDateString()) return;
          checkBackend().then(function () {
            maybeRunDailyRefresh();
          });
        }, DAILY_REFRESH_CHECK_MS);
      }
    } else if (dailyRefreshTimer) {
      clearInterval(dailyRefreshTimer);
      dailyRefreshTimer = null;
    }
  }

  function money(value) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: state.currency
      }).format(value || 0);
    } catch (err) {
      return (value || 0).toFixed(2) + " " + state.currency;
    }
  }

  function percent(part, total) {
    if (!total) return "—";
    return ((part / total) * 100).toFixed(1) + "%";
  }

  function sumAssets(assets) {
    return assets.reduce(function (total, asset) {
      return total + marketValue(asset);
    }, 0);
  }

  function grandTotal() {
    return state.portfolios.reduce(function (total, portfolio) {
      return total + sumAssets(portfolio.assets);
    }, 0);
  }

  function allAssets() {
    return state.portfolios.reduce(function (list, portfolio) {
      return list.concat(portfolio.assets);
    }, []);
  }

  function addUniqueLabel(list, seen, name) {
    name = (name || "").trim();
    var key = name.toLowerCase();
    if (!name || seen[key]) return;
    seen[key] = true;
    list.push(name);
  }

  function addUniquePlatform(list, seen, name) {
    addUniqueLabel(list, seen, name);
  }

  function mergePlatforms(saved, portfolios) {
    var list = [];
    var seen = {};
    DEFAULT_PLATFORMS.forEach(function (name) {
      addUniquePlatform(list, seen, name);
    });
    (Array.isArray(saved) ? saved : []).forEach(function (name) {
      addUniquePlatform(list, seen, name);
    });
    (Array.isArray(portfolios) ? portfolios : []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        addUniquePlatform(list, seen, asset.platform);
      });
    });
    return list;
  }

  function mergeAssetTypes(saved, portfolios) {
    var list = [];
    var seen = {};
    DEFAULT_TYPES.forEach(function (name) {
      addUniqueLabel(list, seen, name);
    });
    (Array.isArray(saved) ? saved : []).forEach(function (name) {
      addUniqueLabel(list, seen, name);
    });
    (Array.isArray(portfolios) ? portfolios : []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        addUniqueLabel(list, seen, asset.type);
      });
    });
    return list;
  }

  function allPlatforms() {
    return mergePlatforms(state.platforms, state.portfolios);
  }

  function allAssetTypes() {
    return mergeAssetTypes(state.assetTypes, state.portfolios);
  }

  function knownPlatforms() {
    return allPlatforms();
  }

  function platformClass(label) {
    var palette = ["type-cash", "type-stocks", "type-bonds", "type-crypto", "type-real-estate", "type-other"];
    var hash = 0;
    var text = label || "";
    for (var i = 0; i < text.length; i++) {
      hash = (hash + text.charCodeAt(i) * (i + 1)) % palette.length;
    }
    return palette[hash];
  }

  function allocation(assets, key, order) {
    var total = sumAssets(assets);
    var map = {};
    assets.forEach(function (asset) {
      var group = asset[key];
      if (key === "platform") {
        group = (group || "").trim() || "Unspecified";
      }
      map[group] = (map[group] || 0) + (Number(asset.value) || 0);
    });
    return order
      .filter(function (label) {
        return map[label];
      })
      .concat(
        Object.keys(map).filter(function (label) {
          return order.indexOf(label) === -1;
        })
      )
      .map(function (label) {
        return {
          label: label,
          value: map[label],
          share: total ? (map[label] / total) * 100 : 0
        };
      });
  }

  function typeClass(label) {
    return TYPE_CLASS[label] || "type-other";
  }

  function findPortfolio(id) {
    return state.portfolios.find(function (portfolio) {
      return portfolio.id === id;
    });
  }

  function renderAllocations(target, assets) {
    var typeItems = allocation(assets, "type", allAssetTypes());
    var riskItems = allocation(assets, "risk", RISK_LEVELS);
    var platformItems = allocation(assets, "platform", knownPlatforms().concat(["Unspecified"]));
    target.innerHTML =
      allocationCard("By type", typeItems, typeClass) +
      allocationCard("By platform", platformItems, platformClass) +
      allocationCard("By risk", riskItems, function (label) {
        return RISK_BAR[label] || "type-other";
      });
  }

  function allocationCard(title, items, classFor) {
    var bar = items
      .map(function (item) {
        return (
          '<span class="' +
          classFor(item.label) +
          '" style="width:' +
          item.share +
          '%" title="' +
          escapeHtml(item.label) +
          '"></span>'
        );
      })
      .join("");
    var legend = items.length
      ? items
          .map(function (item) {
            return (
              "<span><i class=\"swatch " +
              classFor(item.label) +
              "\"></i>" +
              escapeHtml(item.label) +
              " " +
              item.share.toFixed(0) +
              "% · " +
              money(item.value) +
              "</span>"
            );
          })
          .join("")
      : "<span>No values yet</span>";
    return (
      '<article class="allocation-card"><h3>' +
      title +
      '</h3><div class="bar">' +
      bar +
      '</div><div class="legend">' +
      legend +
      "</div></article>"
    );
  }

  function normalizePriceUrl(value) {
    var url = (value || "").trim();
    if (!url) return "";
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
      url = "https://" + url;
    }
    try {
      var parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.href;
    } catch (err) {
      return "";
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function render() {
    els.currencySelect.value = state.currency;
    if (els.dailyRefreshEnabled) {
      els.dailyRefreshEnabled.checked = !!state.dailyRefreshEnabled;
    }
    if (selectedPortfolioId && findPortfolio(selectedPortfolioId)) {
      renderDetail();
    } else {
      selectedPortfolioId = null;
      renderOverview();
    }
  }

  function renderOverview() {
    els.overview.hidden = false;
    els.detail.hidden = true;
    els.grandTotal.textContent = money(grandTotal());
    renderPnlSummary();

    if (!state.portfolios.length) {
      els.overviewAllocations.hidden = true;
      els.portfolioGrid.innerHTML = "";
      els.overviewEmpty.hidden = false;
      return;
    }

    els.overviewEmpty.hidden = true;
    els.overviewAllocations.hidden = false;
    renderAllocations(els.overviewAllocations, allAssets());
    els.portfolioGrid.innerHTML = state.portfolios
      .map(function (portfolio) {
        var total = sumAssets(portfolio.assets);
        var typeItems = allocation(portfolio.assets, "type", allAssetTypes());
        var riskItems = allocation(portfolio.assets, "risk", RISK_LEVELS);
        return (
          '<button type="button" class="card" data-open="' +
          escapeHtml(portfolio.id) +
          '"><h2>' +
          escapeHtml(portfolio.name) +
          '</h2><p class="muted">' +
          portfolio.assets.length +
          (portfolio.assets.length === 1 ? " asset" : " assets") +
          '</p><p class="card-value">' +
          money(total) +
          '</p><div class="mini-bars">' +
          miniBar(typeItems, typeClass) +
          miniBar(riskItems, function (label) {
            return RISK_BAR[label] || "type-other";
          }) +
          "</div></button>"
        );
      })
      .join("");
  }

  function miniBar(items, classFor) {
    return (
      '<div class="bar">' +
      items
        .map(function (item) {
          return (
            '<span class="' +
            classFor(item.label) +
            '" style="width:' +
            item.share +
            '%"></span>'
          );
        })
        .join("") +
      "</div>"
    );
  }

  function renderDetail() {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;

    els.overview.hidden = true;
    els.detail.hidden = false;

    if (document.activeElement !== els.portfolioName) {
      els.portfolioName.value = portfolio.name;
    }

    var total = sumAssets(portfolio.assets);
    els.detailMeta.textContent =
      portfolio.assets.length +
      (portfolio.assets.length === 1 ? " asset" : " assets");
    els.portfolioTotal.textContent = money(total);
    renderPnlSummary();
    renderAllocations(els.detailAllocations, portfolio.assets);

    els.assetsEmpty.hidden = portfolio.assets.length > 0;
    els.assetTableBody.innerHTML = portfolio.assets
      .map(function (asset) {
        var isEditing =
          inlineEdit &&
          inlineEdit.portfolioId === portfolio.id &&
          inlineEdit.assetId === asset.id;
        var livePriced = isLivePriced(asset);
        var valueCell;
        if (livePriced) {
          valueCell =
            '<span class="value-static" title="Live-priced — switch to Custom to edit value">' +
            money(marketValue(asset)) +
            "</span>";
        } else if (isEditing) {
          valueCell =
            '<input class="value-input" data-inline-value="' +
            escapeHtml(asset.id) +
            '" type="number" min="0" step="0.01" value="' +
            asset.value +
            '">';
        } else {
          valueCell =
            '<button type="button" class="value-btn" data-edit-value="' +
            escapeHtml(asset.id) +
            '">' +
            money(asset.value) +
            "</button>";
        }
        return (
          "<tr>" +
          "<td>" +
          escapeHtml(asset.name) +
          (asset.priceUrl
            ? ' <a class="price-link" href="' +
              escapeHtml(asset.priceUrl) +
              '" target="_blank" rel="noopener noreferrer">Price</a>'
            : "") +
          (asset.tickerUnvalidated
            ? '<div class="ticker-warning-note">Ticker not validated (saved offline)</div>'
            : "") +
          "</td>" +
          "<td>" +
          escapeHtml((asset.platform || "").trim() || "—") +
          "</td>" +
          "<td>" +
          escapeHtml(asset.type) +
          "</td>" +
          '<td><span class="badge ' +
          (RISK_BADGE[asset.risk] || "") +
          '">' +
          escapeHtml(asset.risk) +
          "</span></td>" +
          '<td class="num">' +
          (asset.lastQuote && typeof asset.lastQuote.price === "number"
            ? money(asset.lastQuote.price)
            : "—") +
          (asset.lastQuote && asset.lastQuote.error
            ? '<div class="quote-error">' +
              escapeHtml(formatApiError(asset.lastQuote.error)) +
              "</div>"
            : "") +
          "</td>" +
          '<td class="num">' +
          valueCell +
          "</td>" +
          '<td class="num ' +
          pnlClass(assetPnl(asset)) +
          '">' +
          formatPnl(asset) +
          "</td>" +
          '<td class="num">' +
          percent(marketValue(asset), total) +
          "</td>" +
          '<td class="actions-col">' +
          '<button type="button" class="btn btn-link" data-edit-asset="' +
          escapeHtml(asset.id) +
          '">Edit</button>' +
          '<button type="button" class="btn btn-link" data-delete-asset="' +
          escapeHtml(asset.id) +
          '">Delete</button>' +
          "</td></tr>"
        );
      })
      .join("");

    if (inlineEdit) {
      var input = els.assetTableBody.querySelector("[data-inline-value]");
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  function fillAssetSelects() {
    var currentType = els.assetType.value;
    var currentRisk = els.assetRisk.value;
    var currentPlatform = els.assetPlatform.value;
    var types = allAssetTypes();
    els.assetType.innerHTML = types
      .map(function (type) {
        return "<option value=\"" + escapeHtml(type) + "\">" + escapeHtml(type) + "</option>";
      })
      .join("");
    els.assetRisk.innerHTML = RISK_LEVELS.map(function (risk) {
      return "<option value=\"" + escapeHtml(risk) + "\">" + escapeHtml(risk) + "</option>";
    }).join("");
    var platforms = allPlatforms();
    els.assetPlatform.innerHTML =
      '<option value="" disabled>Select a platform</option>' +
      platforms
        .map(function (platform) {
          return "<option value=\"" + escapeHtml(platform) + "\">" + escapeHtml(platform) + "</option>";
        })
        .join("");
    if (currentType) els.assetType.value = currentType;
    if (currentRisk) els.assetRisk.value = currentRisk;
    if (currentPlatform) els.assetPlatform.value = currentPlatform;
  }

  function hideNewPlatformRow() {
    els.newPlatformRow.hidden = true;
    els.newPlatformName.value = "";
  }

  function hideNewTypeRow() {
    els.newTypeRow.hidden = true;
    els.newTypeName.value = "";
  }

  function saveNewPlatform() {
    var name = els.newPlatformName.value.trim();
    if (!name) {
      els.newPlatformName.focus();
      return;
    }
    var existing = allPlatforms().find(function (platform) {
      return platform.toLowerCase() === name.toLowerCase();
    });
    if (existing) {
      fillAssetSelects();
      els.assetPlatform.value = existing;
    } else {
      state.platforms.push(name);
      saveState();
      fillAssetSelects();
      els.assetPlatform.value = name;
    }
    hideNewPlatformRow();
  }

  function saveNewType() {
    var name = els.newTypeName.value.trim();
    if (!name) {
      els.newTypeName.focus();
      return;
    }
    var existing = allAssetTypes().find(function (type) {
      return type.toLowerCase() === name.toLowerCase();
    });
    if (existing) {
      fillAssetSelects();
      els.assetType.value = existing;
    } else {
      state.assetTypes.push(name);
      saveState();
      fillAssetSelects();
      els.assetType.value = name;
    }
    if (!editingAssetId) {
      els.assetCustom.checked = defaultCustom(els.assetType.value);
      syncPriceFields();
    }
    if (!els.assetCustom.checked) {
      els.assetProvider.value = defaultProvider(els.assetType.value);
    }
    hideNewTypeRow();
  }

  function addPortfolio() {
    var portfolio = {
      id: uid(),
      name: "Untitled portfolio",
      assets: []
    };
    state.portfolios.push(portfolio);
    selectedPortfolioId = portfolio.id;
    saveState();
    render();
    els.portfolioName.focus();
    els.portfolioName.select();
  }

  function deleteSelectedPortfolio() {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    if (!confirm("Delete \"" + portfolio.name + "\" and all of its assets?")) return;
    state.portfolios = state.portfolios.filter(function (item) {
      return item.id !== portfolio.id;
    });
    selectedPortfolioId = null;
    saveState();
    render();
  }

  function openAssetDialog(assetId) {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    fillAssetSelects();
    editingAssetId = assetId || null;
    var asset = assetId
      ? portfolio.assets.find(function (item) {
          return item.id === assetId;
        })
      : null;
    els.assetDialogTitle.textContent = asset ? "Edit asset" : "Add asset";
    els.assetName.value = asset ? asset.name : "";
    els.assetPlatform.value = asset && asset.platform ? asset.platform : "";
    els.assetType.value = asset ? asset.type : allAssetTypes()[0];
    els.assetRisk.value = asset ? asset.risk : "Medium";
    els.assetValue.value = asset ? asset.value : "";
    els.assetPriceUrl.value = asset ? asset.priceUrl || "" : "";
    els.assetCustom.checked = asset
      ? isCustomAsset(asset)
      : defaultCustom(els.assetType.value);
    els.assetProvider.value = asset && asset.provider
      ? asset.provider
      : defaultProvider(els.assetType.value);
    els.assetTicker.value = asset ? asset.ticker || "" : "";
    els.assetQuantity.value = asset && asset.quantity != null ? asset.quantity : "";
    els.assetEntryPrice.value = asset && asset.entryPrice != null ? asset.entryPrice : "";
    setTickerStatus("");
    syncPriceFields();
    if (asset && asset.tickerUnvalidated && !isCustomAsset(asset)) {
      setTickerStatus(
        "Saved with warning — ticker not validated yet. Will re-check when the backend is online.",
        { warning: true }
      );
    }
    hideNewPlatformRow();
    hideNewTypeRow();
    els.assetDialog.showModal();
    els.assetName.focus();
  }

  function commitAsset(payload) {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    var tickerUnvalidated = payload.custom ? false : !!payload.tickerUnvalidated;
    if (editingAssetId) {
      var existing = portfolio.assets.find(function (asset) {
        return asset.id === editingAssetId;
      });
      if (existing) {
        var tickerChanged =
          existing.custom !== payload.custom ||
          existing.provider !== payload.provider ||
          existing.ticker !== payload.ticker;
        existing.name = payload.name;
        existing.platform = payload.platform;
        existing.type = payload.type;
        existing.risk = payload.risk;
        existing.value = payload.value;
        existing.priceUrl = payload.priceUrl;
        existing.custom = payload.custom;
        existing.provider = payload.provider;
        existing.ticker = payload.ticker;
        existing.quantity = payload.quantity;
        existing.entryPrice = payload.entryPrice;
        existing.tickerUnvalidated = tickerUnvalidated;
        if (tickerChanged) existing.lastQuote = null;
        if (existing.quantity && existing.lastQuote && existing.lastQuote.price) {
          existing.value = existing.quantity * existing.lastQuote.price;
        }
      }
    } else {
      portfolio.assets.push({
        id: uid(),
        name: payload.name,
        platform: payload.platform,
        type: payload.type,
        risk: payload.risk,
        value: payload.value,
        priceUrl: payload.priceUrl,
        custom: payload.custom,
        provider: payload.provider,
        ticker: payload.ticker,
        quantity: payload.quantity,
        entryPrice: payload.entryPrice,
        lastQuote: null,
        tickerUnvalidated: tickerUnvalidated
      });
    }

    editingAssetId = null;
    els.assetDialog.close();
    saveState();
    render();
    updateHealthWatch();
  }

  function saveAsset(event) {
    event.preventDefault();
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    var value = Number(els.assetValue.value);
    if (!isFinite(value) || value < 0) return;

    var rawUrl = els.assetPriceUrl.value.trim();
    var priceUrl = normalizePriceUrl(rawUrl);
    if (rawUrl && !priceUrl) {
      alert("Enter a valid http or https price link.");
      els.assetPriceUrl.focus();
      return;
    }

    var custom = els.assetCustom.checked;
    var payload = {
      name: els.assetName.value.trim(),
      platform: els.assetPlatform.value.trim(),
      type: els.assetType.value,
      risk: els.assetRisk.value,
      value: value,
      priceUrl: priceUrl,
      custom: custom,
      provider: custom ? "" : els.assetProvider.value,
      ticker: custom ? "" : els.assetTicker.value.trim(),
      quantity: optionalNumber(els.assetQuantity.value),
      entryPrice: optionalNumber(els.assetEntryPrice.value),
      tickerUnvalidated: false
    };
    if (!payload.name || !payload.platform) return;

    if (custom) {
      commitAsset(payload);
      return;
    }

    els.assetSubmit.disabled = true;
    validateTickerField().then(function (result) {
      els.assetSubmit.disabled = false;
      if (!result) {
        els.assetTicker.focus();
        return;
      }
      if (result.valid) {
        payload.ticker = result.ticker || payload.ticker;
        payload.provider = result.provider || payload.provider;
        payload.tickerUnvalidated = false;
        commitAsset(payload);
        return;
      }
      // F27: save-with-warning only when backend is unreachable
      if (result.backendUnresponsive) {
        payload.tickerUnvalidated = true;
        setPriceStatus(
          "Saved \"" +
            payload.name +
            "\" with ticker warning — will re-check when the backend is back."
        );
        commitAsset(payload);
        return;
      }
      els.assetTicker.focus();
    });
  }

  function deleteAsset(assetId) {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    var asset = portfolio.assets.find(function (item) {
      return item.id === assetId;
    });
    if (!asset) return;
    if (!confirm("Delete \"" + asset.name + "\"?")) return;
    portfolio.assets = portfolio.assets.filter(function (item) {
      return item.id !== assetId;
    });
    saveState();
    render();
  }

  function commitInlineValue(input) {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio || !inlineEdit) return;
    var asset = portfolio.assets.find(function (item) {
      return item.id === inlineEdit.assetId;
    });
    inlineEdit = null;
    if (!asset || isLivePriced(asset)) {
      render();
      return;
    }
    var value = Number(input.value);
    if (isFinite(value) && value >= 0) {
      asset.value = value;
      saveState();
    }
    render();
  }

  function exportJson() {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    var stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = "portfolios-" + stamp + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!isValidState(parsed)) {
          alert("That file is not a valid portfolio backup.");
          return;
        }
        if (!confirm("Replace all current portfolios with this backup?")) return;
        state = normalizeState(parsed);
        selectedPortfolioId = null;
        saveState();
        render();
        updateHealthWatch();
        updateDailyRefreshWatch();
        if (hasUnvalidatedTickers()) checkBackend();
        maybeRunDailyRefresh();
      } catch (err) {
        alert("Could not read that JSON file.");
      }
    };
    reader.readAsText(file);
  }

  document.getElementById("btn-add-portfolio").addEventListener("click", addPortfolio);
  document.getElementById("btn-add-portfolio-empty").addEventListener("click", addPortfolio);
  document.getElementById("btn-back").addEventListener("click", function () {
    selectedPortfolioId = null;
    inlineEdit = null;
    render();
  });
  document.getElementById("btn-delete-portfolio").addEventListener("click", deleteSelectedPortfolio);
  document.getElementById("btn-add-asset").addEventListener("click", function () {
    openAssetDialog(null);
  });
  document.getElementById("btn-asset-cancel").addEventListener("click", function () {
    hideNewPlatformRow();
    hideNewTypeRow();
    els.assetDialog.close();
  });
  document.getElementById("btn-add-platform").addEventListener("click", function () {
    els.newPlatformRow.hidden = false;
    els.newPlatformName.focus();
  });
  document.getElementById("btn-save-platform").addEventListener("click", saveNewPlatform);
  els.newPlatformName.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      saveNewPlatform();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      hideNewPlatformRow();
    }
  });
  document.getElementById("btn-add-type").addEventListener("click", function () {
    els.newTypeRow.hidden = false;
    els.newTypeName.focus();
  });
  document.getElementById("btn-save-type").addEventListener("click", saveNewType);
  els.newTypeName.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      saveNewType();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      hideNewTypeRow();
    }
  });
  document.getElementById("btn-refresh-prices").addEventListener("click", refreshPrices);
  if (els.dailyRefreshEnabled) {
    els.dailyRefreshEnabled.addEventListener("change", function () {
      state.dailyRefreshEnabled = !!els.dailyRefreshEnabled.checked;
      saveState();
      updateDailyRefreshWatch();
      if (!state.dailyRefreshEnabled) return;
      checkBackend().then(function () {
        maybeRunDailyRefresh();
      });
    });
  }
  document.getElementById("btn-export").addEventListener("click", exportJson);
  document.getElementById("btn-import").addEventListener("click", function () {
    els.importFile.click();
  });
  els.importFile.addEventListener("change", function (event) {
    var file = event.target.files && event.target.files[0];
    importJson(file);
    event.target.value = "";
  });
  els.currencySelect.addEventListener("change", function () {
    state.currency = els.currencySelect.value;
    saveState();
    render();
  });
  els.assetType.addEventListener("change", function () {
    if (!editingAssetId) {
      els.assetCustom.checked = defaultCustom(els.assetType.value);
      syncPriceFields();
    }
    if (!els.assetCustom.checked) {
      els.assetProvider.value = defaultProvider(els.assetType.value);
    }
  });
  els.assetCustom.addEventListener("change", syncPriceFields);
  els.assetProvider.addEventListener("change", function () {
    if (els.assetTicker.value.trim()) validateTickerField();
  });
  els.assetTicker.addEventListener("blur", function () {
    if (els.assetTicker.value.trim()) validateTickerField();
  });
  els.assetForm.addEventListener("submit", saveAsset);
  els.portfolioName.addEventListener("change", function () {
    var portfolio = findPortfolio(selectedPortfolioId);
    if (!portfolio) return;
    var name = els.portfolioName.value.trim() || "Untitled portfolio";
    portfolio.name = name;
    els.portfolioName.value = name;
    saveState();
    render();
  });

  els.portfolioGrid.addEventListener("click", function (event) {
    var button = event.target.closest("[data-open]");
    if (!button) return;
    selectedPortfolioId = button.getAttribute("data-open");
    render();
  });

  els.assetTableBody.addEventListener("click", function (event) {
    var editValue = event.target.closest("[data-edit-value]");
    var editAsset = event.target.closest("[data-edit-asset]");
    var deleteBtn = event.target.closest("[data-delete-asset]");
    if (editValue) {
      var editAssetId = editValue.getAttribute("data-edit-value");
      var portfolioForEdit = findPortfolio(selectedPortfolioId);
      var assetForEdit = portfolioForEdit
        ? portfolioForEdit.assets.find(function (item) {
            return item.id === editAssetId;
          })
        : null;
      if (!assetForEdit || isLivePriced(assetForEdit)) return;
      inlineEdit = {
        portfolioId: selectedPortfolioId,
        assetId: editAssetId
      };
      render();
      return;
    }
    if (editAsset) {
      openAssetDialog(editAsset.getAttribute("data-edit-asset"));
      return;
    }
    if (deleteBtn) {
      deleteAsset(deleteBtn.getAttribute("data-delete-asset"));
    }
  });

  els.assetTableBody.addEventListener("keydown", function (event) {
    if (event.target.matches("[data-inline-value]") && event.key === "Enter") {
      event.preventDefault();
      commitInlineValue(event.target);
    }
    if (event.target.matches("[data-inline-value]") && event.key === "Escape") {
      inlineEdit = null;
      render();
    }
  });

  els.assetTableBody.addEventListener("focusout", function (event) {
    if (event.target.matches("[data-inline-value]")) {
      commitInlineValue(event.target);
    }
  });

  fillAssetSelects();
  render();
  updateDailyRefreshWatch();
  checkBackend().then(function () {
    updateHealthWatch();
    maybeRunDailyRefresh();
  });
})();
