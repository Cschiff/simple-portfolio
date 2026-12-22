"use strict";

const {
  test,
  expect,
  money,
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

  test("cached quotes show as-of date; stale fallback keeps the previous price", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Cache age");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });

    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("Prices updated");
    await expect(assetRow(page, "ABC").locator(".quote-asof")).toHaveCount(0);

    app.setQuotes({
      mode: "ok",
      cached: true,
      asOf: "2026-03-28",
      price: 125,
      error: "provider unavailable Using last stored price."
    });
    await page.locator("#btn-refresh-prices").click();
    await expect(assetRow(page, "ABC").locator("td").nth(4)).toContainText(money(125));
    await expect(assetRow(page, "ABC").locator(".quote-asof")).toHaveText("as of 2026-03-28");
    await expect(assetRow(page, "ABC").locator(".quote-error")).toContainText(
      "Using last stored price."
    );

    app.setQuotes({
      mode: "error",
      error:
        "provider unavailable Last stored price is older than 7 days (as of 2026-03-20)."
    });
    await page.locator("#btn-refresh-prices").click();
    await expect(assetRow(page, "ABC").locator("td").nth(4)).toContainText(money(125));
    await expect(assetRow(page, "ABC").locator(".quote-asof")).toHaveText("as of 2026-03-28");
    await expect(assetRow(page, "ABC").locator(".quote-error")).toContainText(
      "older than 7 days"
    );
  });
});
