/**
 * Portfolio document storage. Same validate / migrate / normalize / import-diff
 * helpers as the previous private functions in app.js. Browser loads this after
 * orders.js and before app.js; Node tests require it.
 */
(function (root) {
  "use strict";

  var Orders = root.PortfolioOrders;
  if (!Orders && typeof require === "function") {
    try {
      Orders = require("./orders.js");
    } catch (err) {
      Orders = null;
    }
  }
  if (!Orders) {
    throw new Error("orders.js must load before storage.js");
  }

  var STORAGE_KEY = "finance-portfolios-v1";
  /** Previous successful primary document — used when primary fails to load (Phase 3). */
  var LAST_GOOD_KEY = "finance-portfolios-v1-last-good";
  /** Raw bytes preserved when primary JSON/schema load fails (Phase 3). */
  var CORRUPT_KEY = "finance-portfolios-v1-corrupt";
  var DEFAULT_TYPES = ["Cash", "Stocks", "Bonds", "Crypto", "Real Estate", "Other"];
  var DEFAULT_PLATFORMS = ["Binance", "Nexo", "Interactive Brokers"];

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
      orderResults: Orders.emptyOrderResults()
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

  function addUniqueLabel(list, seen, name) {
    name = (name || "").trim();
    var key = name.toLowerCase();
    if (!name || seen[key]) return;
    seen[key] = true;
    list.push(name);
  }

  function mergePlatforms(saved, portfolios) {
    var list = [];
    var seen = {};
    DEFAULT_PLATFORMS.forEach(function (name) {
      addUniqueLabel(list, seen, name);
    });
    (Array.isArray(saved) ? saved : []).forEach(function (name) {
      addUniqueLabel(list, seen, name);
    });
    (Array.isArray(portfolios) ? portfolios : []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        addUniqueLabel(list, seen, asset.platform);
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

  /** Keep lastQuote only when price is a finite number. Do not coerce numeric strings. */
  function normalizeLastQuote(quote) {
    if (!quote || typeof quote !== "object") return null;
    if (typeof quote.price !== "number" || !isFinite(quote.price)) return null;
    return quote;
  }

  function mintUniqueId(seen) {
    var id = Orders.uid();
    var guard = 0;
    while (!id || seen[id]) {
      id = Orders.uid();
      guard += 1;
      if (guard > 50) {
        id = "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
      }
    }
    seen[id] = true;
    return id;
  }

  /**
   * Keep the first portfolio/asset id and remint later duplicates so FIFO results
   * and History/Edit/Delete cannot last-write-wins on a collided backup.
   */
  function remintDuplicateIds(portfolios) {
    var seenPortfolios = {};
    var seenAssets = {};
    (portfolios || []).forEach(function (portfolio) {
      if (portfolio && typeof portfolio.id === "string" && portfolio.id) {
        seenPortfolios[portfolio.id] = true;
      }
      ((portfolio && portfolio.assets) || []).forEach(function (asset) {
        if (asset && typeof asset.id === "string" && asset.id) {
          seenAssets[asset.id] = true;
        }
      });
    });

    var keptPortfolios = {};
    var keptAssets = {};
    (portfolios || []).forEach(function (portfolio) {
      if (!portfolio) return;
      var portfolioId = typeof portfolio.id === "string" ? portfolio.id : "";
      if (portfolioId && !keptPortfolios[portfolioId]) {
        keptPortfolios[portfolioId] = true;
      } else {
        portfolio.id = mintUniqueId(seenPortfolios);
        keptPortfolios[portfolio.id] = true;
      }
      (portfolio.assets || []).forEach(function (asset) {
        if (!asset) return;
        var assetId = typeof asset.id === "string" ? asset.id : "";
        if (assetId && !keptAssets[assetId]) {
          keptAssets[assetId] = true;
        } else {
          asset.id = mintUniqueId(seenAssets);
          keptAssets[asset.id] = true;
        }
      });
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
            quantity: Orders.optionalNumber(asset.quantity),
            lastQuote: normalizeLastQuote(asset.lastQuote),
            // F27: saved while backend was unreachable; re-checked on recovery
            tickerUnvalidated: !asset.custom && !!asset.tickerUnvalidated,
            orders: []
          };
          // F38: skip migration when orders is already an array (including empty).
          if (Array.isArray(asset.orders)) {
            nextAsset.orders = asset.orders
              .map(function (order) {
                return Orders.normalizeOrder(order, nextAsset);
              })
              .filter(Boolean);
          } else {
            nextAsset.orders = Orders.migrateAssetOrders(asset, nextAsset);
          }
          return nextAsset;
        })
      };
    });
    remintDuplicateIds(next.portfolios);
    Orders.recomputeOrderResults(next);
    return next;
  }

  /** Why normalizeOrder would drop this row — used by import preview. */
  function orderDropReason(order) {
    if (!order || typeof order !== "object") return "not an object";
    if (order.side !== "buy" && order.side !== "sell") return "invalid side";
    var quantity = Number(order.quantity);
    if (!isFinite(quantity) || quantity <= 0) return "invalid quantity";
    var price = Number(order.price);
    if (!isFinite(price) || price < 0) return "invalid price";
    if (!Orders.isOrderDate(order.date)) return "invalid date";
    var fees = order.fees == null || order.fees === "" ? 0 : Number(order.fees);
    if (!isFinite(fees) || fees < 0) return "invalid fees";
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

  function countAssets(portfolios) {
    var total = 0;
    (portfolios || []).forEach(function (portfolio) {
      total += ((portfolio && portfolio.assets) || []).length;
    });
    return total;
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

  /** Collect silent drops / validation issues from the raw backup before replace. */
  function collectImportIssues(raw) {
    var droppedOrders = [];
    var badQuotes = [];
    var duplicatePortfolioIds = [];
    var duplicateAssetIds = [];
    var seenPortfolios = {};
    var seenAssets = {};

    ((raw && raw.portfolios) || []).forEach(function (portfolio) {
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
          var quotePrice = asset.lastQuote.price;
          if (typeof quotePrice !== "number" || !isFinite(quotePrice)) {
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
          if (Orders.normalizeOrder(order, asset)) return;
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

  /** Human-readable portfolio/asset/order deltas between current state and normalized import. */
  function diffStates(current, next) {
    var currentPortfolios = indexById(current && current.portfolios);
    var nextPortfolios = indexById(next && next.portfolios);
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

    // Walk every asset row. Indexing by id would collapse duplicate ids into one.
    var currentAssetsById = {};
    var nextAssetsById = {};
    ((current && current.portfolios) || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        if (!asset || typeof asset.id !== "string") return;
        if (!currentAssetsById[asset.id]) currentAssetsById[asset.id] = [];
        currentAssetsById[asset.id].push({ asset: asset, portfolioName: portfolio.name });
      });
    });
    ((next && next.portfolios) || []).forEach(function (portfolio) {
      (portfolio.assets || []).forEach(function (asset) {
        if (!asset || typeof asset.id !== "string") return;
        if (!nextAssetsById[asset.id]) nextAssetsById[asset.id] = [];
        nextAssetsById[asset.id].push({ asset: asset, portfolioName: portfolio.name });
      });
    });

    Object.keys(nextAssetsById).forEach(function (id) {
      var incomingRows = nextAssetsById[id];
      var existingRows = currentAssetsById[id] || [];
      incomingRows.forEach(function (incoming, index) {
        var existing = existingRows[index];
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
    });
    Object.keys(currentAssetsById).forEach(function (id) {
      var existingRows = currentAssetsById[id];
      var incomingRows = nextAssetsById[id] || [];
      existingRows.forEach(function (existing, index) {
        if (!incomingRows[index]) {
          assetsRemoved.push({
            id: id,
            name: existing.asset.name,
            portfolioName: existing.portfolioName
          });
        }
      });
    });

    var ordersBefore = countOrders(current && current.portfolios);
    var ordersAfter = countOrders(next && next.portfolios);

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
      portfolioCountBefore: ((current && current.portfolios) || []).length,
      portfolioCountAfter: ((next && next.portfolios) || []).length,
      assetCountBefore: countAssets(current && current.portfolios),
      assetCountAfter: countAssets(next && next.portfolios)
    };
  }

  function previewImport(parsed, currentState) {
    var issues = collectImportIssues(parsed);
    var next = normalizeState(parsed);
    var oversell = Orders.findOversell(next);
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

  function emptyLoadResult() {
    return {
      state: defaultState(),
      loadedValid: false,
      recovery: null,
      loadWarnings: null,
      cleaned: false
    };
  }

  function recoveryLoadResult(raw, reason) {
    return {
      state: defaultState(),
      loadedValid: false,
      recovery: {
        raw: typeof raw === "string" ? raw : "",
        reason: reason || "Stored portfolio data could not be loaded."
      },
      loadWarnings: null,
      cleaned: false
    };
  }

  function documentHasDuplicateIds(parsed) {
    var seenPortfolios = {};
    var seenAssets = {};
    var duplicate = false;
    ((parsed && parsed.portfolios) || []).forEach(function (portfolio) {
      if (!portfolio || typeof portfolio !== "object") return;
      var portfolioId = typeof portfolio.id === "string" ? portfolio.id : "";
      if (portfolioId) {
        if (seenPortfolios[portfolioId]) duplicate = true;
        else seenPortfolios[portfolioId] = true;
      }
      (portfolio.assets || []).forEach(function (asset) {
        if (!asset || typeof asset !== "object") return;
        var assetId = typeof asset.id === "string" ? asset.id : "";
        if (!assetId) return;
        if (seenAssets[assetId]) duplicate = true;
        else seenAssets[assetId] = true;
      });
    });
    return duplicate;
  }

  function lastQuoteNeedsDrop(quote) {
    return !!(
      quote &&
      typeof quote === "object" &&
      (typeof quote.price !== "number" || !isFinite(quote.price))
    );
  }

  /**
   * Dropped orders, a legacy quantity/entryPrice migrate, reminted ids, or a
   * dropped lastQuote are real content cleanup and may be written once on load.
   */
  function loadCleanedDocument(parsed, issues) {
    if (issues && issues.droppedOrders && issues.droppedOrders.length) return true;
    if (issues && issues.badQuotes && issues.badQuotes.length) return true;
    if (documentHasDuplicateIds(parsed)) return true;
    var cleaned = false;
    ((parsed && parsed.portfolios) || []).forEach(function (portfolio) {
      ((portfolio && portfolio.assets) || []).forEach(function (asset) {
        if (asset && typeof asset === "object" && !Array.isArray(asset.orders)) {
          cleaned = true;
        }
        if (asset && lastQuoteNeedsDrop(asset.lastQuote)) cleaned = true;
      });
    });
    return cleaned;
  }

  function oversellLoadReason(assetName) {
    return (
      'A sell on "' +
      (assetName || "asset") +
      '" is larger than the shares bought before that date.'
    );
  }

  /**
   * Parse + migrate + validate a stored JSON string. DOM-free: callers persist
   * recovery raw bytes and render banners.
   */
  function inspectRawDocument(raw) {
    if (!raw) return emptyLoadResult();
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr) {
      return recoveryLoadResult(raw, "Stored portfolio data is not valid JSON.");
    }
    var migrated = migrateState(parsed);
    if (!migrated.ok) {
      return recoveryLoadResult(raw, migrated.error);
    }
    if (!isValidState(migrated.data)) {
      return recoveryLoadResult(raw, "Stored portfolio data failed validation.");
    }
    var issues = collectImportIssues(migrated.data);
    var loadWarnings = issues.droppedOrders.length
      ? { droppedOrders: issues.droppedOrders.slice() }
      : null;
    var next = normalizeState(migrated.data);
    // Bug 3: refuse an oversell document on load the same way import blocks it.
    // Normalize can also produce an oversell after dropping an invalid buy.
    var oversell = Orders.findOversell(next);
    if (oversell) {
      return recoveryLoadResult(raw, oversellLoadReason(oversell));
    }
    return {
      state: next,
      loadedValid: true,
      recovery: null,
      loadWarnings: loadWarnings,
      cleaned: loadCleanedDocument(migrated.data, issues)
    };
  }

  function persistCorruptRaw(store, raw) {
    if (!store || typeof store.setItem !== "function") return;
    if (!raw) return;
    try {
      store.setItem(CORRUPT_KEY, raw);
    } catch (err) {
      // Keep in-memory raw even if storage refuses the corrupt copy.
    }
  }

  function loadFromStorage(store) {
    try {
      var raw = store && typeof store.getItem === "function" ? store.getItem(STORAGE_KEY) : null;
      if (!raw) return emptyLoadResult();
      var result = inspectRawDocument(raw);
      if (result.recovery) persistCorruptRaw(store, result.recovery.raw);
      return result;
    } catch (err) {
      return emptyLoadResult();
    }
  }

  /**
   * Write the portfolio document. Returns { ok, reason, oversell }.
   * Failed setItem leaves the previous primary key intact.
   */
  function saveToStorage(store, doc) {
    var oversell = Orders.findOversell(doc);
    if (oversell) {
      return { ok: false, reason: "oversell", oversell: oversell };
    }
    Orders.recomputeOrderResults(doc);
    var payload = JSON.stringify(doc);
    var previous = null;
    try {
      previous = store.getItem(STORAGE_KEY);
    } catch (readErr) {
      previous = null;
    }
    try {
      store.setItem(STORAGE_KEY, payload);
    } catch (writeErr) {
      return { ok: false, reason: "write", oversell: null };
    }
    // Copy the previous primary into last-good only when that previous value is a
    // valid document. A corrupt primary must not replace a restorable snapshot.
    var previousIsValid = !!(previous && inspectRawDocument(previous).loadedValid);
    if (previousIsValid && previous !== payload) {
      try {
        store.setItem(LAST_GOOD_KEY, previous);
      } catch (snapshotErr) {
        // Primary save succeeded; last-good is best-effort.
      }
    }
    // Leave the corrupt key until recovery is resolved (restore or dismiss).
    if (!previous || previousIsValid) {
      try {
        store.removeItem(CORRUPT_KEY);
      } catch (clearErr) {
        // ignore
      }
    }
    return { ok: true, reason: null, oversell: null };
  }

  function readLastGoodRaw(store) {
    try {
      return store && typeof store.getItem === "function" ? store.getItem(LAST_GOOD_KEY) : null;
    } catch (err) {
      return null;
    }
  }

  /** Validate a last-good snapshot string without writing storage. */
  function inspectLastGood(raw) {
    if (!raw) {
      return { ok: false, error: "No last-good snapshot is available to restore.", state: null };
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr) {
      return { ok: false, error: "The last-good snapshot is not valid JSON.", state: null };
    }
    var migrated = migrateState(parsed);
    if (!migrated.ok || !isValidState(migrated.data)) {
      return {
        ok: false,
        error:
          (migrated && migrated.error) ||
          "The last-good snapshot failed validation and cannot be restored.",
        state: null
      };
    }
    var next = normalizeState(migrated.data);
    var oversell = Orders.findOversell(next);
    if (oversell) {
      return {
        ok: false,
        error: "The last-good snapshot cannot be restored: " + oversellLoadReason(oversell),
        state: null
      };
    }
    return { ok: true, error: null, state: next };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    LAST_GOOD_KEY: LAST_GOOD_KEY,
    CORRUPT_KEY: CORRUPT_KEY,
    DEFAULT_TYPES: DEFAULT_TYPES,
    DEFAULT_PLATFORMS: DEFAULT_PLATFORMS,
    defaultState: defaultState,
    normalizeDailyRefreshDate: normalizeDailyRefreshDate,
    isValidState: isValidState,
    migrateState: migrateState,
    addUniqueLabel: addUniqueLabel,
    mergePlatforms: mergePlatforms,
    mergeAssetTypes: mergeAssetTypes,
    normalizeState: normalizeState,
    orderDropReason: orderDropReason,
    indexById: indexById,
    countOrders: countOrders,
    countAssets: countAssets,
    uniqueStrings: uniqueStrings,
    collectImportIssues: collectImportIssues,
    diffStates: diffStates,
    previewImport: previewImport,
    inspectRawDocument: inspectRawDocument,
    persistCorruptRaw: persistCorruptRaw,
    loadFromStorage: loadFromStorage,
    saveToStorage: saveToStorage,
    readLastGoodRaw: readLastGoodRaw,
    inspectLastGood: inspectLastGood
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.PortfolioStorage = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
