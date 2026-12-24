"use strict";

const {
  test,
  expect,
  money,
  assetRow,
  createPortfolio,
  addAsset,
  refreshPrices,
  allocationCard
} = require("./helpers");

function tickerGroups(page, root) {
  return allocationCard(page, root, "By ticker").locator("[data-ticker-group]");
}

test.describe("F40 allocation by ticker", function () {
  test("same ticker on two platforms appears once in By ticker with summed quantity and value", async function ({
    page,
    app
  }) {
    app.setQuotePrice("AAPL", 130);
    await createPortfolio(page, "Tickers");
    await addAsset(page, {
      name: "Apple Binance",
      platform: "Binance",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "AAPL",
      quantity: 2
    });
    await addAsset(page, {
      name: "Apple Nexo",
      platform: "Nexo",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "aapl",
      quantity: 3
    });
    await refreshPrices(page);

    await expect(page.locator("#asset-table-body tr")).toHaveCount(2);
    await expect(assetRow(page, "Apple Binance")).toBeVisible();
    await expect(assetRow(page, "Apple Nexo")).toBeVisible();

    const detailTicker = allocationCard(page, "#detail-allocations", "By ticker");
    await expect(detailTicker).toBeVisible();
    await expect(tickerGroups(page, "#detail-allocations")).toHaveCount(1);
    const detailGroup = detailTicker.locator('[data-ticker-group="listed:finnhub:aapl"]');
    await expect(detailGroup).toContainText("AAPL");
    await expect(detailGroup).toContainText("5");
    await expect(detailGroup).toContainText(money(5 * 130));
    await expect(detailGroup).toContainText("Binance");
    await expect(detailGroup).toContainText("Nexo");

    await page.locator("#btn-back").click();
    const overviewTicker = allocationCard(page, "#overview-allocations", "By ticker");
    await expect(tickerGroups(page, "#overview-allocations")).toHaveCount(1);
    const overviewGroup = overviewTicker.locator('[data-ticker-group="listed:finnhub:aapl"]');
    await expect(overviewGroup).toContainText("5");
    await expect(overviewGroup).toContainText(money(5 * 130));
  });

  test("unquoted same-ticker row still adds quantity; custom names stay separate from listed tickers", async function ({
    page,
    app
  }) {
    app.setQuotePrice("bitcoin", 100);
    await createPortfolio(page, "Mixed");
    await addAsset(page, {
      name: "BTC Binance",
      platform: "Binance",
      type: "Crypto",
      custom: false,
      provider: "coingecko",
      ticker: "bitcoin",
      quantity: 2
    });
    await refreshPrices(page);
    await addAsset(page, {
      name: "BTC Nexo",
      platform: "Nexo",
      type: "Crypto",
      custom: false,
      provider: "coingecko",
      ticker: "Bitcoin",
      quantity: 1
    });
    await addAsset(page, {
      name: "bitcoin",
      platform: "Binance",
      type: "Cash",
      custom: true,
      value: 40
    });

    await expect(page.locator("#asset-table-body tr")).toHaveCount(3);
    const detailTicker = allocationCard(page, "#detail-allocations", "By ticker");
    await expect(tickerGroups(page, "#detail-allocations")).toHaveCount(2);

    const listed = detailTicker.locator('[data-ticker-group="listed:coingecko:bitcoin"]');
    await expect(listed).toContainText("bitcoin");
    await expect(listed).toContainText("3");
    await expect(listed).toContainText(money(200));
    await expect(listed).toContainText("Binance");
    await expect(listed).toContainText("Nexo");

    const custom = detailTicker.locator('[data-ticker-group="custom:bitcoin"]');
    await expect(custom).toHaveCount(1);
    await expect(custom).toContainText("bitcoin");
    await expect(custom).toContainText(money(40));
  });
});
