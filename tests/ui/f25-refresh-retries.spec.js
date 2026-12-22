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
  closeHistory
} = require("./helpers");

test.describe("F25 refresh retries", function () {
  test("refresh posts USD quotes, skips custom, retries timeouts, and marks hard errors once", async function ({
    page,
    app
  }) {
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText(
      "Add a price source and ticker to an asset first."
    );
    expect(app.quotePosts).toEqual([]);

    await createPortfolio(page, "Refresh");
    await addAsset(page, {
      name: "House",
      type: "Real Estate",
      custom: true,
      value: 500000
    });
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText(
      "Add a price source and ticker to an asset first."
    );
    expect(app.quotePosts).toEqual([]);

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

    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("Prices updated");
    expect(app.quotePosts).toHaveLength(1);
    expect(app.quotePosts[0].currency).toBe("USD");
    expect(app.quotePosts[0].quotes).toHaveLength(1);
    expect(app.quotePosts[0].quotes[0].ticker).toBe("ABC");
    expect(app.quotePosts[0].quotes[0].provider).toBe("finnhub");

    const row = assetRow(page, "ABC");
    await expect(row.locator("td").nth(4)).toContainText(money(130));
    await expect(row.locator("td").nth(5)).toHaveText(money(5 * 130));

    let state = await readState(page);
    let listed = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "ABC";
    });
    expect(listed.lastQuote.price).toBe(130);
    expect(listed.value).toBe(650);
    expect(state.orderResults.byAssetId[listed.id].unrealizedPnl).toBe(150);

    app.setQuotes({ mode: "error", error: "No Finnhub price for ABC" });
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("No Finnhub price for ABC");
    expect(app.quotePosts).toHaveLength(2);
    await expect(row.locator(".quote-error")).toContainText("No Finnhub price for ABC");
    await page.waitForTimeout(400);
    expect(app.quotePosts).toHaveLength(2);

    app.setQuotes({ mode: "timeout", error: "Provider request timed out" });
    await page.locator("#btn-refresh-prices").click();
    await expect.poll(function () {
      return app.quotePosts.length;
    }).toBe(5);
    await expect(page.locator("#price-status")).toContainText("timed out");
    await expect(row.locator(".quote-error")).toBeVisible();
    await page.waitForTimeout(400);
    expect(app.quotePosts).toHaveLength(5);

    state = await readState(page);
    listed = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "ABC";
    });
    expect(listed.lastQuote.price).toBe(130);
    expect(listed.lastQuote.error).toBeTruthy();
    const custom = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "House";
    });
    expect(custom.custom).toBe(true);
    expect(custom.value).toBe(500000);

    // HTTP 429 is a hard error: one attempt, Retry-After surfaced, no timeout retries.
    app.setQuotes({
      mode: "rateLimited",
      retryAfter: "30",
      error: "HTTP 429: rate limited (Retry-After: 30)"
    });
    const postsBefore429 = app.quotePosts.length;
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("Retry-After: 30");
    expect(app.quotePosts).toHaveLength(postsBefore429 + 1);
    await page.waitForTimeout(400);
    expect(app.quotePosts).toHaveLength(postsBefore429 + 1);
  });

  test("refresh mutex ignores a second click while a quote POST is in flight", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Mutex");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });

    app.setQuotes({ mode: "ok", delayMs: 800 });
    await page.locator("#btn-refresh-prices").click();
    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("Prices updated");
    expect(app.quotePosts).toHaveLength(1);
  });
});
