"use strict";

const {
  test,
  expect,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  preparePage,
  seedStorage,
  FROZEN_CLOCK
} = require("./helpers");

async function fillListedAsset(page, name, ticker) {
  await page.locator("#btn-add-asset").click();
  await expect(page.locator("#asset-dialog")).toBeVisible();
  await page.locator("#asset-name").fill(name);
  await page.locator("#asset-platform").selectOption("Interactive Brokers");
  await page.locator("#asset-type").selectOption("Stocks");
  await page.locator("#asset-custom").setChecked(false);
  await page.locator("#asset-provider").selectOption("finnhub");
  await page.locator("#asset-ticker").fill(ticker);
  await page.locator("#asset-value").fill("0");
}

test.describe("F27 ticker validation", function () {
  test("offline save warns; backend errors block save; custom skips lookup; recovery rechecks", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Tickers");

    app.setLookup("down");
    await fillListedAsset(page, "Offline Co", "OFFL");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(assetRow(page, "Offline Co")).toContainText("Ticker not validated");
    let state = await readState(page);
    expect(state.portfolios[0].assets[0].tickerUnvalidated).toBe(true);

    app.setLookup({
      valid: false,
      errorClass: "invalid_symbol",
      error: "No Finnhub symbol 'BAD'.",
      suggestions: [{ id: "BADX", name: "Bad Example", symbol: "BADX" }]
    });
    await fillListedAsset(page, "Bad Co", "BAD");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#ticker-status")).toContainText("No Finnhub symbol 'BAD'.");
    await expect(page.locator(".ticker-suggestion")).toContainText("BADX");
    await page.locator("#btn-asset-cancel").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    state = await readState(page);
    expect(
      state.portfolios[0].assets.map(function (asset) {
        return asset.name;
      })
    ).toEqual(["Offline Co"]);

    app.setLookup({
      httpStatus: 500,
      error: "Lookup service failed."
    });
    await fillListedAsset(page, "Http Co", "HTTP");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#ticker-status")).toContainText("Lookup service failed.");
    await expect(page.locator("#ticker-status")).not.toContainText("Unknown ticker");
    await page.locator("#btn-asset-cancel").click();
    state = await readState(page);
    expect(state.portfolios[0].assets).toHaveLength(1);

    const lookupsBeforeCustom = app.lookupHits.length;
    await addAsset(page, {
      name: "House",
      type: "Real Estate",
      custom: true,
      value: 10
    });
    expect(app.lookupHits.length).toBe(lookupsBeforeCustom);

    app.setLookup({
      valid: false,
      errorClass: "invalid_symbol",
      error: "No Finnhub symbol 'OFFL'."
    });
    await page.reload();
    await page.clock.setFixedTime(FROZEN_CLOCK);
    await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
    await expect.poll(function () {
      return app.dialogs.alerts.some(function (message) {
        return message.indexOf("Ticker validation failed") !== -1;
      });
    }).toBe(true);
    await expect(page.locator("#price-status")).toContainText(
      "Ticker invalid after backend recovery: Offline Co"
    );

    await page.locator(".card").filter({ hasText: "Tickers" }).click();
    state = await readState(page);
    const recovered = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "Offline Co";
    });
    expect(recovered.tickerUnvalidated).toBe(false);
    expect(recovered.lastQuote.error).toContain("No Finnhub symbol 'OFFL'.");
  });

  test("backend-up invalid lookup never saves with a warning", async function ({ page }) {
    const ctx = await preparePage(page, {
      lookup: { valid: false, error: "Unknown ticker." }
    });
    await createPortfolio(page, "Blocked");
    await fillListedAsset(page, "Nope", "ZZZZ");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#ticker-status")).toContainText("Unknown ticker.");
    const state = await readState(page);
    expect(state.portfolios[0].assets).toEqual([]);
    expect(ctx.liveHits).toEqual([]);
    expect(ctx.metricsHits).toEqual([]);
  });

  test("provider, rate-limit, timeout, and config lookup errors block save without unknown-ticker copy", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Taxonomy");

    const cases = [
      {
        name: "Prov Co",
        ticker: "PROV",
        lookup: {
          valid: false,
          errorClass: "provider_error",
          error: "HTTP 503: provider unavailable"
        },
        expectText: "could not run"
      },
      {
        name: "Rate Co",
        ticker: "RATE",
        lookup: {
          valid: false,
          errorClass: "rate_limited",
          error: "HTTP 429: rate limited",
          retryAfter: "45"
        },
        expectText: "rate limited"
      },
      {
        name: "Time Co",
        ticker: "TIME",
        lookup: {
          valid: false,
          errorClass: "timeout",
          error: "Provider request timed out"
        },
        expectText: "timed out"
      },
      {
        name: "Conf Co",
        ticker: "CONF",
        lookup: {
          valid: false,
          errorClass: "config",
          error: "Missing or invalid FINNHUB_API_KEY in backend/.env.dev"
        },
        expectText: "FINNHUB_API_KEY"
      }
    ];

    for (const item of cases) {
      app.setLookup(item.lookup);
      await fillListedAsset(page, item.name, item.ticker);
      await page.locator("#asset-form button[type='submit']").click();
      await expect(page.locator("#asset-dialog")).toBeVisible();
      await expect(page.locator("#ticker-status")).toContainText(item.expectText);
      await expect(page.locator("#ticker-status")).not.toContainText(/unknown ticker/i);
      await page.locator("#btn-asset-cancel").click();
      await expect(page.locator("#asset-dialog")).toBeHidden();
    }

    const state = await readState(page);
    expect(state.portfolios[0].assets).toEqual([]);
  });

  test("client lookup timeout blocks save and is not treated as backend down", async function ({
    page,
    app
  }) {
    test.setTimeout(70000);
    await createPortfolio(page, "Timeout");
    app.setLookup("hang");
    await fillListedAsset(page, "Hang Co", "HANG");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#ticker-status")).toContainText("timed out", {
      timeout: 55000
    });
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#ticker-status")).not.toContainText(/unknown ticker/i);
    await expect(page.locator("#ticker-status")).not.toContainText("Backend unreachable");
    const state = await readState(page);
    expect(state.portfolios[0].assets).toEqual([]);
  });

  test("recovery revalidate caps lookup concurrency at 2", async function ({ page }) {
    const ctx = await preparePage(page, {
      health: "down",
      lookup: { valid: true, delayMs: 250 }
    });
    await seedStorage(page, {
      version: 1,
      portfolios: [
        {
          id: "p-reval",
          name: "Reval",
          assets: ["AAA", "BBB", "CCC", "DDD"].map(function (ticker, index) {
            return {
              id: "a-" + ticker.toLowerCase(),
              name: ticker + " Co",
              platform: "Interactive Brokers",
              type: "Stocks",
              risk: "Medium",
              value: 0,
              priceUrl: "",
              custom: false,
              provider: "finnhub",
              ticker: ticker,
              quantity: 0,
              orders: [],
              lastQuote: null,
              tickerUnvalidated: true
            };
          })
        }
      ]
    });
    ctx.setHealth({ ok: true, finnhub: true, coingecko: true });
    ctx.setLookup({ valid: true, delayMs: 250 });
    await page.reload();
    await page.clock.setFixedTime(FROZEN_CLOCK);
    await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
    await expect.poll(function () {
      return ctx.lookupHits.length;
    }).toBeGreaterThanOrEqual(4);
    await expect
      .poll(async function () {
        const state = await readState(page);
        return state.portfolios[0].assets.every(function (asset) {
          return asset.tickerUnvalidated === false;
        });
      })
      .toBe(true);
    expect(ctx.maxLookupConcurrent()).toBeLessThanOrEqual(2);
    expect(ctx.maxLookupConcurrent()).toBeGreaterThan(0);
    expect(ctx.liveHits).toEqual([]);
  });
});
