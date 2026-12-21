"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  addOrder,
  closeHistory,
  exportState
} = require("./helpers");

test.describe("F17 export", function () {
  test("export downloads portfolios-YYYY-MM-DD.json with full state including orders", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Export me");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 200
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 2,
      price: 100,
      date: "2026-01-01",
      notes: "exported lot"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    const exported = await exportState(page);
    expect(exported.filename).toBe("portfolios-2026-04-01.json");
    expect(exported.body.version).toBe(1);
    expect(exported.body.portfolios[0].name).toBe("Export me");
    expect(exported.body.portfolios[0].assets[0].orders).toHaveLength(1);
    expect(exported.body.portfolios[0].assets[0].orders[0].notes).toBe("exported lot");
    expect(exported.body.orderResults).toBeTruthy();
    expect(exported.body.orderResults.byAssetId).toBeTruthy();
  });
});
