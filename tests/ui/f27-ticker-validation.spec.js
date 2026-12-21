"use strict";

const {
  test,
  expect,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  preparePage,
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
      error: "No Finnhub symbol 'BAD'."
    });
    await fillListedAsset(page, "Bad Co", "BAD");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#ticker-status")).toContainText("No Finnhub symbol 'BAD'.");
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
});
