"use strict";

const {
  test,
  expect,
  money,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  openHistory,
  closeHistory,
  addOrder,
  refreshPrices
} = require("./helpers");

test.describe("F23 quantity × quote", function () {
  test("listed market value equals remaining order quantity times stubbed quote", async function ({
    page,
    app
  }) {
    app.setQuotePrice("ABC", 130);
    await createPortfolio(page, "Quotes");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 10,
      price: 100,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 10,
      price: 120,
      date: "2026-02-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "sell",
      quantity: 15,
      price: 125,
      date: "2026-03-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    await refreshPrices(page);
    const row = assetRow(page, "ABC");
    await expect(row.locator("td").nth(4)).toContainText(money(130));
    await expect(row.locator("td").nth(5)).toHaveText(money(5 * 130));
    await expect(row.locator(".value-static")).toBeVisible();

    const state = await readState(page);
    const asset = state.portfolios[0].assets[0];
    expect(asset.quantity).toBe(5);
    expect(asset.lastQuote.price).toBe(130);
    expect(asset.value).toBe(650);
  });

  test("listed asset with no orders keeps the manual value and quantity 0", async function ({
    page,
    app
  }) {
    app.setQuotePrice("MSFT", 400);
    await createPortfolio(page, "Manual");
    await addAsset(page, {
      name: "MSFT",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "MSFT",
      value: 1234
    });

    await refreshPrices(page);
    const row = assetRow(page, "MSFT");
    await expect(row.locator("td").nth(4)).toContainText(money(400));
    await expect(row.locator("[data-edit-value]")).toHaveText(money(1234));
    await expect(row.getByText("No orders yet")).toBeVisible();

    const state = await readState(page);
    const asset = state.portfolios[0].assets[0];
    expect(asset.quantity).toBe(0);
    expect(asset.orders).toEqual([]);
    expect(asset.value).toBe(1234);
  });

  test("closed holding stays listed with market value 0", async function ({ page, app }) {
    app.setQuotePrice("XYZ", 50);
    await createPortfolio(page, "Closed");
    await addAsset(page, {
      name: "XYZ",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "XYZ",
      value: 200
    });
    await addOrder(page, "XYZ", {
      side: "buy",
      quantity: 4,
      price: 50,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "XYZ", {
      side: "sell",
      quantity: 4,
      price: 55,
      date: "2026-02-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    await refreshPrices(page);
    const row = assetRow(page, "XYZ");
    await expect(row).toBeVisible();
    await expect(row.getByText("Closed · quantity 0")).toBeVisible();
    await expect(row.locator("td").nth(5)).toHaveText(money(0));
    await expect(page.locator("#portfolio-history-body tr")).toHaveCount(2);

    const state = await readState(page);
    const asset = state.portfolios[0].assets[0];
    expect(asset.quantity).toBe(0);
    expect(asset.orders.length).toBe(2);
    expect(asset.value).toBe(0);
  });
});
