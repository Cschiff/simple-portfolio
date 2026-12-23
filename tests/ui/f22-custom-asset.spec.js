"use strict";

const {
  test,
  expect,
  money,
  assetRow,
  createPortfolio,
  addAsset,
  addOrder,
  closeHistory,
  refreshPrices,
  readState
} = require("./helpers");

test.describe("F22 custom asset", function () {
  test("custom hides ticker fields, skips lookup and refresh, keeps manual value; orders change qty", async function ({
    page,
    app
  }) {
    const lookups = [];
    const quotePosts = [];
    page.on("request", function (req) {
      const url = req.url();
      if (url.indexOf("/api/lookup") !== -1) lookups.push(url);
      if (url.indexOf("/api/quotes") !== -1 && req.method() === "POST") quotePosts.push(url);
    });

    await createPortfolio(page, "Custom");
    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-custom").setChecked(true);
    await expect(page.locator("#price-api-fields")).toBeHidden();
    await page.locator("#asset-name").fill("House");
    await page.locator("#asset-platform").selectOption("Nexo");
    await page.locator("#asset-type").selectOption("Real Estate");
    await page.locator("#asset-value").fill("500000");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    expect(lookups).toEqual([]);

    let state = await readState(page);
    expect(state.portfolios[0].assets[0].custom).toBe(true);
    expect(state.portfolios[0].assets[0].provider).toBe("");
    expect(state.portfolios[0].assets[0].ticker).toBe("");
    expect(state.portfolios[0].assets[0].quantity).toBe(0);
    await expect(assetRow(page, "House").locator("[data-edit-value]")).toHaveText(money(500000));

    await assetRow(page, "House").locator("[data-edit-value]").click();
    await page.locator("[data-inline-value]").fill("510000");
    await page.locator("[data-inline-value]").press("Enter");
    await expect(assetRow(page, "House").locator("[data-edit-value]")).toHaveText(money(510000));
    state = await readState(page);
    expect(state.portfolios[0].assets[0].quantity).toBe(0);
    expect(state.portfolios[0].assets[0].value).toBe(510000);

    await refreshPrices(page);
    expect(quotePosts).toEqual([]);
    await expect(assetRow(page, "House").locator("[data-edit-value]")).toHaveText(money(510000));

    await addOrder(page, "House", {
      side: "buy",
      quantity: 1,
      price: 480000,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);
    state = await readState(page);
    expect(state.portfolios[0].assets[0].quantity).toBe(1);
    await expect(assetRow(page, "House")).toContainText("Avg cost " + money(480000));
  });
});
