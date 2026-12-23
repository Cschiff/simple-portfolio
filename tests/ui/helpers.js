"use strict";

const { test: base, expect } = require("@playwright/test");

const STORAGE_KEY = "finance-portfolios-v1";
const LAST_GOOD_KEY = "finance-portfolios-v1-last-good";
const CORRUPT_KEY = "finance-portfolios-v1-corrupt";
/** Local noon on 2026-04-01 — FIFO / AHP as-of date from the test plan. */
const FROZEN_CLOCK = new Date(2026, 3, 1, 12, 0, 0);

function money(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD"
  }).format(value || 0);
}

function signedMoney(value) {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return sign + money(Math.abs(value));
}

async function stubBackend(page, options) {
  const opts = options || {};
  const quotesByTicker = Object.assign({}, opts.quotesByTicker);
  const liveHits = [];
  const quotePosts = [];
  const lookupHits = [];
  const metricsHits = [];
  let lookupInFlight = 0;
  let maxLookupConcurrent = 0;
  const stub = {
    health: opts.health || { ok: true, finnhub: true, coingecko: true },
    lookup: opts.lookup || { valid: true },
    quotes: opts.quotes || { mode: "ok" }
  };

  page.on("request", function (req) {
    const url = req.url();
    if (/api\.coingecko\.com|finnhub\.io/i.test(url)) {
      liveHits.push(url);
    }
    if (url.indexOf("/api/metrics") !== -1) {
      metricsHits.push(url);
    }
    if (url.indexOf("/api/lookup") !== -1) {
      lookupHits.push(url);
    }
    if (url.indexOf("/api/quotes") !== -1 && req.method() === "POST") {
      let body = {};
      try {
        body = req.postDataJSON() || {};
      } catch (err) {
        body = {};
      }
      quotePosts.push(body);
    }
  });

  await page.route("**/api/health", async function (route) {
    if (stub.health === "down") {
      await route.abort("failed");
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(stub.health)
    });
  });

  await page.route("**/api/lookup**", async function (route) {
    const url = new URL(route.request().url());
    const provider = (url.searchParams.get("provider") || "").toLowerCase();
    const rawTicker = url.searchParams.get("ticker") || "";
    const ticker =
      provider === "finnhub" ? rawTicker.toUpperCase() : rawTicker.toLowerCase();
    lookupInFlight += 1;
    if (lookupInFlight > maxLookupConcurrent) maxLookupConcurrent = lookupInFlight;
    try {
      if (stub.lookup === "down") {
        await route.abort("failed");
        return;
      }
      if (stub.lookup === "hang") {
        await new Promise(function (resolve) {
          setTimeout(resolve, 90000);
        });
        try {
          await route.abort("timedout");
        } catch (err) {
          // Client may already have aborted the lookup.
        }
        return;
      }
      const delayMs = Number((stub.lookup && stub.lookup.delayMs) || 0);
      if (delayMs > 0) {
        await new Promise(function (resolve) {
          setTimeout(resolve, delayMs);
        });
      }
      if (stub.lookup && stub.lookup.httpStatus && stub.lookup.httpStatus >= 400) {
        await route.fulfill({
          status: stub.lookup.httpStatus,
          contentType: "application/json",
          body: JSON.stringify({
            error: stub.lookup.error || "Lookup failed.",
            errorClass: stub.lookup.errorClass || "provider_error"
          })
        });
        return;
      }
      const valid = !(stub.lookup && stub.lookup.valid === false);
      const payload = {
        valid: valid,
        provider: provider,
        ticker: ticker,
        name: ticker,
        error: valid ? null : (stub.lookup && stub.lookup.error) || "Unknown ticker."
      };
      if (!valid && stub.lookup && stub.lookup.errorClass) {
        payload.errorClass = stub.lookup.errorClass;
      }
      if (!valid && stub.lookup && stub.lookup.retryAfter) {
        payload.retryAfter = stub.lookup.retryAfter;
      }
      if (!valid && stub.lookup && stub.lookup.suggestions) {
        payload.suggestions = stub.lookup.suggestions;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(payload)
      });
    } finally {
      lookupInFlight -= 1;
    }
  });

  await page.route("**/api/quotes", async function (route) {
    let body = {};
    try {
      body = route.request().postDataJSON() || {};
    } catch (err) {
      body = {};
    }
    const mode = (stub.quotes && stub.quotes.mode) || "ok";
    const delayMs = Number((stub.quotes && stub.quotes.delayMs) || 0);
    if (delayMs > 0) {
      await new Promise(function (resolve) {
        setTimeout(resolve, delayMs);
      });
    }
    const quotes = (body.quotes || []).map(function (item) {
      const ticker = String(item.ticker || "");
      const key = ticker.toLowerCase();
      if (mode === "timeout") {
        return {
          id: item.id,
          provider: item.provider,
          ticker: ticker,
          price: null,
          currency: "USD",
          asOf: "2026-04-01",
          cached: false,
          error: (stub.quotes && stub.quotes.error) || "Provider request timed out",
          timeout: true
        };
      }
      if (mode === "rateLimited" || mode === "429") {
        const retryAfter =
          (stub.quotes && stub.quotes.retryAfter) != null
            ? String(stub.quotes.retryAfter)
            : "12";
        const errText =
          (stub.quotes && stub.quotes.error) ||
          "HTTP 429: rate limited (Retry-After: " + retryAfter + ")";
        return {
          id: item.id,
          provider: item.provider,
          ticker: ticker,
          price: null,
          currency: "USD",
          asOf: "2026-04-01",
          cached: false,
          error: errText,
          timeout: false,
          rateLimited: true,
          retryAfter: retryAfter
        };
      }
      if (mode === "error") {
        return {
          id: item.id,
          provider: item.provider,
          ticker: ticker,
          price: null,
          currency: "USD",
          asOf: (stub.quotes && stub.quotes.asOf) || "2026-04-01",
          cached: !!(stub.quotes && stub.quotes.cached),
          error: (stub.quotes && stub.quotes.error) || "No price for " + ticker,
          timeout: false
        };
      }
      const price =
        stub.quotes && stub.quotes.price != null
          ? stub.quotes.price
          : quotesByTicker[ticker] != null
            ? quotesByTicker[ticker]
            : quotesByTicker[key] != null
              ? quotesByTicker[key]
              : 130;
      return {
        id: item.id,
        provider: item.provider,
        ticker: ticker,
        price: price,
        currency: "USD",
        asOf: (stub.quotes && stub.quotes.asOf) || "2026-04-01",
        cached: !!(stub.quotes && stub.quotes.cached),
        error: (stub.quotes && stub.quotes.error) || null,
        timeout: false
      };
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ quotes: quotes })
    });
  });

  return {
    liveHits: liveHits,
    quotePosts: quotePosts,
    lookupHits: lookupHits,
    metricsHits: metricsHits,
    maxLookupConcurrent: function () {
      return maxLookupConcurrent;
    },
    setQuotePrice: function (ticker, price) {
      quotesByTicker[ticker] = price;
      quotesByTicker[String(ticker).toLowerCase()] = price;
    },
    setHealth: function (health) {
      stub.health = health;
    },
    setLookup: function (lookup) {
      stub.lookup = lookup;
    },
    setQuotes: function (quotes) {
      stub.quotes = quotes || { mode: "ok" };
    }
  };
}

