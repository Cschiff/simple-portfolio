/**
 * F38 order / indicator engine. Same formulas as the previous private
 * helpers in app.js. Browser loads this before app.js; Node tests require it.
 */
(function (root) {
  "use strict";

  function uid() {
    var cryptoObj = root.crypto;
    if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
      return cryptoObj.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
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

  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }

  function daysInMonth(year, month) {
    if (month === 2) return isLeapYear(year) ? 29 : 28;
    if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
    return 31;
  }

  /** Real calendar day in YYYY-MM-DD, including leap years. */
  function isOrderDate(value) {
    if (typeof value !== "string") return false;
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (month < 1 || month > 12) return false;
    return day >= 1 && day <= daysInMonth(year, month);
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

  function isKnownOrderSide(side) {
    return side === "buy" || side === "sell" || side === "reward";
  }

  /** Buys and rewards open lots; same-day sells come after so a credit can be sold. */
  function orderSideSortRank(side) {
    return side === "sell" ? 1 : 0;
  }

  function compareOrders(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    var sideA = orderSideSortRank(a.side);
    var sideB = orderSideSortRank(b.side);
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
    var side = isKnownOrderSide(order.side) ? order.side : null;
    if (!side) return null;
    var quantity = Number(order.quantity);
    var price = Number(order.price);
    var fees = order.fees == null || order.fees === "" ? 0 : Number(order.fees);
    if (!isFinite(quantity) || quantity <= 0) return null;
    if (!isFinite(price) || price < 0) return null;
    // Bug E: drop negative or non-finite fees instead of coercing them to 0.
    if (!isFinite(fees) || fees < 0) return null;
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

  /** Same order branch as normalizeState: keep arrays, otherwise migrate. */
  function normalizeAssetOrders(asset, source) {
    var from = source || asset;
    if (Array.isArray(from.orders)) {
      return from.orders
        .map(function (order) {
          return normalizeOrder(order, asset);
        })
        .filter(Boolean);
    }
    return migrateAssetOrders(from, asset);
  }

  function lotUnitCost(lot) {
    if (!lot.originalQty) return 0;
    return (lot.originalQty * lot.price + lot.fee) / lot.originalQty;
  }

  /**
   * AHP uses price × quantity when the lot has a positive price. Zero-cost lots
   * (rewards, or opening buys at 0) weight by quantity so they still have a
   * holding period instead of dropping out of the average.
   */
  function lotHoldingWeight(lot, qty) {
    var price = Number(lot && lot.price);
    if (isFinite(price) && price > 0) return qty * price;
    return qty;
  }

  function isCustomAsset(asset) {
    if (!asset) return false;
    if (asset.custom) return true;
    return !asset.provider && !asset.ticker;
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
      if (order.side === "buy" || order.side === "reward") {
        lots.push({
          remainingQty: order.quantity,
          originalQty: order.quantity,
          price: order.price,
          fee: order.fees || 0,
          date: order.date
        });
        // A reward credits units the holder did not pay for; net investment stays put.
        if (order.side === "buy") {
          netInvestment += order.quantity * order.price + (order.fees || 0);
        }
        return;
      }

      var remainingSell = order.quantity;
      var costSold = 0;
      while (remainingSell > 0 && lots.length) {
        var lot = lots[0];
        var take = Math.min(lot.remainingQty, remainingSell);
        var unitCost = lotUnitCost(lot);
        costSold += unitCost * take;
        var weight = lotHoldingWeight(lot, take);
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
    var openAhpWeight = 0;
    var openWeightedDays = 0;
    lots.forEach(function (lot) {
      remainingQty += lot.remainingQty;
      remainingCostBasis += lotUnitCost(lot) * lot.remainingQty;
      remainingBuyValue += lot.remainingQty * lot.price;
      var openWeight = lotHoldingWeight(lot, lot.remainingQty);
      openAhpWeight += openWeight;
      openWeightedDays += openWeight * holdingPeriodDays(lot.date, asOf);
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
      ahpOpenDays: openAhpWeight ? openWeightedDays / openAhpWeight : null,
      closedBuyValue: closedWeight,
      openBuyValue: openAhpWeight,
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

  function recomputeOrderResults(doc, asOfDate) {
    var next = doc;
    if (!next) return emptyOrderResults();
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

  var api = {
    uid: uid,
    localDateString: localDateString,
    optionalNumber: optionalNumber,
    emptyRollup: emptyRollup,
    emptyOrderResults: emptyOrderResults,
    isOrderDate: isOrderDate,
    isKnownOrderSide: isKnownOrderSide,
    utcMsFromDateString: utcMsFromDateString,
    holdingPeriodDays: holdingPeriodDays,
    compareOrders: compareOrders,
    normalizeOrder: normalizeOrder,
    makeOpeningBuy: makeOpeningBuy,
    isMigratableManualAsset: isMigratableManualAsset,
    migrateAssetOrders: migrateAssetOrders,
    normalizeAssetOrders: normalizeAssetOrders,
    lotUnitCost: lotUnitCost,
    isCustomAsset: isCustomAsset,
    assetSpotForPnl: assetSpotForPnl,
    computeAssetOrders: computeAssetOrders,
    findOversell: findOversell,
    addRollup: addRollup,
    finishRollup: finishRollup,
    hasAssetOrders: hasAssetOrders,
    remainingQuantity: remainingQuantity,
    isClosedHolding: isClosedHolding,
    syncDerivedAssetValue: syncDerivedAssetValue,
    recomputeOrderResults: recomputeOrderResults
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.PortfolioOrders = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
