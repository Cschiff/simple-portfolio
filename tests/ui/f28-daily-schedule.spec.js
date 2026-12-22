"use strict";

const {
  test,
  expect,
  readState,
  createPortfolio,
  addAsset,
  seedStorage,
  reloadApp
} = require("./helpers");

test.describe("F28 daily schedule", function () {
  test("daily refresh is off by default, runs once when enabled, and does not refresh again the same day", async function ({
    page,
    app
  }) {
    await expect(page.locator("#daily-refresh-enabled")).not.toBeChecked();
    expect(app.quotePosts).toEqual([]);

    await createPortfolio(page, "Daily");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });
    expect(app.quotePosts).toEqual([]);
    let state = await readState(page);
    expect(state.dailyRefreshEnabled).toBe(false);

    await page.locator("#daily-refresh-enabled").check();
    await expect.poll(function () {
      return app.quotePosts.length;
    }).toBe(1);
    await expect(page.locator("#price-status")).toContainText("Prices updated");
    state = await readState(page);
    expect(state.dailyRefreshEnabled).toBe(true);
    expect(state.lastDailyRefreshDate).toBe("2026-04-01");
    expect(app.quotePosts[0].currency).toBe("USD");

    await reloadApp(page);
    await expect(page.locator("#daily-refresh-enabled")).toBeChecked();
    expect(app.quotePosts).toHaveLength(1);

    state = await readState(page);
    state.dailyRefreshEnabled = false;
    await seedStorage(page, state);
    await reloadApp(page);
    await expect(page.locator("#daily-refresh-enabled")).not.toBeChecked();
    expect(app.quotePosts).toHaveLength(1);
  });

  test("lastDailyRefreshDate is written only after the refresh cycle settles", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Settle");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      value: 0
    });

    app.setQuotes({ mode: "ok", delayMs: 700 });
    await page.locator("#daily-refresh-enabled").check();
    await expect.poll(function () {
      return app.quotePosts.length;
    }).toBe(1);

    let state = await readState(page);
    expect(state.dailyRefreshEnabled).toBe(true);
    expect(state.lastDailyRefreshDate).toBeNull();

    await expect(page.locator("#price-status")).toContainText("Prices updated");
    state = await readState(page);
    expect(state.lastDailyRefreshDate).toBe("2026-04-01");
  });
});