function attachDialogs(page) {
  const state = {
    alerts: [],
    confirms: [],
    nextConfirm: "accept"
  };
  page.on("dialog", async function (dialog) {
    if (dialog.type() === "confirm") {
      state.confirms.push(dialog.message());
      if (state.nextConfirm === "dismiss") {
        await dialog.dismiss();
      } else {
        await dialog.accept();
      }
      state.nextConfirm = "accept";
      return;
    }
    state.alerts.push(dialog.message());
    await dialog.accept();
  });
  return state;
}

async function preparePage(page, options) {
  const opts = options || {};
  await page.clock.setFixedTime(FROZEN_CLOCK);
  const stubs = await stubBackend(page, opts);
  const dialogs = attachDialogs(page);
  await page.goto("/");
  await page.evaluate(
    function (keys) {
      keys.forEach(function (key) {
        localStorage.removeItem(key);
      });
    },
    [STORAGE_KEY, LAST_GOOD_KEY, CORRUPT_KEY]
  );
  await page.reload();
  await page.clock.setFixedTime(FROZEN_CLOCK);
  await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
  if (opts.health === "down") {
    await expect(page.locator("#price-status")).toContainText("python backend/server.py");
  } else {
    await expect(page.locator("#price-status")).toContainText("Backend online");
  }
  return {
    dialogs: dialogs,
    liveHits: stubs.liveHits,
    quotePosts: stubs.quotePosts,
    lookupHits: stubs.lookupHits,
    metricsHits: stubs.metricsHits,
    maxLookupConcurrent: stubs.maxLookupConcurrent,
    setQuotePrice: stubs.setQuotePrice,
    setHealth: stubs.setHealth,
    setLookup: stubs.setLookup,
    setQuotes: stubs.setQuotes
  };
}

