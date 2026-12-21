"use strict";

const { test: base, expect } = require("@playwright/test");

const STORAGE_KEY = "finance-portfolios-v1";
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
  const quotesByTicker = Object.assign({}, options && options.quotesByTicker);
  const liveHits = [];

  page.on("request", function (req) {
    const url = req.url();
    if (/api\.coingecko\.com|finnhub\.io/i.test(url)) {
      liveHits.push(url);
    }
  });

  await page.route("**/api/health", async function (route) {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, finnhub: true, coingecko: true })
    });
  });

  await page.route("**/api/lookup**", async function (route) {
    const url = new URL(route.request().url());
    const provider = (url.searchParams.get("provider") || "").toLowerCase();
    const rawTicker = url.searchParams.get("ticker") || "";
    const ticker =
      provider === "finnhub" ? rawTicker.toUpperCase() : rawTicker.toLowerCase();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        valid: true,
        provider: provider,
        ticker: ticker,
        name: ticker
      })
    });
  });

  await page.route("**/api/quotes", async function (route) {
    let body = {};
    try {
      body = route.request().postDataJSON() || {};
    } catch (err) {
      body = {};
    }
    const quotes = (body.quotes || []).map(function (item) {
      const ticker = String(item.ticker || "");
      const key = ticker.toLowerCase();
      const price =
        quotesByTicker[ticker] != null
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
        asOf: "2026-04-01",
        cached: false,
        error: null,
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
    setQuotePrice: function (ticker, price) {
      quotesByTicker[ticker] = price;
      quotesByTicker[String(ticker).toLowerCase()] = price;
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
  await page.clock.setFixedTime(FROZEN_CLOCK);
  const stubs = await stubBackend(page, options);
  const dialogs = attachDialogs(page);
  await page.goto("/");
  await page.evaluate(function (key) {
    localStorage.removeItem(key);
  }, STORAGE_KEY);
  await page.reload();
  await page.clock.setFixedTime(FROZEN_CLOCK);
  await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
  await expect(page.locator("#price-status")).toContainText("Backend online");
  return {
    dialogs: dialogs,
    liveHits: stubs.liveHits,
    setQuotePrice: stubs.setQuotePrice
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
  }
  const custom =
    fields.custom != null
      ? fields.custom
      : fields.type === "Cash" || fields.type === "Other" || fields.type === "Real Estate";
  await page.locator("#asset-custom").setChecked(!!custom);
  if (!custom) {
    if (fields.provider) {
      await page.locator("#asset-provider").selectOption(fields.provider);
    }
    await page.locator("#asset-ticker").fill(fields.ticker);
  }
  await page.locator("#asset-value").fill(String(fields.value != null ? fields.value : 0));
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
  await page.locator("#order-price").fill(String(order.price));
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

async function importJsonFile(page, filePath) {
  await page.locator("#import-file").setInputFiles(filePath);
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

async function indicatorValue(page, root, id) {
  return page.locator(root + ' [data-indicator="' + id + '"] .indicator-value');
}

const test = base.extend({
  app: async ({ page }, use) => {
    const ctx = await preparePage(page);
    await use(ctx);
    expect(ctx.liveHits, "UI tests must not call live quote providers").toEqual([]);
  }
});

module.exports = {
  test,
  expect,
  STORAGE_KEY,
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
  seedStorage
};
