"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  refreshPrices
} = require("./helpers");

test.describe("F30 metrics endpoint unused by UI", function () {
  test("page load, save, and refresh never call /api/metrics", async function ({ page, app }) {
    expect(app.metricsHits).toEqual([]);
    await createPortfolio(page, "No metrics");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });
    await refreshPrices(page);
    expect(app.metricsHits).toEqual([]);
    expect(app.quotePosts.length).toBeGreaterThan(0);
  });
});
