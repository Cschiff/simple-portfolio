"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset,
  readState
} = require("./helpers");

test.describe("F33 price URL validation", function () {
  test("empty price URL is accepted; non-http(s) URL is blocked on save", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "URL rule");
    await addAsset(page, {
      name: "Empty ok",
      type: "Cash",
      custom: true,
      value: 12
    });
    let state = await readState(page);
    expect(state.portfolios[0].assets[0].priceUrl).toBe("");

    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Http ok");
    await page.locator("#asset-platform").selectOption("Binance");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("8");
    await page.locator("#asset-price-url").fill("http://example.com/ok");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(assetRow(page, "Http ok")).toBeVisible();

    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Blocked");
    await page.locator("#asset-platform").selectOption("Binance");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("8");
    await page.locator("#asset-price-url").fill("javascript:alert(1)");
    await page.locator("#asset-form button[type='submit']").click();
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/valid http or https price link/i);
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(assetRow(page, "Blocked")).toHaveCount(0);

    state = await readState(page);
    expect(state.portfolios[0].assets).toHaveLength(2);
  });
});
