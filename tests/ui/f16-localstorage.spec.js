"use strict";

const {
  test,
  expect,
  STORAGE_KEY,
  readState,
  createPortfolio,
  addAsset,
  addOrder,
  closeHistory,
  reloadApp,
  seedStorage
} = require("./helpers");

test.describe("F16 localStorage", function () {
  test("mutations write finance-portfolios-v1; reload restores; corrupt JSON falls back", async function ({
    page,
    app
  }) {
    expect(await page.evaluate(function (key) {
      return localStorage.getItem(key);
    }, STORAGE_KEY)).toBeNull();

    await createPortfolio(page, "Persisted");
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
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    const written = await readState(page);
    expect(written.version).toBe(1);
    expect(written.portfolios[0].name).toBe("Persisted");
    expect(written.portfolios[0].assets[0].name).toBe("ABC");
    expect(written.portfolios[0].assets[0].orders).toHaveLength(1);

    await reloadApp(page);
    await page.locator(".card").filter({ hasText: "Persisted" }).click();
    await expect(page.locator("#asset-table-body")).toContainText("ABC");
    await expect(page.locator("#portfolio-history-body")).toContainText("Buy");
    const restored = await readState(page);
    expect(restored.version).toBe(1);
    expect(restored.portfolios[0].assets[0].orders).toHaveLength(1);

    await seedStorage(page, "{not-json");
    await reloadApp(page);
    await expect(page.locator("#overview-empty")).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(0);
  });
});
