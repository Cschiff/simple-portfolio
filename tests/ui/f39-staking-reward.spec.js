"use strict";

const {
  test,
  expect,
  money,
  signedMoney,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  openHistory,
  closeHistory,
  addOrder,
  refreshPrices,
  indicatorValue,
  reloadApp
} = require("./helpers");

async function expectIndicator(page, root, id, text) {
  await expect(await indicatorValue(page, root, id)).toHaveText(text);
}

test.describe("F39 staking rewards", function () {
  test("listed reward raises remaining quantity and value, shows a Reward badge, and leaves net investment unchanged", async function ({
    page,
    app
  }) {
    app.setQuotePrice("tether", 1);
    await createPortfolio(page, "Staking");
    await addAsset(page, {
      name: "USDT",
      type: "Crypto",
      custom: false,
      provider: "coingecko",
      ticker: "tether"
    });
    await addOrder(page, "USDT", {
      side: "buy",
      quantity: 1000,
      price: 1,
      date: "2026-01-01",
      notes: "opening buy"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);
    await refreshPrices(page);

    await expect(assetRow(page, "USDT").locator("td").nth(5)).toHaveText(money(1000));
    await openHistory(page, "USDT");
    await expectIndicator(page, "#history-indicators", "net-investment", money(1000));
    await closeHistory(page);

    await openHistory(page, "USDT");
    await page.locator("#btn-history-add-order").click();
    await expect(page.locator("#order-dialog")).toBeVisible();
    await expect(page.locator("#order-side option")).toHaveText(["Buy", "Sell", "Reward"]);
    await page.locator("#order-side").selectOption("reward");
    await expect(page.locator("#order-price")).toHaveValue("0");
    await page.locator("#order-quantity").fill("10");
    await page.locator("#order-date").fill("2026-02-01");
    await page.locator("#order-notes").fill("weekly earn");
    await page.locator("#order-form button[type='submit']").click();
    await expect(page.locator("#order-dialog")).toBeHidden();

    await expect(page.locator("#asset-history-body")).toContainText("Reward");
    await expect(page.locator("#asset-history-body .side-reward")).toHaveText("Reward");
    await expect(page.locator("#asset-history-body")).toContainText("weekly earn");
    await expect(page.locator("#asset-history-body")).toContainText(money(0));
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 1010");
    await expectIndicator(page, "#history-indicators", "net-investment", money(1000));
    await expectIndicator(page, "#history-indicators", "unrealized-pnl", signedMoney(10));
    await expectIndicator(page, "#history-indicators", "win-rate", "—");
    await closeHistory(page);

    const row = assetRow(page, "USDT");
    await expect(row.locator(".value-static")).toHaveText(money(1010));
    await expect(row.locator(".pnl-line").nth(0)).toHaveText("U " + signedMoney(10));
    await expect(page.locator("#portfolio-history-body .side-reward")).toHaveText("Reward");

    let state = await readState(page);
    let asset = state.portfolios[0].assets[0];
    expect(asset.quantity).toBe(1010);
    expect(asset.value).toBe(1010);
    expect(asset.orders.some(function (order) {
      return order.side === "reward" && order.quantity === 10 && order.price === 0;
    })).toBe(true);
    expect(state.orderResults.byAssetId[asset.id].netInvestment).toBe(1000);

    await reloadApp(page);
    await page.locator(".card").filter({ hasText: "Staking" }).click();
    await expect(assetRow(page, "USDT").locator(".value-static")).toHaveText(money(1010));
    await openHistory(page, "USDT");
    await expect(page.locator("#asset-history-body .side-reward")).toHaveText("Reward");
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 1010");
    await expectIndicator(page, "#history-indicators", "net-investment", money(1000));
  });

  test("custom reward raises quantity and leaves the manual value unchanged", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Custom stake");
    await addAsset(page, {
      name: "Nexo USDT",
      type: "Cash",
      custom: true,
      value: 1000
    });
    await addOrder(page, "Nexo USDT", {
      side: "buy",
      quantity: 1000,
      price: 1,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "Nexo USDT", {
      side: "reward",
      quantity: 10,
      price: 0,
      date: "2026-02-01",
      notes: "earn"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 1010");
    await expect(page.locator("#asset-history-body .side-reward")).toHaveText("Reward");
    await closeHistory(page);

    await expect(assetRow(page, "Nexo USDT").locator("[data-edit-value]")).toHaveText(money(1000));
    const state = await readState(page);
    expect(state.portfolios[0].assets[0].quantity).toBe(1010);
    expect(state.portfolios[0].assets[0].value).toBe(1000);
    expect(state.orderResults.byAssetId[state.portfolios[0].assets[0].id].netInvestment).toBe(1000);
  });

  test("deleting a reward a later sell depended on is refused and restored", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Reward oversell");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 10
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 5,
      price: 1,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "reward",
      quantity: 5,
      price: 0,
      date: "2026-02-01",
      notes: "credit"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "sell",
      quantity: 8,
      price: 1,
      date: "2026-03-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();

    const rewardDelete = page
      .locator("#asset-history-body tr")
      .filter({ hasText: "credit" })
      .locator("[data-delete-order]");
    await rewardDelete.click();
    await expect.poll(function () {
      return app.dialogs.confirms.join(" ");
    }).toMatch(/Delete this reward/i);
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/larger than the shares bought/i);

    await expect(page.locator("#asset-history-body")).toContainText("credit");
    const state = await readState(page);
    expect(state.portfolios[0].assets[0].orders).toHaveLength(3);
    expect(state.portfolios[0].assets[0].quantity).toBe(2);
  });

  test("empty history copy mentions rewards", async function ({ page, app }) {
    await createPortfolio(page, "Empty rewards");
    await addAsset(page, {
      name: "Empty",
      type: "Stocks",
      custom: true,
      value: 0
    });
    await expect(page.locator("#portfolio-history-empty")).toContainText("buy, sell, or reward");
    await openHistory(page, "Empty");
    await expect(page.locator("#asset-history-empty")).toContainText("buy, sell, or reward");
  });
});
