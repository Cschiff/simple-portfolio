(function () {
  "use strict";

  var STORAGE_KEY = "finance-portfolios-v1";
  /** Previous successful primary document — used when primary fails to load (Phase 3). */
  var LAST_GOOD_KEY = "finance-portfolios-v1-last-good";
  /** Raw bytes preserved when primary JSON/schema load fails (Phase 3). */
  var CORRUPT_KEY = "finance-portfolios-v1-corrupt";
  var DEFAULT_TYPES = ["Cash", "Stocks", "Bonds", "Crypto", "Real Estate", "Other"];
  var DEFAULT_PLATFORMS = ["Binance", "Nexo", "Interactive Brokers"];
  var RISK_LEVELS = ["Low", "Medium", "High"];
  /** Floor for client quote abort; backend per-call timeout is 20s (F25 / Phase 1). */
  var QUOTE_TIMEOUT_FLOOR_MS = 25000;
  /** Soft cap so a huge Finnhub set cannot hang the UI forever. */
  var QUOTE_TIMEOUT_CAP_MS = 120000;
  /** Matches backend FINNHUB_WORKERS — used to size the client abort budget. */
  var FINNHUB_CONCURRENCY = 3;
  var BACKEND_PROVIDER_TIMEOUT_MS = 20000;
  /** @deprecated Prefer quoteFetchTimeoutMs(uniqueFinnhubCount); kept as floor default. */
  var QUOTE_FETCH_TIMEOUT_MS = QUOTE_TIMEOUT_FLOOR_MS;
  /**
   * Client abort for /api/lookup. Backend may make two 20s provider calls
   * (CoinGecko price + search), so budget is 2 * 20s + 5s.
   */
  var LOOKUP_TIMEOUT_MS = BACKEND_PROVIDER_TIMEOUT_MS * 2 + 5000;
  /** Cap concurrent recovery lookups so health recovery does not stampede Finnhub. */
  var REVALIDATE_LOOKUP_CONCURRENCY = 2;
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
    currencyLabel: document.getElementById("currency-label"),
    importFile: document.getElementById("import-file"),
    portfolioName: document.getElementById("portfolio-name"),
    detailMeta: document.getElementById("detail-meta"),
    portfolioTotal: document.getElementById("portfolio-total"),
    detailAllocations: document.getElementById("detail-allocations"),
    assetTableBody: document.getElementById("asset-table-body"),
    assetsEmpty: document.getElementById("assets-empty"),
    portfolioHistoryBody: document.getElementById("portfolio-history-body"),
    portfolioHistoryEmpty: document.getElementById("portfolio-history-empty"),
    historyDialog: document.getElementById("history-dialog"),
    historyDialogTitle: document.getElementById("history-dialog-title"),
    historyDialogMeta: document.getElementById("history-dialog-meta"),
    assetHistoryBody: document.getElementById("asset-history-body"),
    assetHistoryEmpty: document.getElementById("asset-history-empty"),
    orderDialog: document.getElementById("order-dialog"),
    orderForm: document.getElementById("order-form"),
    orderDialogTitle: document.getElementById("order-dialog-title"),
    orderDialogAsset: document.getElementById("order-dialog-asset"),
    orderSide: document.getElementById("order-side"),
    orderQuantity: document.getElementById("order-quantity"),
    orderPrice: document.getElementById("order-price"),
    orderDate: document.getElementById("order-date"),
    orderFees: document.getElementById("order-fees"),
    orderAccount: document.getElementById("order-account"),
    orderAccountSuggestions: document.getElementById("order-account-suggestions"),
    orderNotes: document.getElementById("order-notes"),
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
    pnlSummary: document.getElementById("pnl-summary"),
    detailPnl: document.getElementById("detail-pnl"),
    overviewIndicators: document.getElementById("overview-indicators"),
    detailIndicators: document.getElementById("detail-indicators"),
    portfolioIndicators: document.getElementById("portfolio-indicators"),
    historyIndicators: document.getElementById("history-indicators"),
    priceStatus: document.getElementById("price-status"),
    dailyRefreshEnabled: document.getElementById("daily-refresh-enabled"),
    newPlatformRow: document.getElementById("new-platform-row"),
    newPlatformName: document.getElementById("new-platform-name"),
    newTypeRow: document.getElementById("new-type-row"),
    newTypeName: document.getElementById("new-type-name"),
    importDialog: document.getElementById("import-dialog"),
    importDiffSummary: document.getElementById("import-diff-summary"),
    importDiffWarnings: document.getElementById("import-diff-warnings"),
    importDiffBlock: document.getElementById("import-diff-block"),
    importConfirm: document.getElementById("btn-import-confirm"),
    importCancel: document.getElementById("btn-import-cancel"),
    recoveryBanner: document.getElementById("storage-recovery-banner"),
    recoveryMessage: document.getElementById("storage-recovery-message"),
    recoveryExportRaw: document.getElementById("btn-recovery-export-raw"),
    recoveryRestore: document.getElementById("btn-recovery-restore"),
    recoveryDismiss: document.getElementById("btn-recovery-dismiss"),
    tabBanner: document.getElementById("storage-tab-banner"),
    tabReload: document.getElementById("btn-tab-reload"),
    tabKeep: document.getElementById("btn-tab-keep"),
    loadBanner: document.getElementById("storage-load-banner"),
    loadMessage: document.getElementById("storage-load-message"),
    loadDismiss: document.getElementById("btn-load-dismiss")
  };

  var API_BASE =
    window.location.protocol === "http:" && window.location.port === "8000"
      ? ""
      : "http://127.0.0.1:8000";

  var Orders = window.PortfolioOrders;
  if (!Orders) {
    throw new Error("orders.js must load before app.js");
  }
  var uid = Orders.uid;
  var localDateString = Orders.localDateString;
  var optionalNumber = Orders.optionalNumber;
  var emptyOrderResults = Orders.emptyOrderResults;
  var isOrderDate = Orders.isOrderDate;
  var compareOrders = Orders.compareOrders;
  var normalizeOrder = Orders.normalizeOrder;
  var migrateAssetOrders = Orders.migrateAssetOrders;
  var computeAssetOrders = Orders.computeAssetOrders;
  var findOversell = Orders.findOversell;
  var recomputeOrderResults = Orders.recomputeOrderResults;
  var hasAssetOrders = Orders.hasAssetOrders;
  var remainingQuantity = Orders.remainingQuantity;
  var isClosedHolding = Orders.isClosedHolding;
  var syncDerivedAssetValue = Orders.syncDerivedAssetValue;
  var isCustomAsset = Orders.isCustomAsset;

  var loadedValidStorage = false;
  /** Set when primary localStorage failed parse/validate; raw kept for export (Phase 3). */
  var storageRecovery = null;
  /** One-time load warnings (e.g. dropped orders) after a successful normalize (Phase 3). */
  var loadWarnings = null;
  /** Another tab wrote the primary key while this page is open (Phase 3). */
  var tabConflict = false;
  var state = loadState();
  if (loadedValidStorage) saveState();
  var selectedPortfolioId = null;
  var editingAssetId = null;
  var historyAssetId = null;
  var orderAssetId = null;
  var editingOrderId = null;
  var inlineEdit = null;
  /** null = unknown, true/false after last health check (F27 recovery). */
  var backendOnline = null;
  var healthWatchTimer = null;
  var dailyRefreshTimer = null;
  var dailyRefreshInFlight = false;
  /** In-flight refresh promise — mutex so clicks/daily cannot overlap runAttempt (Phase 1). */
  var refreshInFlight = null;
  var revalidateInFlight = null;
  /** Pending normalized import awaiting Confirm on the preview dialog (Phase 2). */
  var pendingImport = null;

  function defaultState() {
    return {
      version: 1,
      currency: "USD",
      assetTypes: DEFAULT_TYPES.slice(),
      platforms: DEFAULT_PLATFORMS.slice(),
      // F28: optional daily schedule (off by default); last run is local YYYY-MM-DD
      dailyRefreshEnabled: false,
      lastDailyRefreshDate: null,
      portfolios: [],
      orderResults: emptyOrderResults()
    };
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

  /**
   * Explicit schema path for known document versions. Stays on version 1 unless an
   * incompatible bump is required. Unknown future versions refuse clearly (Phase 3).
   */
  function migrateState(data) {
    if (!data || typeof data !== "object") {
      return { ok: false, error: "Portfolio data is not an object.", data: null };
    }
    var version = data.version;
    if (version === 1) {
      return { ok: true, data: data };
    }
    if (typeof version === "number" && isFinite(version) && version > 1) {
      return {
        ok: false,
        error:
          "Unsupported portfolio version " +
          version +
          ". This app supports version 1 only.",
        data: null
      };
    }
    if (typeof version === "number" && isFinite(version) && version < 1) {
      return {
        ok: false,
        error: "Unsupported portfolio version " + version + ".",
        data: null
      };
    }
    return {
      ok: false,
      error: "Missing or unknown portfolio version. This app supports version 1.",
      data: null
    };
  }

  function normalizeState(data) {
    var next = defaultState();
    // F10: USD is the only money base; coerce older imports (EUR/GBP/…) to USD without FX.
    next.currency = "USD";
    next.dailyRefreshEnabled = !!data.dailyRefreshEnabled;
    next.lastDailyRefreshDate = normalizeDailyRefreshDate(data.lastDailyRefreshDate);
    next.assetTypes = mergeAssetTypes(data.assetTypes, data.portfolios);
    next.platforms = mergePlatforms(data.platforms, data.portfolios);
    next.portfolios = data.portfolios.map(function (portfolio) {
      return {
        id: portfolio.id,
        name: portfolio.name,
        assets: portfolio.assets.map(function (asset) {
          var nextAsset = {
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
            lastQuote: asset.lastQuote && typeof asset.lastQuote === "object" ? asset.lastQuote : null,
            // F27: saved while backend was unreachable; re-checked on recovery
            tickerUnvalidated: !asset.custom && !!asset.tickerUnvalidated,
            orders: []
          };
          // F38: skip migration when orders is already an array (including empty).
          if (Array.isArray(asset.orders)) {
            nextAsset.orders = asset.orders
              .map(function (order) {
                return normalizeOrder(order, nextAsset);
              })
              .filter(Boolean);
          } else {
            nextAsset.orders = migrateAssetOrders(asset, nextAsset);
          }
          return nextAsset;
        })
      };
    });
    recomputeOrderResults(next);
    return next;
  }

  function enterCorruptRecovery(raw, reason) {
    storageRecovery = {
      raw: typeof raw === "string" ? raw : "",
      reason: reason || "Stored portfolio data could not be loaded."
    };
    try {
      if (storageRecovery.raw) localStorage.setItem(CORRUPT_KEY, storageRecovery.raw);
    } catch (err) {
      // Keep in-memory raw even if localStorage refuses the corrupt copy.
    }
    loadedValidStorage = false;
    return defaultState();
  }

  function loadState() {
    storageRecovery = null;
    loadWarnings = null;
    loadedValidStorage = false;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        return enterCorruptRecovery(raw, "Stored portfolio data is not valid JSON.");
      }
      var migrated = migrateState(parsed);
      if (!migrated.ok) {
        return enterCorruptRecovery(raw, migrated.error);
      }
      if (!isValidState(migrated.data)) {
        return enterCorruptRecovery(raw, "Stored portfolio data failed validation.");
      }
      var issues = collectImportIssues(migrated.data);
      if (issues.droppedOrders.length) {
        loadWarnings = { droppedOrders: issues.droppedOrders.slice() };
      }
      loadedValidStorage = true;
      return normalizeState(migrated.data);
    } catch (err) {
      return defaultState();
    }
  }

  function saveState() {
    var oversell = findOversell(state);
    if (oversell) {
      alert(
        'Cannot save: a sell on "' +
          oversell +
          '" is larger than the shares bought before that date.'
      );
      return false;
    }
    recomputeOrderResults(state);
    var payload = JSON.stringify(state);
    var previous = null;
    try {
      previous = localStorage.getItem(STORAGE_KEY);
    } catch (readErr) {
      previous = null;
    }
    try {
      localStorage.setItem(STORAGE_KEY, payload);
    } catch (writeErr) {
      alert(
        "Could not save portfolios to this browser (storage full or blocked). " +
          "Export a backup now so you do not lose your changes. " +
          "The previously saved document was left intact."
      );
      return false;
    }
    if (previous && previous !== payload) {
      try {
        localStorage.setItem(LAST_GOOD_KEY, previous);
      } catch (snapshotErr) {
        // Primary save succeeded; last-good is best-effort.
      }
    }
    try {
      localStorage.removeItem(CORRUPT_KEY);
    } catch (clearErr) {
      // ignore
    }
    return true;
  }

  /** Apply an orders change, block oversell, and restore the previous timeline on failure. */
  function commitAssetOrders(asset, nextOrders) {
    if (!asset) return false;
    var previous = Array.isArray(asset.orders) ? asset.orders.slice() : [];
    asset.orders = nextOrders;
    var computed = computeAssetOrders(asset, localDateString());
    if (computed.oversell) {
      asset.orders = previous;
      recomputeOrderResults(state);
      oversellAlert(asset.name);
      return false;
    }
    if (!saveState()) {
      asset.orders = previous;
      recomputeOrderResults(state);
      return false;
    }
    return true;
  }

  function assetOrderResult(asset) {
    if (!asset || !state.orderResults || !state.orderResults.byAssetId) return null;
    return state.orderResults.byAssetId[asset.id] || null;
  }

  function findAssetInPortfolio(portfolio, assetId) {
    if (!portfolio || !assetId) return null;
    return (
      portfolio.assets.find(function (item) {
        return item.id === assetId;
      }) || null
    );
  }

  function oversellAlert(assetName) {
    alert(
      'Cannot save: a sell on "' +
        (assetName || "asset") +
        '" is larger than the shares bought before that date.'
    );
  }

  function formatQuantity(value) {
    var number = Number(value);
    if (!isFinite(number)) return "—";
    return String(number);
  }

  function displayOrders(orders) {
    return (orders || []).slice().sort(function (a, b) {
      return compareOrders(b, a);
    });
  }

  function portfolioOrderRows(portfolio) {
    var rows = [];
    (portfolio.assets || []).forEach(function (asset) {
      (asset.orders || []).forEach(function (order) {
        rows.push({ asset: asset, order: order });
      });
    });
    rows.sort(function (a, b) {
      var byOrder = compareOrders(b.order, a.order);
      if (byOrder) return byOrder;
      var nameA = String(a.asset.name || "");
      var nameB = String(b.asset.name || "");
      if (nameA < nameB) return -1;
      if (nameA > nameB) return 1;
      return 0;
    });
    return rows;
  }

  function accountSuggestions() {
    var list = [];
    var seen = {};
    allPlatforms().forEach(function (name) {
      addUniqueLabel(list, seen, name);
    });
    allAssets().forEach(function (asset) {
      addUniqueLabel(list, seen, asset.platform);
      (asset.orders || []).forEach(function (order) {
        addUniqueLabel(list, seen, order.account);
      });
    });
    return list;
  }

  function fillAccountSuggestions() {
    if (!els.orderAccountSuggestions) return;
    els.orderAccountSuggestions.innerHTML = accountSuggestions()
      .map(function (name) {
        return '<option value="' + escapeHtml(name) + '"></option>';
      })
      .join("");
  }

  function orderRowActions(assetId, orderId) {
    return (
      '<button type="button" class="btn btn-link" data-edit-order="' +
      escapeHtml(orderId) +
      '" data-order-asset="' +
      escapeHtml(assetId) +
      '">Edit</button>' +
      '<button type="button" class="btn btn-link" data-delete-order="' +
      escapeHtml(orderId) +
      '" data-order-asset="' +
      escapeHtml(assetId) +
      '">Delete</button>'
    );
  }

  function sideBadge(side) {
    var label = side === "sell" ? "Sell" : "Buy";
    return (
      '<span class="' +
      (side === "sell" ? "side-sell" : "side-buy") +
      '">' +
      label +
      "</span>"
    );
  }

  function renderOrderCells(order, includeAssetName, assetName) {
    return (
      "<td>" +
      escapeHtml(order.date) +
      "</td>" +
      (includeAssetName ? "<td>" + escapeHtml(assetName || "—") + "</td>" : "") +
      "<td>" +
      sideBadge(order.side) +
      "</td>" +
      '<td class="num">' +
      escapeHtml(formatQuantity(order.quantity)) +
      "</td>" +
      '<td class="num">' +
      money(order.price) +
      "</td>" +
      '<td class="num">' +
      money(order.fees || 0) +
      "</td>" +
      "<td>" +
      escapeHtml((order.account || "").trim() || "—") +
      "</td>" +
      "<td>" +
      escapeHtml((order.notes || "").trim() || "—") +
      "</td>"
    );
  }

  function marketValue(asset) {
    if (!asset) return 0;
    if (isClosedHolding(asset)) return 0;
    if (isCustomAsset(asset)) return Number(asset.value) || 0;
    var qty = remainingQuantity(asset);
    if (qty > 0 && asset.lastQuote && typeof asset.lastQuote.price === "number") {
      return qty * asset.lastQuote.price;
    }
    return Number(asset.value) || 0;
  }

  /** Live-priced rows use remaining qty × lastQuote; inline value edit is disabled (F4). */
  function isLivePriced(asset) {
    if (!asset || asset.custom) return false;
    return Boolean(
      remainingQuantity(asset) > 0 &&
        asset.lastQuote &&
        typeof asset.lastQuote.price === "number"
    );
  }

  function pnlClass(value) {
    if (value == null || value === 0) return "";
    return value > 0 ? "pnl-up" : "pnl-down";
  }

  function formatSignedMoney(value) {
    if (value == null || !isFinite(value)) return "—";
    var sign = value > 0 ? "+" : value < 0 ? "−" : "";
    return sign + money(Math.abs(value));
  }

  function formatWinRate(value) {
    if (value == null || !isFinite(value)) return "—";
    return (value * 100).toFixed(1) + "%";
  }

  function formatAhpDays(value) {
    if (value == null || !isFinite(value)) return "—";
    return value.toFixed(1) + "d";
  }

  function formatCostWeight(value) {
    if (value == null || !isFinite(value)) return "—";
    return (value * 100).toFixed(1) + "%";
  }

  function formatAverageBuy(value) {
    if (value == null || !isFinite(value)) return "—";
    return money(value);
  }

  function formatNetInvestment(value, hasOrders) {
    if (!hasOrders || value == null || !isFinite(value)) return "—";
    return money(value);
  }

  function indicatorItem(label, valueHtml, indicatorId) {
    return (
      '<div class="indicator-item"' +
      (indicatorId ? ' data-indicator="' + escapeHtml(indicatorId) + '"' : "") +
      '><div class="indicator-label">' +
      escapeHtml(label) +
      '</div><div class="indicator-value">' +
      valueHtml +
      "</div></div>"
    );
  }

  function formatPnl(asset) {
    if (!hasAssetOrders(asset)) return "—";
    var result = assetOrderResult(asset);
    if (!result) return "—";
    return (
      '<div class="pnl-split">' +
      '<div class="pnl-line ' +
      pnlClass(result.unrealizedPnl) +
      '">U ' +
      formatSignedMoney(result.unrealizedPnl) +
      "</div>" +
      '<div class="pnl-line ' +
      pnlClass(result.realizedPnl) +
      '">R ' +
      formatSignedMoney(result.realizedPnl) +
      "</div></div>"
    );
  }

  function formatAssetRowIndicators(asset) {
    if (!hasAssetOrders(asset)) {
      return '<div class="asset-indicators">No orders yet</div>';
    }
    var result = assetOrderResult(asset);
    if (!result) return "";
    return (
      '<div class="asset-indicators" data-asset-indicators="' +
      escapeHtml(asset.id) +
      '">' +
      "<div>Avg buy " +
      escapeHtml(formatAverageBuy(result.averageBuyPrice)) +
      " · Cost wt " +
      escapeHtml(formatCostWeight(result.costWeight)) +
      "</div>" +
      "<div>Net " +
      escapeHtml(formatNetInvestment(result.netInvestment, true)) +
      " · Win " +
      escapeHtml(formatWinRate(result.winRate)) +
      "</div>" +
      "<div>AHP closed " +
      escapeHtml(formatAhpDays(result.ahpClosedDays)) +
      " · open " +
      escapeHtml(formatAhpDays(result.ahpOpenDays)) +
      "</div></div>"
    );
  }

  function formatAssetCostWeight(asset) {
    if (!hasAssetOrders(asset)) return "—";
    var result = assetOrderResult(asset);
    if (!result) return "—";
    return formatCostWeight(result.costWeight);
  }

  function fillPnl(el, rollup, assets) {
    if (!el) return;
    var hasOrders = (assets || []).some(hasAssetOrders);
    if (!hasOrders) {
      el.textContent = "";
      el.className = "muted";
      return;
    }
    var unrealized = rollup ? rollup.unrealizedPnl : null;
    var realized = rollup && rollup.realizedPnl != null ? rollup.realizedPnl : 0;
    el.className = "muted";
    el.innerHTML =
      '<span class="' +
      pnlClass(unrealized) +
      '">Unrealized ' +
      formatSignedMoney(unrealized) +
      "</span>" +
      '<span class="' +
      pnlClass(realized) +
      '">Realized ' +
      formatSignedMoney(realized) +
      "</span>";
  }

  function renderPnlSummary() {
    fillPnl(
      els.pnlSummary,
      state.orderResults && state.orderResults.overview,
      allAssets()
    );
    var portfolio = selectedPortfolioId && findPortfolio(selectedPortfolioId);
    fillPnl(
      els.detailPnl,
      portfolio && state.orderResults && state.orderResults.byPortfolioId
        ? state.orderResults.byPortfolioId[portfolio.id]
        : null,
      portfolio ? portfolio.assets : []
    );
  }

  function fillCompactIndicators(el, rollup, assets) {
    if (!el) return;
    var hasAssets = !!(assets && assets.length);
    if (!hasAssets) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    var hasOrders = assets.some(hasAssetOrders);
    el.hidden = false;
    el.className = "muted indicator-line";
    el.innerHTML =
      "<span>Net investment " +
      escapeHtml(formatNetInvestment(rollup && rollup.netInvestment, hasOrders)) +
      "</span>" +
      "<span>Win rate " +
      escapeHtml(formatWinRate(hasOrders ? rollup && rollup.winRate : null)) +
      "</span>";
  }

  function pnlValueHtml(value, hasOrders) {
    if (!hasOrders) return "—";
    return (
      '<span class="' +
      pnlClass(value) +
      '">' +
      escapeHtml(formatSignedMoney(value)) +
      "</span>"
    );
  }

  function fillRollupGrid(el, rollup, assets) {
    if (!el) return;
    if (!(assets && assets.length)) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    var hasOrders = assets.some(hasAssetOrders);
    el.hidden = false;
    el.innerHTML =
      indicatorItem(
        "Remaining cost",
        escapeHtml(hasOrders ? money((rollup && rollup.remainingCostBasis) || 0) : "—"),
        "remaining-cost"
      ) +
      indicatorItem(
        "Net investment",
        escapeHtml(formatNetInvestment(rollup && rollup.netInvestment, hasOrders)),
        "net-investment"
      ) +
      indicatorItem(
        "Win rate",
        escapeHtml(formatWinRate(hasOrders ? rollup && rollup.winRate : null)),
        "win-rate"
      ) +
      indicatorItem(
        "AHP closed",
        escapeHtml(formatAhpDays(hasOrders ? rollup && rollup.ahpClosedDays : null)),
        "ahp-closed"
      ) +
      indicatorItem(
        "AHP open",
        escapeHtml(formatAhpDays(hasOrders ? rollup && rollup.ahpOpenDays : null)),
        "ahp-open"
      ) +
      indicatorItem(
        "Unrealized P/L",
        pnlValueHtml(rollup && rollup.unrealizedPnl, hasOrders),
        "unrealized-pnl"
      ) +
      indicatorItem(
        "Realized P/L",
        pnlValueHtml(rollup && rollup.realizedPnl, hasOrders),
        "realized-pnl"
      );
  }

  function fillAssetIndicatorGrid(el, asset) {
    if (!el) return;
    if (!asset) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    var hasOrders = hasAssetOrders(asset);
    var result = hasOrders ? assetOrderResult(asset) : null;
    el.hidden = false;
    el.innerHTML =
      indicatorItem(
        "Average buy",
        escapeHtml(formatAverageBuy(result && result.averageBuyPrice)),
        "average-buy"
      ) +
      indicatorItem(
        "Remaining cost",
        escapeHtml(hasOrders ? money((result && result.remainingCostBasis) || 0) : "—"),
        "remaining-cost"
      ) +
      indicatorItem(
        "Cost weight",
        escapeHtml(formatCostWeight(result && result.costWeight)),
        "cost-weight"
      ) +
      indicatorItem(
        "Net investment",
        escapeHtml(formatNetInvestment(result && result.netInvestment, hasOrders)),
        "net-investment"
      ) +
      indicatorItem(
        "Win rate",
        escapeHtml(formatWinRate(hasOrders ? result && result.winRate : null)),
        "win-rate"
      ) +
      indicatorItem(
        "AHP closed",
        escapeHtml(formatAhpDays(result && result.ahpClosedDays)),
        "ahp-closed"
      ) +
      indicatorItem(
        "AHP open",
        escapeHtml(formatAhpDays(result && result.ahpOpenDays)),
        "ahp-open"
      ) +
      indicatorItem(
        "Unrealized P/L",
        pnlValueHtml(result && result.unrealizedPnl, hasOrders),
        "unrealized-pnl"
      ) +
      indicatorItem(
        "Realized P/L",
        pnlValueHtml(result && result.realizedPnl, hasOrders),
        "realized-pnl"
      );
  }

  function renderScopeIndicators() {
    var overviewAssets = allAssets();
    var overviewRollup = state.orderResults && state.orderResults.overview;
    fillCompactIndicators(els.overviewIndicators, overviewRollup, overviewAssets);

    var portfolio = selectedPortfolioId && findPortfolio(selectedPortfolioId);
    var portfolioRollup =
      portfolio && state.orderResults && state.orderResults.byPortfolioId
        ? state.orderResults.byPortfolioId[portfolio.id]
        : null;
    var portfolioAssets = portfolio ? portfolio.assets : [];
    fillCompactIndicators(els.detailIndicators, portfolioRollup, portfolioAssets);
    fillRollupGrid(els.portfolioIndicators, portfolioRollup, portfolioAssets);
  }

  function ensureFreshOrderResults() {
    var today = localDateString();
    if (!state.orderResults || state.orderResults.asOfDate !== today) {
      recomputeOrderResults(state);
    }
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
    // Client lookup/quote abort is a timeout, not "backend down" (Phase 4).
    if (err.code === "TIMEOUT") return false;
    if (err.name === "TypeError") return true;
    var msg = String(err.message || "").toLowerCase();
    return (
      msg.indexOf("failed to fetch") !== -1 ||
      msg.indexOf("networkerror") !== -1 ||
      msg.indexOf("load failed") !== -1 ||
      msg.indexOf("network request failed") !== -1
    );
  }

  function isLookupTimeoutError(err) {
    if (!err) return false;
    if (err.code === "TIMEOUT") return true;
    if (err.name === "AbortError") return true;
    return isTimeoutError(err);
  }

  var LOOKUP_CHECK_INCOMPLETE = {
    provider_error: true,
    rate_limited: true,
    timeout: true,
    config: true
  };

  function lookupErrorClass(result) {
    if (!result) return "";
    var cls = String(result.errorClass || "").trim();
    if (cls) return cls;
    return "";
  }

  function isLookupCheckIncomplete(result) {
    return !!LOOKUP_CHECK_INCOMPLETE[lookupErrorClass(result)];
  }

  function lookupFailureMessage(result) {
    var cls = lookupErrorClass(result);
    var apiError = formatApiError(result && result.error);
    if (cls === "timeout") {
      return "Ticker check timed out. The check could not run.";
    }
    if (cls === "rate_limited") {
      var rateText = "Ticker check could not run: provider rate limited.";
      if (result && result.retryAfter) {
        rateText += " Retry-After: " + result.retryAfter + ".";
      } else if (apiError) {
        rateText += " " + apiError;
      }
      return rateText;
    }
    if (cls === "config") {
      return (
        "Ticker check could not run: " +
        (apiError || "missing Finnhub API key in backend/.env.dev.")
      );
    }
    if (cls === "provider_error") {
      var providerText = apiError || "Provider failed.";
      if (/unknown ticker/i.test(providerText)) providerText = "Provider failed.";
      return "Ticker check could not run: " + providerText;
    }
    return apiError || "Unknown ticker.";
  }

  function mapWithConcurrency(items, limit, worker) {
    var list = items || [];
    var cap = Math.max(1, Number(limit) || 1);
    var next = 0;
    function runOne() {
      if (next >= list.length) return Promise.resolve();
      var index = next;
      next += 1;
      return Promise.resolve(worker(list[index], index)).then(runOne);
    }
    var starters = [];
    var n = Math.min(cap, list.length);
    for (var i = 0; i < n; i += 1) starters.push(runOne());
    return Promise.all(starters);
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
    var incompleteNames = [];
    var clearedAny = false;

    revalidateInFlight = mapWithConcurrency(
      flagged,
      REVALIDATE_LOOKUP_CONCURRENCY,
      function (asset) {
        return lookupTicker(asset.provider, asset.ticker)
          .then(function (result) {
            if (result && result.valid) {
              asset.tickerUnvalidated = false;
              clearedAny = true;
              if (result.ticker) asset.ticker = result.ticker;
              return;
            }
            if (isLookupCheckIncomplete(result)) {
              // Backend answered, but the check could not run — keep the flag.
              incompleteNames.push(asset.name || asset.ticker);
              asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
                error: lookupFailureMessage(result)
              });
              return;
            }
            // Validation completed (backend answered) — clear pending flag once
            asset.tickerUnvalidated = false;
            clearedAny = true;
            invalidNames.push(asset.name || asset.ticker);
            asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
              error: lookupFailureMessage(result)
            });
          })
          .catch(function (err) {
            if (isLookupTimeoutError(err) || isBackendUnresponsiveError(err)) {
              if (isLookupTimeoutError(err)) {
                incompleteNames.push(asset.name || asset.ticker);
                asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
                  error: lookupFailureMessage({ errorClass: "timeout" })
                });
              }
              return;
            }
            asset.tickerUnvalidated = false;
            clearedAny = true;
            invalidNames.push(asset.name || asset.ticker);
            asset.lastQuote = Object.assign({}, asset.lastQuote || {}, {
              error: formatApiError(err && err.message) || "Ticker lookup failed."
            });
          });
      }
    )
      .then(function () {
        if (clearedAny || incompleteNames.length) {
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
        } else if (incompleteNames.length) {
          setPriceStatus(
            "Ticker check could not run after backend recovery: " +
              incompleteNames.join(", ") +
              ".",
            true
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
    return fetchJsonWithTimeout(
      API_BASE + "/api/lookup?" + params.toString(),
      {},
      LOOKUP_TIMEOUT_MS
    );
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
        var incomplete = isLookupCheckIncomplete(result);
        setTickerStatus(lookupFailureMessage(result), {
          error: true,
          suggestions: incomplete ? [] : result.suggestions
        });
        return result;
      })
      .catch(function (err) {
        if (isLookupTimeoutError(err)) {
          setTickerStatus(lookupFailureMessage({ errorClass: "timeout" }), {
            error: true
          });
          return { valid: false, errorClass: "timeout" };
        }
        if (isBackendUnresponsiveError(err)) {
          setTickerStatus(
            "Backend unreachable. You can save with a warning; validation will retry when it is back.",
            { warning: true }
          );
          return { valid: false, backendUnresponsive: true };
        }
        var httpMessage = formatApiError(err && err.message) || "Ticker lookup failed.";
        if (/unknown ticker/i.test(httpMessage)) {
          httpMessage = "Ticker lookup failed.";
        }
        setTickerStatus("Ticker check could not run: " + httpMessage, {
          error: true
        });
        return { valid: false, errorClass: "provider_error" };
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

  function quoteDatePart(asOf) {
    var match = String(asOf || "").trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : "";
  }

  function utcDateString(date) {
    var d = date || new Date();
    var month = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return (
      d.getUTCFullYear() +
      "-" +
      (month < 10 ? "0" : "") +
      month +
      "-" +
      (day < 10 ? "0" : "") +
      day
    );
  }

  function quoteAgeLabel(lastQuote) {
    if (!lastQuote) return "";
    var asOfDate = quoteDatePart(lastQuote.asOf);
    if (!asOfDate) return "";
    if (lastQuote.cached || asOfDate !== utcDateString()) {
      return "as of " + asOfDate;
    }
    return "";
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
      syncDerivedAssetValue(asset);
      return;
    }
    if (quote.error) {
      var previous = asset.lastQuote;
      var keepPrice = previous && typeof previous.price === "number";
      asset.lastQuote = {
        price: keepPrice ? previous.price : null,
        currency: keepPrice ? previous.currency || quote.currency : quote.currency,
        asOf: keepPrice ? previous.asOf || quote.asOf : quote.asOf,
        cached: keepPrice ? !!previous.cached : !!quote.cached,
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
          (asset.lastQuote && asset.lastQuote.currency) || "USD",
        asOf: (asset.lastQuote && asset.lastQuote.asOf) || null,
        cached: !!(asset.lastQuote && asset.lastQuote.cached),
        error: message
      };
    });
  }

  function refreshPrices() {
    // Mutex: overlapping click/daily shares the in-flight cycle; never starts a second POST.
    if (refreshInFlight) return refreshInFlight;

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
      return Promise.resolve({ skipped: true, reason: "empty" });
    }

    var assetsById = {};
    allAssets().forEach(function (asset) {
      assetsById[asset.id] = asset;
    });
    var errorMessages = [];
    var pending = requests.slice();
    var attempt = 1;

    function finish() {
      recomputeOrderResults(state);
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
      var timeoutMs = quoteFetchTimeoutMs(countUniqueFinnhub(pending));
      setPriceStatus(
        attempt === 1
          ? "Refreshing prices..."
          : "Refreshing prices (attempt " +
              attempt +
              " of " +
              QUOTE_MAX_ATTEMPTS +
              ")..."
      );
      return fetchJsonWithTimeout(
        API_BASE + "/api/quotes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ quotes: pending, currency: "USD" })
        },
        timeoutMs
      )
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
                  currency: "USD"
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

    refreshInFlight = runAttempt().then(
      function () {
        refreshInFlight = null;
        return { skipped: false };
      },
      function (err) {
        refreshInFlight = null;
        throw err;
      }
    );
    return refreshInFlight;
  }

  /** F28: one scheduled refresh per local day while the page is open (reuses F25). */
  function maybeRunDailyRefresh() {
    if (!state.dailyRefreshEnabled) return;
    if (dailyRefreshInFlight) return;
    if (backendOnline !== true) return;
    var today = localDateString();
    if (state.lastDailyRefreshDate === today) return;
    // Do not consume the day if another refresh is already running (Phase 1 mutex).
    if (refreshInFlight) return;

    dailyRefreshInFlight = true;
    var cycle = refreshPrices();
    if (!cycle || typeof cycle.then !== "function") {
      dailyRefreshInFlight = false;
      return;
    }
    return cycle
      .then(function () {
        // Commit date only after the attempt cycle settles (success, hard errors, or empty).
        state.lastDailyRefreshDate = today;
        saveState();
      })
      .finally(function () {
        dailyRefreshInFlight = false;
      });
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
        currency: "USD"
      }).format(value || 0);
    } catch (err) {
      return (value || 0).toFixed(2) + " USD";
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
      map[group] = (map[group] || 0) + marketValue(asset);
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
    if (els.currencyLabel) {
      els.currencyLabel.textContent = "USD";
    }
    // Keep stored preference locked to USD (F10); do not FX-convert asset values.
    state.currency = "USD";
    if (els.dailyRefreshEnabled) {
      els.dailyRefreshEnabled.checked = !!state.dailyRefreshEnabled;
    }
    ensureFreshOrderResults();
    if (selectedPortfolioId && findPortfolio(selectedPortfolioId)) {
      renderDetail();
    } else {
      selectedPortfolioId = null;
      historyAssetId = null;
      if (els.historyDialog && els.historyDialog.open) els.historyDialog.close();
      if (els.orderDialog && els.orderDialog.open) els.orderDialog.close();
      renderOverview();
    }
    updateStorageBanners();
  }

  function updateStorageBanners() {
    if (els.recoveryBanner) {
      if (storageRecovery) {
        els.recoveryBanner.hidden = false;
        if (els.recoveryMessage) {
          els.recoveryMessage.textContent =
            storageRecovery.reason ||
            "Stored portfolio data could not be loaded.";
        }
        if (els.recoveryRestore) {
          var hasLastGood = false;
          try {
            hasLastGood = !!localStorage.getItem(LAST_GOOD_KEY);
          } catch (err) {
            hasLastGood = false;
          }
          els.recoveryRestore.disabled = !hasLastGood;
          els.recoveryRestore.title = hasLastGood
            ? ""
            : "No last-good snapshot is available in this browser.";
        }
      } else {
        els.recoveryBanner.hidden = true;
      }
    }

    if (els.tabBanner) {
      els.tabBanner.hidden = !tabConflict;
    }

    if (els.loadBanner) {
      if (
        loadWarnings &&
        loadWarnings.droppedOrders &&
        loadWarnings.droppedOrders.length
      ) {
        els.loadBanner.hidden = false;
        if (els.loadMessage) {
          var count = loadWarnings.droppedOrders.length;
          var sample = loadWarnings.droppedOrders
            .slice(0, 3)
            .map(function (drop) {
              return (
                (drop.assetName || "asset") +
                " (" +
                (drop.reason || "invalid order") +
                ")"
              );
            })
            .join("; ");
          els.loadMessage.textContent =
            count +
            " order" +
            (count === 1 ? " was" : "s were") +
            " dropped while loading saved data: " +
            sample +
            (count > 3 ? "…" : "") +
            ".";
        }
      } else {
        els.loadBanner.hidden = true;
      }
    }
  }

  function downloadTextFile(filename, text, mimeType) {
    var blob = new Blob([text], { type: mimeType || "application/json" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function exportCorruptRaw() {
    if (!storageRecovery || !storageRecovery.raw) {
      alert("No corrupt raw data is available to export.");
      return;
    }
    var stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      "portfolios-corrupt-" + stamp + ".json",
      storageRecovery.raw,
      "application/json"
    );
  }

  function restoreLastGood() {
    var raw = null;
    try {
      raw = localStorage.getItem(LAST_GOOD_KEY);
    } catch (err) {
      raw = null;
    }
    if (!raw) {
      alert("No last-good snapshot is available to restore.");
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr) {
      alert("The last-good snapshot is not valid JSON.");
      return;
    }
    var migrated = migrateState(parsed);
    if (!migrated.ok || !isValidState(migrated.data)) {
      alert(
        (migrated && migrated.error) ||
          "The last-good snapshot failed validation and cannot be restored."
      );
      return;
    }
    state = normalizeState(migrated.data);
    storageRecovery = null;
    loadWarnings = null;
    selectedPortfolioId = null;
    editingAssetId = null;
    historyAssetId = null;
    orderAssetId = null;
    editingOrderId = null;
    inlineEdit = null;
    tabConflict = false;
    try {
      localStorage.removeItem(CORRUPT_KEY);
    } catch (clearErr) {
      // ignore
    }
    if (!saveState()) {
      alert(
        "Restored last-good into memory, but could not write it to this browser. Export a backup now."
      );
    }
    render();
    updateHealthWatch();
    updateDailyRefreshWatch();
    if (hasUnvalidatedTickers()) checkBackend();
    maybeRunDailyRefresh();
  }

  function dismissCorruptToEmpty() {
    storageRecovery = null;
    loadWarnings = null;
    selectedPortfolioId = null;
    editingAssetId = null;
    historyAssetId = null;
    orderAssetId = null;
    editingOrderId = null;
    inlineEdit = null;
    state = defaultState();
    try {
      localStorage.removeItem(CORRUPT_KEY);
    } catch (clearCorrupt) {
      // ignore
    }
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (clearPrimary) {
      // ignore
    }
    // Intentionally leave last-good so the user can still restore later via a future recovery path.
    render();
  }

  function dismissLoadWarnings() {
    loadWarnings = null;
    updateStorageBanners();
  }

  function keepEditingAfterTabConflict() {
    tabConflict = false;
    updateStorageBanners();
  }

  function renderOverview() {
    els.overview.hidden = false;
    els.detail.hidden = true;
    els.grandTotal.textContent = money(grandTotal());
    renderPnlSummary();
    renderScopeIndicators();

    if (!state.portfolios.length) {
      els.overviewAllocations.hidden = true;
      els.portfolioGrid.innerHTML = "";
      els.overviewEmpty.hidden = false;
      if (els.overviewIndicators) {
        els.overviewIndicators.hidden = true;
        els.overviewIndicators.innerHTML = "";
      }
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
    renderScopeIndicators();
    renderAllocations(els.detailAllocations, portfolio.assets);

    els.assetsEmpty.hidden = portfolio.assets.length > 0;
    els.assetTableBody.innerHTML = portfolio.assets
      .map(function (asset) {
        var isEditing =
          inlineEdit &&
          inlineEdit.portfolioId === portfolio.id &&
          inlineEdit.assetId === asset.id;
        var livePriced = isLivePriced(asset);
        var closedHolding = isClosedHolding(asset);
        var valueCell;
        if (closedHolding) {
          valueCell =
            '<span class="value-static" title="Closed holding — remaining quantity is 0">' +
            money(marketValue(asset)) +
            "</span>";
        } else if (livePriced) {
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
            money(marketValue(asset)) +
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
          (Array.isArray(asset.orders) &&
          asset.orders.length &&
          !(Number(asset.quantity) > 0)
            ? '<div class="closed-holding">Closed · quantity 0</div>'
            : "") +
          formatAssetRowIndicators(asset) +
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
          (quoteAgeLabel(asset.lastQuote)
            ? '<div class="quote-asof">' +
              escapeHtml(quoteAgeLabel(asset.lastQuote)) +
              "</div>"
            : "") +
          (asset.lastQuote && asset.lastQuote.error
            ? '<div class="quote-error">' +
              escapeHtml(formatApiError(asset.lastQuote.error)) +
              "</div>"
            : "") +
          "</td>" +
          '<td class="num">' +
          valueCell +
          "</td>" +
          '<td class="num">' +
          formatPnl(asset) +
          "</td>" +
          '<td class="num" data-cost-weight="' +
          escapeHtml(asset.id) +
          '">' +
          formatAssetCostWeight(asset) +
          "</td>" +
          '<td class="num">' +
          percent(marketValue(asset), total) +
          "</td>" +
          '<td class="actions-col">' +
          '<button type="button" class="btn btn-link" data-history-asset="' +
          escapeHtml(asset.id) +
          '">History</button>' +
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

    renderPortfolioHistory(portfolio);
    if (historyAssetId) renderAssetHistory();
  }

  function renderPortfolioHistory(portfolio) {
    if (!els.portfolioHistoryBody) return;
    var rows = portfolioOrderRows(portfolio);
    els.portfolioHistoryEmpty.hidden = rows.length > 0;
    els.portfolioHistoryBody.innerHTML = rows
      .map(function (row) {
        return (
          "<tr>" +
          renderOrderCells(row.order, true, row.asset.name) +
          '<td class="actions-col">' +
          orderRowActions(row.asset.id, row.order.id) +
          "</td></tr>"
        );
      })
      .join("");
  }

  function renderAssetHistory() {
    if (!els.historyDialog) return;
    var portfolio = findPortfolio(selectedPortfolioId);
    var asset = findAssetInPortfolio(portfolio, historyAssetId);
    if (!asset) {
      historyAssetId = null;
      if (els.historyDialog.open) els.historyDialog.close();
      return;
    }
    var remaining = Number(asset.quantity) || 0;
    els.historyDialogTitle.textContent = "History · " + asset.name;
    if (!hasAssetOrders(asset)) {
      els.historyDialogMeta.textContent = "No orders yet · remaining quantity 0";
    } else {
      els.historyDialogMeta.textContent =
        "Remaining quantity " +
        formatQuantity(remaining) +
        (remaining > 0 ? "" : " · closed holding, history kept");
    }
    fillAssetIndicatorGrid(els.historyIndicators, asset);
    var orders = displayOrders(asset.orders);
    els.assetHistoryEmpty.hidden = orders.length > 0;
    els.assetHistoryBody.innerHTML = orders
      .map(function (order) {
        return (
          "<tr>" +
          renderOrderCells(order, false) +
          '<td class="actions-col">' +
          orderRowActions(asset.id, order.id) +
          "</td></tr>"
        );
      })
      .join("");
  }

  function openAssetHistory(assetId) {
    var portfolio = findPortfolio(selectedPortfolioId);
    var asset = findAssetInPortfolio(portfolio, assetId);
    if (!asset) return;
    historyAssetId = asset.id;
    renderAssetHistory();
    if (!els.historyDialog.open) els.historyDialog.showModal();
  }

  function closeAssetHistory() {
    historyAssetId = null;
    if (els.historyDialog.open) els.historyDialog.close();
  }

  function openOrderDialog(assetId, orderId) {
    var portfolio = findPortfolio(selectedPortfolioId);
    var asset = findAssetInPortfolio(portfolio, assetId);
    if (!asset) return;
    if (!Array.isArray(asset.orders)) asset.orders = [];
    var order = orderId
      ? asset.orders.find(function (item) {
          return item.id === orderId;
        })
      : null;
    orderAssetId = asset.id;
    editingOrderId = order ? order.id : null;
    fillAccountSuggestions();
    els.orderDialogTitle.textContent = order ? "Edit order" : "Add order";
    els.orderDialogAsset.textContent = asset.name;
    els.orderSide.value = order ? order.side : "buy";
    els.orderQuantity.value = order ? order.quantity : "";
    els.orderPrice.value = order ? order.price : "";
    els.orderDate.value = order ? order.date : localDateString();
    els.orderFees.value = order ? order.fees || 0 : 0;
    els.orderAccount.value = order
      ? order.account || ""
      : asset.platform || "";
    els.orderNotes.value = order ? order.notes || "" : "";
    els.orderDialog.showModal();
    els.orderQuantity.focus();
  }

  function readOrderForm(asset) {
    var side = els.orderSide.value === "sell" ? "sell" : els.orderSide.value === "buy" ? "buy" : "";
    var quantity = Number(els.orderQuantity.value);
    var price = Number(els.orderPrice.value);
    var fees =
      els.orderFees.value === "" || els.orderFees.value == null
        ? 0
        : Number(els.orderFees.value);
    var date = els.orderDate.value;
    var account = els.orderAccount.value.trim() || (asset && asset.platform) || "";
    var notes = els.orderNotes.value.trim();
    if (!side) {
      alert("Choose Buy or Sell.");
      return null;
    }
    if (!isFinite(quantity) || quantity <= 0) {
      alert("Quantity must be greater than 0.");
      els.orderQuantity.focus();
      return null;
    }
    if (!isFinite(price) || price < 0) {
      alert("Price must be 0 or greater.");
      els.orderPrice.focus();
      return null;
    }
    if (!isFinite(fees) || fees < 0) {
      alert("Fees must be 0 or greater.");
      els.orderFees.focus();
      return null;
    }
    if (!isOrderDate(date)) {
      alert("Enter a valid date.");
      els.orderDate.focus();
      return null;
    }
    return {
      side: side,
      quantity: quantity,
      price: price,
      date: date,
      fees: fees,
      account: account,
      notes: notes
    };
  }

  function saveOrder(event) {
    event.preventDefault();
    var portfolio = findPortfolio(selectedPortfolioId);
    var asset = findAssetInPortfolio(portfolio, orderAssetId);
    if (!asset) return;
    var payload = readOrderForm(asset);
    if (!payload) return;
    if (!Array.isArray(asset.orders)) asset.orders = [];
    var nextOrders;
    if (editingOrderId) {
      var found = false;
      nextOrders = asset.orders.map(function (order) {
        if (order.id !== editingOrderId) return order;
        found = true;
        return {
          id: order.id,
          side: payload.side,
          quantity: payload.quantity,
          price: payload.price,
          date: payload.date,
          fees: payload.fees,
          account: payload.account,
          notes: payload.notes,
          createdAt: order.createdAt
        };
      });
      if (!found) return;
    } else {
      nextOrders = asset.orders.concat([
        {
          id: uid(),
          side: payload.side,
          quantity: payload.quantity,
          price: payload.price,
          date: payload.date,
          fees: payload.fees,
          account: payload.account,
          notes: payload.notes,
          createdAt: Date.now()
        }
      ]);
    }
    if (!commitAssetOrders(asset, nextOrders)) return;
    editingOrderId = null;
    orderAssetId = null;
    els.orderDialog.close();
    render();
  }

  function deleteOrder(assetId, orderId) {
    var portfolio = findPortfolio(selectedPortfolioId);
    var asset = findAssetInPortfolio(portfolio, assetId);
    if (!asset || !Array.isArray(asset.orders)) return;
    var order = asset.orders.find(function (item) {
      return item.id === orderId;
    });
    if (!order) return;
    var sideLabel = order.side === "sell" ? "sell" : "buy";
    if (
      !confirm(
        "Delete this " +
          sideLabel +
          " of " +
          formatQuantity(order.quantity) +
          " on " +
          order.date +
          "?"
      )
    ) {
      return;
    }
    var nextOrders = asset.orders.filter(function (item) {
      return item.id !== orderId;
    });
    if (!commitAssetOrders(asset, nextOrders)) return;
    render();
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
    if (asset && isClosedHolding(asset)) {
      els.assetValue.value = 0;
    }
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
        existing.tickerUnvalidated = tickerUnvalidated;
        if (!Array.isArray(existing.orders)) existing.orders = [];
        if (tickerChanged) existing.lastQuote = null;
        syncDerivedAssetValue(existing);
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
        quantity: 0,
        orders: [],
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
    if (!asset || isLivePriced(asset) || isClosedHolding(asset)) {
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
    var stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      "portfolios-" + stamp + ".json",
      JSON.stringify(state, null, 2),
      "application/json"
    );
  }

  /** Why normalizeOrder would drop this row — used by import preview. */
  function orderDropReason(order) {
    if (!order || typeof order !== "object") return "not an object";
    if (order.side !== "buy" && order.side !== "sell") return "invalid side";
    var quantity = Number(order.quantity);
    if (!isFinite(quantity) || quantity <= 0) return "invalid quantity";
    var price = Number(order.price);
    if (!isFinite(price) || price < 0) return "invalid price";
    if (!isOrderDate(order.date)) return "invalid date";
    return "invalid order";
  }

  function indexById(items) {
    var map = {};
    (items || []).forEach(function (item) {
      if (item && typeof item.id === "string") map[item.id] = item;
    });
    return map;
  }

  function countOrders(portfolios) {
    var total = 0;
    (portfolios || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        if (Array.isArray(asset.orders)) total += asset.orders.length;
      });
    });
    return total;
  }

  /** Collect silent drops / validation issues from the raw backup before replace. */
  function collectImportIssues(raw) {
    var droppedOrders = [];
    var badQuotes = [];
    var duplicatePortfolioIds = [];
    var duplicateAssetIds = [];
    var seenPortfolios = {};
    var seenAssets = {};

    (raw.portfolios || []).forEach(function (portfolio) {
      if (!portfolio || typeof portfolio !== "object") return;
      var portfolioId = typeof portfolio.id === "string" ? portfolio.id : "";
      var portfolioName = typeof portfolio.name === "string" ? portfolio.name : portfolioId || "portfolio";
      if (portfolioId) {
        if (seenPortfolios[portfolioId]) duplicatePortfolioIds.push(portfolioId);
        else seenPortfolios[portfolioId] = true;
      }

      (portfolio.assets || []).forEach(function (asset) {
        if (!asset || typeof asset !== "object") return;
        var assetId = typeof asset.id === "string" ? asset.id : "";
        var assetName = typeof asset.name === "string" ? asset.name : assetId || "asset";
        if (assetId) {
          if (seenAssets[assetId]) duplicateAssetIds.push(assetId);
          else seenAssets[assetId] = true;
        }

        if (asset.lastQuote && typeof asset.lastQuote === "object") {
          var quotePrice = Number(asset.lastQuote.price);
          if (!isFinite(quotePrice)) {
            badQuotes.push({
              portfolioId: portfolioId,
              portfolioName: portfolioName,
              assetId: assetId,
              assetName: assetName,
              detail: "lastQuote.price is not a finite number"
            });
          }
        }

        if (!Array.isArray(asset.orders)) return;
        asset.orders.forEach(function (order, index) {
          if (normalizeOrder(order, asset)) return;
          droppedOrders.push({
            portfolioId: portfolioId,
            portfolioName: portfolioName,
            assetId: assetId,
            assetName: assetName,
            index: index,
            orderId: order && typeof order.id === "string" ? order.id : "",
            side: order && typeof order.side === "string" ? order.side : "",
            date: order && typeof order.date === "string" ? order.date : "",
            reason: orderDropReason(order)
          });
        });
      });
    });

    return {
      droppedOrders: droppedOrders,
      badQuotes: badQuotes,
      duplicatePortfolioIds: uniqueStrings(duplicatePortfolioIds),
      duplicateAssetIds: uniqueStrings(duplicateAssetIds)
    };
  }

  function uniqueStrings(values) {
    var seen = {};
    var out = [];
    (values || []).forEach(function (value) {
      if (!value || seen[value]) return;
      seen[value] = true;
      out.push(value);
    });
    return out;
  }

  /** Human-readable portfolio/asset/order deltas between current state and normalized import. */
  function diffStates(current, next) {
    var currentPortfolios = indexById(current.portfolios);
    var nextPortfolios = indexById(next.portfolios);
    var portfoliosAdded = [];
    var portfoliosRemoved = [];
    var portfoliosRenamed = [];
    var assetsAdded = [];
    var assetsRemoved = [];
    var assetsRenamed = [];

    Object.keys(nextPortfolios).forEach(function (id) {
      var incoming = nextPortfolios[id];
      var existing = currentPortfolios[id];
      if (!existing) {
        portfoliosAdded.push({ id: id, name: incoming.name });
        return;
      }
      if (existing.name !== incoming.name) {
        portfoliosRenamed.push({ id: id, from: existing.name, to: incoming.name });
      }
    });
    Object.keys(currentPortfolios).forEach(function (id) {
      if (!nextPortfolios[id]) {
        portfoliosRemoved.push({ id: id, name: currentPortfolios[id].name });
      }
    });

    var currentAssets = {};
    var nextAssets = {};
    (current.portfolios || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        currentAssets[asset.id] = { asset: asset, portfolioName: portfolio.name };
      });
    });
    (next.portfolios || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        nextAssets[asset.id] = { asset: asset, portfolioName: portfolio.name };
      });
    });

    Object.keys(nextAssets).forEach(function (id) {
      var incoming = nextAssets[id];
      var existing = currentAssets[id];
      if (!existing) {
        assetsAdded.push({
          id: id,
          name: incoming.asset.name,
          portfolioName: incoming.portfolioName
        });
        return;
      }
      if (existing.asset.name !== incoming.asset.name) {
        assetsRenamed.push({
          id: id,
          from: existing.asset.name,
          to: incoming.asset.name,
          portfolioName: incoming.portfolioName
        });
      }
    });
    Object.keys(currentAssets).forEach(function (id) {
      if (!nextAssets[id]) {
        assetsRemoved.push({
          id: id,
          name: currentAssets[id].asset.name,
          portfolioName: currentAssets[id].portfolioName
        });
      }
    });

    var ordersBefore = countOrders(current.portfolios);
    var ordersAfter = countOrders(next.portfolios);

    return {
      portfoliosAdded: portfoliosAdded,
      portfoliosRemoved: portfoliosRemoved,
      portfoliosRenamed: portfoliosRenamed,
      assetsAdded: assetsAdded,
      assetsRemoved: assetsRemoved,
      assetsRenamed: assetsRenamed,
      ordersBefore: ordersBefore,
      ordersAfter: ordersAfter,
      orderDelta: ordersAfter - ordersBefore,
      portfolioCountBefore: (current.portfolios || []).length,
      portfolioCountAfter: (next.portfolios || []).length,
      assetCountBefore: Object.keys(currentAssets).length,
      assetCountAfter: Object.keys(nextAssets).length
    };
  }

  function previewImport(parsed, currentState) {
    var issues = collectImportIssues(parsed);
    var next = normalizeState(parsed);
    var oversell = findOversell(next);
    var diff = diffStates(currentState, next);
    var rawCurrency = typeof parsed.currency === "string" ? parsed.currency : "";
    var currencyCoerced = !!rawCurrency && rawCurrency !== "USD";
    var warningCount =
      issues.droppedOrders.length +
      issues.badQuotes.length +
      issues.duplicatePortfolioIds.length +
      issues.duplicateAssetIds.length +
      (currencyCoerced ? 1 : 0);

    return {
      next: next,
      diff: diff,
      issues: issues,
      oversell: oversell || null,
      currencyCoerced: currencyCoerced,
      rawCurrency: rawCurrency || "USD",
      blocked: !!oversell,
      hasWarnings: warningCount > 0
    };
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatCountLine(label, before, after) {
    var delta = after - before;
    var deltaText = delta === 0 ? "unchanged" : (delta > 0 ? "+" : "") + delta;
    return (
      "<li>" +
      escapeHtml(label) +
      ": " +
      before +
      " → " +
      after +
      " (" +
      deltaText +
      ")</li>"
    );
  }

  function renderNamedDeltaList(items, formatter) {
    if (!items || !items.length) return "";
    return (
      "<ul class=\"import-diff-list\">" +
      items
        .map(function (item) {
          return "<li>" + formatter(item) + "</li>";
        })
        .join("") +
      "</ul>"
    );
  }

  function fillImportPreviewDialog(preview) {
    var diff = preview.diff;
    var issues = preview.issues;
    var summaryParts = [];
    summaryParts.push("<h3>Changes</h3>");
    summaryParts.push("<ul class=\"import-diff-list\">");
    summaryParts.push(
      formatCountLine("Portfolios", diff.portfolioCountBefore, diff.portfolioCountAfter)
    );
    summaryParts.push(formatCountLine("Assets", diff.assetCountBefore, diff.assetCountAfter));
    summaryParts.push(formatCountLine("Orders", diff.ordersBefore, diff.ordersAfter));
    if (preview.currencyCoerced) {
      summaryParts.push(
        "<li>Currency: " +
          escapeHtml(preview.rawCurrency) +
          " → USD (no FX conversion)</li>"
      );
    } else {
      summaryParts.push("<li>Currency: USD</li>");
    }
    summaryParts.push("</ul>");

    var named = "";
    named += renderNamedDeltaList(diff.portfoliosAdded, function (item) {
      return "Add portfolio “" + escapeHtml(item.name) + "”";
    });
    named += renderNamedDeltaList(diff.portfoliosRemoved, function (item) {
      return "Remove portfolio “" + escapeHtml(item.name) + "”";
    });
    named += renderNamedDeltaList(diff.portfoliosRenamed, function (item) {
      return (
        "Rename portfolio “" +
        escapeHtml(item.from) +
        "” → “" +
        escapeHtml(item.to) +
        "”"
      );
    });
    named += renderNamedDeltaList(diff.assetsAdded, function (item) {
      return (
        "Add asset “" +
        escapeHtml(item.name) +
        "” in “" +
        escapeHtml(item.portfolioName) +
        "”"
      );
    });
    named += renderNamedDeltaList(diff.assetsRemoved, function (item) {
      return (
        "Remove asset “" +
        escapeHtml(item.name) +
        "” from “" +
        escapeHtml(item.portfolioName) +
        "”"
      );
    });
    named += renderNamedDeltaList(diff.assetsRenamed, function (item) {
      return (
        "Rename asset “" +
        escapeHtml(item.from) +
        "” → “" +
        escapeHtml(item.to) +
        "”"
      );
    });
    if (named) summaryParts.push(named);
    els.importDiffSummary.innerHTML = summaryParts.join("");

    var warningParts = [];
    if (issues.droppedOrders.length) {
      warningParts.push(
        "<h3>Orders that would be dropped (" + issues.droppedOrders.length + ")</h3>"
      );
      warningParts.push("<ul class=\"import-diff-list\" data-import-dropped-orders>");
      issues.droppedOrders.forEach(function (drop) {
        var label =
          "“" +
          escapeHtml(drop.assetName) +
          "” in “" +
          escapeHtml(drop.portfolioName) +
          "”";
        var detail = drop.side ? escapeHtml(drop.side) : "order";
        if (drop.date) detail += " " + escapeHtml(drop.date);
        if (drop.orderId) detail += " (" + escapeHtml(drop.orderId) + ")";
        warningParts.push(
          "<li>" +
            label +
            ": " +
            detail +
            " — " +
            escapeHtml(drop.reason) +
            "</li>"
        );
      });
      warningParts.push("</ul>");
    }
    if (issues.badQuotes.length) {
      warningParts.push("<h3>Invalid lastQuote</h3>");
      warningParts.push("<ul class=\"import-diff-list\">");
      issues.badQuotes.forEach(function (row) {
        warningParts.push(
          "<li>“" +
            escapeHtml(row.assetName) +
            "” — " +
            escapeHtml(row.detail) +
            "</li>"
        );
      });
      warningParts.push("</ul>");
    }
    if (issues.duplicatePortfolioIds.length) {
      warningParts.push(
        "<h3>Duplicate portfolio ids</h3><ul class=\"import-diff-list\"><li>" +
          issues.duplicatePortfolioIds.map(escapeHtml).join(", ") +
          "</li></ul>"
      );
    }
    if (issues.duplicateAssetIds.length) {
      warningParts.push(
        "<h3>Duplicate asset ids</h3><ul class=\"import-diff-list\"><li>" +
          issues.duplicateAssetIds.map(escapeHtml).join(", ") +
          "</li></ul>"
      );
    }
    if (preview.currencyCoerced) {
      warningParts.push(
        "<p>Backup currency “" +
          escapeHtml(preview.rawCurrency) +
          "” will be stored as USD with no FX conversion.</p>"
      );
    }

    if (warningParts.length) {
      els.importDiffWarnings.hidden = false;
      els.importDiffWarnings.innerHTML = warningParts.join("");
    } else {
      els.importDiffWarnings.hidden = true;
      els.importDiffWarnings.innerHTML = "";
    }

    if (preview.blocked) {
      els.importDiffBlock.hidden = false;
      els.importDiffBlock.innerHTML =
        "<h3>Cannot replace</h3><p>A sell on “" +
        escapeHtml(preview.oversell) +
        "” is larger than the shares bought before that date.</p>";
      els.importConfirm.disabled = true;
      els.importConfirm.title = "Fix the oversell in the backup before importing.";
    } else {
      els.importDiffBlock.hidden = true;
      els.importDiffBlock.innerHTML = "";
      els.importConfirm.disabled = false;
      els.importConfirm.removeAttribute("title");
    }
  }

  function closeImportPreview() {
    pendingImport = null;
    if (els.importDialog.open) els.importDialog.close();
  }

  function applyPendingImport() {
    if (!pendingImport || pendingImport.blocked) return;
    var next = pendingImport.next;
    pendingImport = null;
    if (els.importDialog.open) els.importDialog.close();
    state = next;
    selectedPortfolioId = null;
    editingAssetId = null;
    historyAssetId = null;
    orderAssetId = null;
    editingOrderId = null;
    inlineEdit = null;
    saveState();
    render();
    updateHealthWatch();
    updateDailyRefreshWatch();
    if (hasUnvalidatedTickers()) checkBackend();
    maybeRunDailyRefresh();
  }

  function importJson(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        var migrated = migrateState(parsed);
        if (!migrated.ok) {
          alert(
            migrated.error ||
              "That file is not a valid portfolio backup."
          );
          return;
        }
        if (!isValidState(migrated.data)) {
          alert("That file is not a valid portfolio backup.");
          return;
        }
        var preview = previewImport(migrated.data, state);
        pendingImport = preview;
        fillImportPreviewDialog(preview);
        if (!els.importDialog.open) els.importDialog.showModal();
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
  document.getElementById("btn-history-add-order").addEventListener("click", function () {
    if (historyAssetId) openOrderDialog(historyAssetId, null);
  });
  document.getElementById("btn-history-close").addEventListener("click", closeAssetHistory);
  document.getElementById("btn-order-cancel").addEventListener("click", function () {
    editingOrderId = null;
    orderAssetId = null;
    els.orderDialog.close();
  });
  els.historyDialog.addEventListener("close", function () {
    historyAssetId = null;
  });
  els.orderForm.addEventListener("submit", saveOrder);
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
  if (els.importCancel) {
    els.importCancel.addEventListener("click", closeImportPreview);
  }
  if (els.importConfirm) {
    els.importConfirm.addEventListener("click", applyPendingImport);
  }
  if (els.importDialog) {
    els.importDialog.addEventListener("cancel", function () {
      pendingImport = null;
    });
    els.importDialog.addEventListener("close", function () {
      // Escape / backdrop dismiss: drop pending without applying.
      // Confirm path clears pendingImport before close.
      if (pendingImport) pendingImport = null;
    });
  }
  if (els.recoveryExportRaw) {
    els.recoveryExportRaw.addEventListener("click", exportCorruptRaw);
  }
  if (els.recoveryRestore) {
    els.recoveryRestore.addEventListener("click", restoreLastGood);
  }
  if (els.recoveryDismiss) {
    els.recoveryDismiss.addEventListener("click", dismissCorruptToEmpty);
  }
  if (els.tabReload) {
    els.tabReload.addEventListener("click", function () {
      window.location.reload();
    });
  }
  if (els.tabKeep) {
    els.tabKeep.addEventListener("click", keepEditingAfterTabConflict);
  }
  if (els.loadDismiss) {
    els.loadDismiss.addEventListener("click", dismissLoadWarnings);
  }
  window.addEventListener("storage", function (event) {
    if (event.key !== STORAGE_KEY) return;
    // Another tab wrote (or cleared) the primary document.
    tabConflict = true;
    updateStorageBanners();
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

  function handleOrderActionClick(event) {
    var editOrder = event.target.closest("[data-edit-order]");
    var deleteOrderBtn = event.target.closest("[data-delete-order]");
    if (editOrder) {
      openOrderDialog(
        editOrder.getAttribute("data-order-asset"),
        editOrder.getAttribute("data-edit-order")
      );
      return true;
    }
    if (deleteOrderBtn) {
      deleteOrder(
        deleteOrderBtn.getAttribute("data-order-asset"),
        deleteOrderBtn.getAttribute("data-delete-order")
      );
      return true;
    }
    return false;
  }

  els.assetTableBody.addEventListener("click", function (event) {
    var editValue = event.target.closest("[data-edit-value]");
    var historyBtn = event.target.closest("[data-history-asset]");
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
      if (!assetForEdit || isLivePriced(assetForEdit) || isClosedHolding(assetForEdit)) return;
      inlineEdit = {
        portfolioId: selectedPortfolioId,
        assetId: editAssetId
      };
      render();
      return;
    }
    if (historyBtn) {
      openAssetHistory(historyBtn.getAttribute("data-history-asset"));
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

  els.portfolioHistoryBody.addEventListener("click", handleOrderActionClick);
  els.assetHistoryBody.addEventListener("click", handleOrderActionClick);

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
