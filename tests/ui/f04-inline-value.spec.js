"use strict";

const {
  test,
  expect,
  money,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  addOrder,
  closeHistory,
  refreshPrices
} = require("./helpers");

test.describe("F4 inline value", function () {
  test("live-priced value is locked; custom and manual rows commit, cancel, and keep qty/cost", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Inline");
    await addAsset(page, {
      name: "Cash pot",
      type: "Cash",
      custom: true,
      value: 100
    });
    await addOrder(page, "Cash pot", {
      side: "buy",
      quantity: 2,
      price: 40,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    const cashRow = assetRow(page, "Cash pot");
    await expect(cashRow.locator("[data-edit-value]")).toBeVisible();
    await cashRow.locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("150");
    await page.locator("[data-inline-value]").press("Enter");
    await expect(cashRow.locator("[data-edit-value]")).toHaveText(money(150));

    await cashRow.locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("175");
    await page.locator("[data-inline-value]").press("Escape");
    await expect(cashRow.locator("[data-edit-value]")).toHaveText(money(150));
    await expect(page.locator("[data-inline-value]")).toHaveCount(0);

    await cashRow.locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("180");
    await page.locator("#portfolio-name").click();
    await expect(cashRow.locator("[data-edit-value]")).toHaveText(money(180));

    await cashRow.locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("-5");
    await page.locator("[data-inline-value]").press("Enter");
    await expect(cashRow.locator("[data-edit-value]")).toHaveText(money(180));

    let state = await readState(page);
    let cash = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "Cash pot";
    });
    expect(cash.quantity).toBe(2);
    expect(cash.value).toBe(180);
    const cashCost = state.orderResults.byAssetId[cash.id].remainingCostBasis;
    expect(cashCost).toBe(80);

    app.setQuotePrice("ABC", 130);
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
      quantity: 5,
      price: 100,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    const listedRow = assetRow(page, "ABC");
    await expect(listedRow.locator("[data-edit-value]")).toBeVisible();
    await refreshPrices(page);
    await expect(listedRow.locator(".value-static")).toHaveText(money(5 * 130));
    await expect(listedRow.locator("[data-edit-value]")).toHaveCount(0);
    await listedRow.locator(".value-static").click();
    await expect(page.locator("[data-inline-value]")).toHaveCount(0);

    state = await readState(page);
    let listed = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "ABC";
    });
    expect(listed.quantity).toBe(5);
    const listedCost = state.orderResults.byAssetId[listed.id].remainingCostBasis;
    expect(listedCost).toBe(500);

    await listedRow.getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-custom").setChecked(true);
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(listedRow.locator("[data-edit-value]")).toBeVisible();
    await listedRow.locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("700");
    await page.locator("[data-inline-value]").press("Enter");
    await expect(listedRow.locator("[data-edit-value]")).toHaveText(money(700));

    state = await readState(page);
    listed = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "ABC";
    });
    cash = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "Cash pot";
    });
    expect(listed.custom).toBe(true);
    expect(listed.quantity).toBe(5);
    expect(listed.value).toBe(700);
    expect(state.orderResults.byAssetId[listed.id].remainingCostBasis).toBe(500);
    expect(cash.quantity).toBe(2);
    expect(state.orderResults.byAssetId[cash.id].remainingCostBasis).toBe(80);
  });
});
