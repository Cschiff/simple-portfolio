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
    newTypeName: document.getElementById("new-type-name")
  };

  var API_BASE =
    window.location.protocol === "http:" && window.location.port === "8000"
      ? ""
      : "http://127.0.0.1:8000";

  var loadedValidStorage = false;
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
      portfolios: [],
      orderResults: emptyOrderResults()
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

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      if (!isValidState(parsed)) return defaultState();
      loadedValidStorage = true;
      return normalizeState(parsed);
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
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

  function optionalNumber(value) {
    if (value === "" || value == null) return null;
    var number = Number(value);
    return isFinite(number) ? number : null;
  }

  function emptyRollup() {
    return {
      remainingCostBasis: 0,
      realizedPnl: 0,
      unrealizedPnl: 0,
      netInvestment: 0,
      winRate: null,
      closedSellCount: 0,
      winningClosedSellCount: 0,
      ahpClosedDays: null,
      ahpOpenDays: null
    };
  }

  function emptyOrderResults() {
    return {
      computedAt: new Date().toISOString(),
      asOfDate: localDateString(),
      byAssetId: {},
      byPortfolioId: {},
      overview: emptyRollup()
    };
  }

  function isOrderDate(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  }

  function utcMsFromDateString(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
    if (!match) return NaN;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  /** Local calendar day difference; same-day holds floor at 1 (F38). */
  function holdingPeriodDays(startDate, endDate) {
    var start = utcMsFromDateString(startDate);
    var end = utcMsFromDateString(endDate);
    if (!isFinite(start) || !isFinite(end)) return 1;
    var days = Math.round((end - start) / 86400000);
    return days < 1 ? 1 : days;
  }

  function compareOrders(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    var sideA = a.side === "sell" ? 1 : 0;
    var sideB = b.side === "sell" ? 1 : 0;
    if (sideA !== sideB) return sideA - sideB;
    var createdA = typeof a.createdAt === "number" ? a.createdAt : 0;
    var createdB = typeof b.createdAt === "number" ? b.createdAt : 0;
    if (createdA !== createdB) return createdA - createdB;
    var idA = String(a.id || "");
    var idB = String(b.id || "");
    if (idA < idB) return -1;
    if (idA > idB) return 1;
    return 0;
  }

  function normalizeOrder(order, asset) {
    if (!order || typeof order !== "object") return null;
    var side = order.side === "buy" || order.side === "sell" ? order.side : null;
    if (!side) return null;
    var quantity = Number(order.quantity);
    var price = Number(order.price);
    var fees = order.fees == null || order.fees === "" ? 0 : Number(order.fees);
    if (!isFinite(quantity) || quantity <= 0) return null;
    if (!isFinite(price) || price < 0) return null;
    if (!isFinite(fees) || fees < 0) fees = 0;
    if (!isOrderDate(order.date)) return null;
    return {
      id: typeof order.id === "string" && order.id ? order.id : uid(),
      side: side,
      quantity: quantity,
      price: price,
      date: order.date,
      fees: fees,
      account:
        typeof order.account === "string"
          ? order.account
          : asset && asset.platform
            ? asset.platform
            : "",
      notes: typeof order.notes === "string" ? order.notes : "",
      createdAt:
        typeof order.createdAt === "number" && isFinite(order.createdAt)
          ? order.createdAt
          : 0
    };
  }

  function makeOpeningBuy(asset, quantity, price) {
    return {
      id: uid(),
      side: "buy",
      quantity: quantity,
      price: price,
      date: localDateString(),
      fees: 0,
      account: (asset && asset.platform) || "",
      notes: "Migrated from previous holding",
      createdAt: Date.now()
    };
  }

  function isMigratableManualAsset(asset) {
    if (!asset) return false;
    if (asset.custom) return true;
    if (asset.type === "Cash") return true;
    // Rows with no price source still behave as custom in this app.
    return !asset.provider && !asset.ticker;
  }

  /** Opening buys from pre-F38 quantity / entryPrice / value-only rows. */
  function migrateAssetOrders(source, normalized) {
    var asset = normalized || source;
    var quantity = optionalNumber(source.quantity);
    var entryPrice = optionalNumber(source.entryPrice);
    var value = Number(source.value) || 0;
    var quotePrice =
      source.lastQuote && typeof source.lastQuote.price === "number"
        ? source.lastQuote.price
        : null;

    if (quantity != null && quantity > 0) {
      var price;
      if (entryPrice != null) price = entryPrice;
      else if (value > 0) price = value / quantity;
      else if (quotePrice != null) price = quotePrice;
      else price = 0;
      return [makeOpeningBuy(asset, quantity, price)];
    }

    if (value > 0 && isMigratableManualAsset(source)) {
      return [makeOpeningBuy(asset, 1, value)];
    }

    return [];
  }

  function lotUnitCost(lot) {
    if (!lot.originalQty) return 0;
    return (lot.originalQty * lot.price + lot.fee) / lot.originalQty;
  }

  function assetSpotForPnl(asset, remainingQty) {
    if (!(remainingQty > 0)) {
      return { spot: null, remainingMarket: 0 };
    }
    if (isCustomAsset(asset)) {
      var value = Number(asset.value) || 0;
      return { spot: value / remainingQty, remainingMarket: value };
    }
    if (asset.lastQuote && typeof asset.lastQuote.price === "number") {
      return {
        spot: asset.lastQuote.price,
        remainingMarket: remainingQty * asset.lastQuote.price
      };
    }
    return { spot: null, remainingMarket: null };
  }

  /**
   * FIFO walk for one asset. Oldest lots sell first.
   * Buy fees stay in the lot cost pool; sell fees come off proceeds.
   */
  function computeAssetOrders(asset, asOfDate) {
    var orders = (asset.orders || []).slice().sort(compareOrders);
    var lots = [];
    var realizedPnl = 0;
    var realizedCostSold = 0;
    var netInvestment = 0;
    var closedSellCount = 0;
    var winningClosedSellCount = 0;
    var closedWeight = 0;
    var closedWeightedDays = 0;
    var oversell = false;
    var asOf = isOrderDate(asOfDate) ? asOfDate : localDateString();

    orders.forEach(function (order) {
      if (oversell) return;
      if (order.side === "buy") {
        lots.push({
          remainingQty: order.quantity,
          originalQty: order.quantity,
          price: order.price,
          fee: order.fees || 0,
          date: order.date
        });
        netInvestment += order.quantity * order.price + (order.fees || 0);
        return;
      }

      var remainingSell = order.quantity;
      var costSold = 0;
      while (remainingSell > 0 && lots.length) {
        var lot = lots[0];
        var take = Math.min(lot.remainingQty, remainingSell);
        var unitCost = lotUnitCost(lot);
        costSold += unitCost * take;
        var weight = take * lot.price;
        closedWeight += weight;
        closedWeightedDays += weight * holdingPeriodDays(lot.date, order.date);
        lot.remainingQty -= take;
        remainingSell -= take;
        if (lot.remainingQty <= 1e-12) lots.shift();
      }
      if (remainingSell > 1e-12) {
        oversell = true;
        return;
      }
      var proceeds = order.quantity * order.price - (order.fees || 0);
      var sellRealized = proceeds - costSold;
      realizedPnl += sellRealized;
      realizedCostSold += costSold;
      netInvestment -= proceeds;
      closedSellCount += 1;
      if (sellRealized > 0) winningClosedSellCount += 1;
    });

    var remainingQty = 0;
    var remainingCostBasis = 0;
    var remainingBuyValue = 0;
    var openWeightedDays = 0;
    lots.forEach(function (lot) {
      remainingQty += lot.remainingQty;
      remainingCostBasis += lotUnitCost(lot) * lot.remainingQty;
      remainingBuyValue += lot.remainingQty * lot.price;
      openWeightedDays +=
        lot.remainingQty * lot.price * holdingPeriodDays(lot.date, asOf);
    });

    var hasOrders = orders.length > 0;
    var pnlSpot = hasOrders
      ? assetSpotForPnl(asset, remainingQty)
      : { spot: null, remainingMarket: null };
    var unrealizedPnl = null;
    if (hasOrders && remainingQty <= 0) {
      unrealizedPnl = 0;
    } else if (pnlSpot.remainingMarket != null) {
      unrealizedPnl = pnlSpot.remainingMarket - remainingCostBasis;
    }

    return {
      oversell: oversell,
      quantity: remainingQty,
      averageBuyPrice: remainingQty > 0 ? remainingCostBasis / remainingQty : null,
      remainingCostBasis: remainingCostBasis,
      remainingBuyValue: remainingBuyValue,
      realizedPnl: realizedPnl,
      realizedCostSold: realizedCostSold,
      unrealizedPnl: unrealizedPnl,
      netInvestment: netInvestment,
      winRate: closedSellCount ? winningClosedSellCount / closedSellCount : null,
      closedSellCount: closedSellCount,
      winningClosedSellCount: winningClosedSellCount,
      ahpClosedDays: closedWeight ? closedWeightedDays / closedWeight : null,
      ahpOpenDays: remainingBuyValue ? openWeightedDays / remainingBuyValue : null,
      closedBuyValue: closedWeight,
      openBuyValue: remainingBuyValue,
      closedWeightedDays: closedWeightedDays,
      openWeightedDays: openWeightedDays
    };
  }

  function findOversell(doc) {
    var found = null;
    ((doc && doc.portfolios) || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        if (found) return;
        var computed = computeAssetOrders(asset, localDateString());
        if (computed.oversell) found = asset.name || asset.id || "asset";
      });
    });
    return found;
  }

  function addRollup(target, computed) {
    target.remainingCostBasis += computed.remainingCostBasis;
    target.realizedPnl += computed.realizedPnl;
    if (computed.unrealizedPnl != null) {
      target.unrealizedPnl += computed.unrealizedPnl;
    }
    target.netInvestment += computed.netInvestment;
    target.closedSellCount += computed.closedSellCount;
    target.winningClosedSellCount += computed.winningClosedSellCount;
    target._closedBuyValue = (target._closedBuyValue || 0) + computed.closedBuyValue;
    target._closedWeightedDays =
      (target._closedWeightedDays || 0) + computed.closedWeightedDays;
    target._openBuyValue = (target._openBuyValue || 0) + computed.openBuyValue;
    target._openWeightedDays = (target._openWeightedDays || 0) + computed.openWeightedDays;
  }

  function finishRollup(target) {
    target.winRate = target.closedSellCount
      ? target.winningClosedSellCount / target.closedSellCount
      : null;
    target.ahpClosedDays = target._closedBuyValue
      ? target._closedWeightedDays / target._closedBuyValue
      : null;
    target.ahpOpenDays = target._openBuyValue
      ? target._openWeightedDays / target._openBuyValue
      : null;
    delete target._closedBuyValue;
    delete target._closedWeightedDays;
    delete target._openBuyValue;
    delete target._openWeightedDays;
    return target;
  }

  function recomputeOrderResults(doc, asOfDate) {
    var next = doc || state;
    var asOf = isOrderDate(asOfDate) ? asOfDate : localDateString();
    var results = emptyOrderResults();
    results.asOfDate = asOf;
    results.computedAt = new Date().toISOString();
    var overview = emptyRollup();

    (next.portfolios || []).forEach(function (portfolio) {
      var rollup = emptyRollup();
      var portfolioCost = 0;
      var computedById = {};
      (portfolio.assets || []).forEach(function (asset) {
        if (!Array.isArray(asset.orders)) asset.orders = [];
        var computed = computeAssetOrders(asset, asOf);
        computedById[asset.id] = computed;
        asset.quantity = computed.quantity;
        if (Object.prototype.hasOwnProperty.call(asset, "entryPrice")) {
          delete asset.entryPrice;
        }
        syncDerivedAssetValue(asset, computed);
        portfolioCost += computed.remainingCostBasis;
        addRollup(rollup, computed);
        addRollup(overview, computed);
      });
      (portfolio.assets || []).forEach(function (asset) {
        var computed = computedById[asset.id];
        results.byAssetId[asset.id] = {
          portfolioId: portfolio.id,
          quantity: computed.quantity,
          averageBuyPrice: computed.averageBuyPrice,
          remainingCostBasis: computed.remainingCostBasis,
          remainingBuyValue: computed.remainingBuyValue,
          realizedPnl: computed.realizedPnl,
          unrealizedPnl: computed.unrealizedPnl,
          netInvestment: computed.netInvestment,
          winRate: computed.winRate,
          closedSellCount: computed.closedSellCount,
          winningClosedSellCount: computed.winningClosedSellCount,
          ahpClosedDays: computed.ahpClosedDays,
          ahpOpenDays: computed.ahpOpenDays,
          costWeight:
            portfolioCost > 0 ? computed.remainingCostBasis / portfolioCost : null
        };
      });
      results.byPortfolioId[portfolio.id] = finishRollup(rollup);
    });

    results.overview = finishRollup(overview);
    next.orderResults = results;
    return results;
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

  function hasAssetOrders(asset) {
    return !!(asset && Array.isArray(asset.orders) && asset.orders.length);
  }

  function remainingQuantity(asset) {
    return Number(asset && asset.quantity) || 0;
  }

  /** Orders exist and remaining quantity is 0: keep the row, market value is 0. */
  function isClosedHolding(asset) {
    return hasAssetOrders(asset) && !(remainingQuantity(asset) > 0);
  }

  /**
   * Keep stored value aligned with derived quantity for listed rows.
   * Closed holdings store 0 so a later path cannot revive the old held value.
   * Custom open holdings keep the manual F22 value.
   */
  function syncDerivedAssetValue(asset, computed) {
    if (!asset) return;
    var qty = computed && computed.quantity != null ? computed.quantity : remainingQuantity(asset);
    if (hasAssetOrders(asset) && !(qty > 0)) {
      asset.value = 0;
      return;
    }
    if (
      !isCustomAsset(asset) &&
      qty > 0 &&
      asset.lastQuote &&
      typeof asset.lastQuote.price === "number"
    ) {
      asset.value = qty * asset.lastQuote.price;
    }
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
      syncDerivedAssetValue(asset);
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
          (asset.lastQuote && asset.lastQuote.currency) || "USD",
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
        body: JSON.stringify({ quotes: pending, currency: "USD" })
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
        var next = normalizeState(parsed);
        var oversell = findOversell(next);
        if (oversell) {
          alert(
            'Cannot import: a sell on "' +
              oversell +
              '" is larger than the shares bought before that date.'
          );
          return;
        }
        state = next;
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
