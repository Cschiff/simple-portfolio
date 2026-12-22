"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset
} = require("./helpers");

test.describe("F32 API errors", function () {
  test("quote errors show on the status line and asset row; lookup errors show on the ticker field", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Errors");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });

    app.setQuotes({ mode: "error", error: "Finnhub rate limited" });
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("ABC: Finnhub rate limited");
    await expect(assetRow(page, "ABC").locator(".quote-error")).toHaveText("Finnhub rate limited");

    app.setLookup({
      valid: false,
      errorClass: "invalid_symbol",
      error: "No Finnhub symbol 'ZZZZ'."
    });
    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Bad");
    await page.locator("#asset-platform").selectOption("Interactive Brokers");
    await page.locator("#asset-type").selectOption("Stocks");
    await page.locator("#asset-custom").setChecked(false);
    await page.locator("#asset-provider").selectOption("finnhub");
    await page.locator("#asset-ticker").fill("ZZZZ");
    await page.locator("#asset-ticker").blur();
    await expect(page.locator("#ticker-status")).toHaveText("No Finnhub symbol 'ZZZZ'.");

    app.setLookup({
      valid: false,
      errorClass: "provider_error",
      error: "HTTP 503: provider unavailable"
    });
    await page.locator("#asset-ticker").fill("PROV");
    await page.locator("#asset-ticker").blur();
    await expect(page.locator("#ticker-status")).toContainText("could not run");
    await expect(page.locator("#ticker-status")).not.toContainText(/unknown ticker/i);
  });
});