async function readState(page) {
  return page.evaluate(function (key) {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, STORAGE_KEY);
}

function assetRow(page, name) {
  return page.locator("#asset-table-body tr").filter({ hasText: name });
}

async function createPortfolio(page, name) {
  await page.locator("#btn-add-portfolio").click();
  await expect(page.locator("#view-detail")).toBeVisible();
  if (name) {
    await page.locator("#portfolio-name").fill(name);
    await page.locator("#portfolio-name").press("Tab");
  }
}

async function addAsset(page, fields) {
  await page.locator("#btn-add-asset").click();
  await expect(page.locator("#asset-dialog")).toBeVisible();
  await page.locator("#asset-name").fill(fields.name);
  await page.locator("#asset-platform").selectOption(fields.platform || "Binance");
  if (fields.type) {
    await page.locator("#asset-type").selectOption(fields.type);
  } else if (fields.custom) {
    await page.locator("#asset-type").selectOption("Cash");
  }
  const custom =
    fields.custom != null
      ? fields.custom
      : fields.type === "Cash" || fields.type === "Other" || fields.type === "Real Estate";
  await page.locator("#asset-custom").setChecked(!!custom);
  if (fields.quantity != null) {
    await page.locator("#asset-quantity").fill(String(fields.quantity));
  }
  if (!custom) {
    if (fields.provider) {
      await page.locator("#asset-provider").selectOption(fields.provider);
    }
    await page.locator("#asset-ticker").fill(fields.ticker);
  } else {
    if (fields.price != null) {
      await page.locator("#asset-price").fill(String(fields.price));
    }
    await page.locator("#asset-value").fill(String(fields.value != null ? fields.value : 0));
    if (fields.priceUrl != null) {
      await page.locator("#asset-price-url").fill(fields.priceUrl);
    }
  }
  await page.locator("#asset-form button[type='submit']").click();
  await expect(page.locator("#asset-dialog")).toBeHidden();
  await expect(assetRow(page, fields.name)).toBeVisible();
}

async function openHistory(page, assetName) {
  await assetRow(page, assetName).getByRole("button", { name: "History" }).click();
  await expect(page.locator("#history-dialog")).toBeVisible();
}

async function closeHistory(page) {
  if (await page.locator("#history-dialog").isVisible()) {
    await page.locator("#btn-history-close").click();
    await expect(page.locator("#history-dialog")).toBeHidden();
  }
}

async function addOrder(page, assetName, order) {
  const historyOpen = await page.locator("#history-dialog").isVisible();
  if (!historyOpen) {
    await openHistory(page, assetName);
  }
  await page.locator("#btn-history-add-order").click();
  await expect(page.locator("#order-dialog")).toBeVisible();
  await page.locator("#order-side").selectOption(order.side || "buy");
  await page.locator("#order-quantity").fill(String(order.quantity));
  await page.locator("#order-price").fill(
    String(order.price != null ? order.price : order.side === "reward" ? 0 : "")
  );
  await page.locator("#order-date").fill(order.date);
  await page.locator("#order-fees").fill(String(order.fees != null ? order.fees : 0));
  if (order.account != null) {
    await page.locator("#order-account").fill(order.account);
  }
  if (order.notes != null) {
    await page.locator("#order-notes").fill(order.notes);
  }
  await page.locator("#order-form button[type='submit']").click();
}

async function addFifoOrders(page, assetName) {
  await addOrder(page, assetName, {
    side: "buy",
    quantity: 10,
    price: 100,
    date: "2026-01-01",
    fees: 0
  });
  await expect(page.locator("#order-dialog")).toBeHidden();
  await addOrder(page, assetName, {
    side: "buy",
    quantity: 10,
    price: 120,
    date: "2026-02-01",
    fees: 0
  });
  await expect(page.locator("#order-dialog")).toBeHidden();
  await addOrder(page, assetName, {
    side: "sell",
    quantity: 15,
    price: 125,
    date: "2026-03-01",
    fees: 0
  });
  await expect(page.locator("#order-dialog")).toBeHidden();
  await closeHistory(page);
}

async function refreshPrices(page) {
  await page.locator("#btn-refresh-prices").click();
  await expect(page.locator("#price-status")).toContainText(/Prices updated|Add a price source/);
}

async function reloadApp(page) {
  await page.reload();
  await page.clock.setFixedTime(FROZEN_CLOCK);
  await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
  await expect(page.locator("#price-status")).toContainText("Backend online");
}

function allocationCard(page, root, title) {
  return page.locator(root + " .allocation-card").filter({ hasText: title });
}

async function writeTempJson(filePath, data) {
  const fs = require("node:fs");
  const path = require("node:path");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

/**
 * Import a JSON backup via the file input.
 * By default waits for the Phase 2 preview dialog and clicks Confirm replace.
 * Options:
 * - preview: false — no dialog expected (invalid JSON / schema); return after file set
 * - confirm: false — click Cancel (leave current state)
 * - confirm: "leave-open" — leave the preview dialog open for assertions
 */
async function importJsonFile(page, filePath, options) {
  const opts = options || {};
  await page.locator("#import-file").setInputFiles(filePath);
  if (opts.preview === false) return;

  const dialog = page.locator("#import-dialog");
  await expect(dialog).toBeVisible();
  if (opts.confirm === "leave-open") return;
  if (opts.confirm === false) {
    await page.locator("#btn-import-cancel").click();
  } else {
    await page.locator("#btn-import-confirm").click();
  }
  await expect(dialog).toBeHidden();
}

async function exportState(page) {
  const fs = require("node:fs");
  const path = require("node:path");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#btn-export").click()
  ]);
  const exportPath = path.join(base.info().outputDir, download.suggestedFilename());
  await download.saveAs(exportPath);
  return {
    filename: download.suggestedFilename(),
    path: exportPath,
    body: JSON.parse(fs.readFileSync(exportPath, "utf8"))
  };
}

async function openPortfolio(page, name) {
  await page.locator(".card").filter({ hasText: name }).click();
  await expect(page.locator("#view-detail")).toBeVisible();
}

async function seedStorage(page, data) {
  await page.evaluate(
    function (payload) {
      localStorage.setItem(payload.key, payload.raw);
    },
    {
      key: STORAGE_KEY,
      raw: typeof data === "string" ? data : JSON.stringify(data)
    }
  );
}

async function seedLastGood(page, data) {
  await page.evaluate(
    function (payload) {
      localStorage.setItem(payload.key, payload.raw);
    },
    {
      key: LAST_GOOD_KEY,
      raw: typeof data === "string" ? data : JSON.stringify(data)
    }
  );
}

async function readStorageKey(page, key) {
  return page.evaluate(function (storageKey) {
    return localStorage.getItem(storageKey);
  }, key);
}

async function indicatorValue(page, root, id) {
  return page.locator(root + ' [data-indicator="' + id + '"] .indicator-value');
}

const test = base.extend({
  app: async ({ page }, use) => {
    const ctx = await preparePage(page);
    await use(ctx);
    expect(ctx.liveHits, "UI tests must not call live quote providers").toEqual([]);
    expect(ctx.metricsHits, "UI must not call unused /api/metrics").toEqual([]);
  }
});

module.exports = {
  test,
  expect,
  STORAGE_KEY,
  LAST_GOOD_KEY,
  CORRUPT_KEY,
  FROZEN_CLOCK,
  money,
  signedMoney,
  preparePage,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  openHistory,
  closeHistory,
  addOrder,
  addFifoOrders,
  refreshPrices,
  indicatorValue,
  reloadApp,
  allocationCard,
  writeTempJson,
  importJsonFile,
  exportState,
  openPortfolio,
  seedStorage,
  seedLastGood,
  readStorageKey,
  stubBackend,
  attachDialogs
};
