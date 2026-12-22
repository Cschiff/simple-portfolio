"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  test,
  expect,
  FROZEN_CLOCK,
  money,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  openHistory,
  closeHistory,
  addOrder,
  addFifoOrders,
  indicatorValue
} = require("./helpers");

async function expectIndicator(page, root, id, text) {
  await expect(await indicatorValue(page, root, id)).toHaveText(text);
}

test.describe("F38 order history", function () {
  test("buy and sell persist with fees, account, and notes; history is on the asset and the portfolio table", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Orders");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 0
    });

    await openHistory(page, "ABC");
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 10,
      price: 100,
      date: "2026-01-01",
      fees: 4,
      account: "Binance",
      notes: "opening lot"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "sell",
      quantity: 3,
      price: 110,
      date: "2026-02-01",
      fees: 1,
      account: "Binance",
      notes: "partial take"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();

    const history = page.locator("#asset-history-body");
    await expect(history.locator("tr")).toHaveCount(2);
    await expect(history).toContainText("2026-01-01");
    await expect(history).toContainText("Buy");
    await expect(history).toContainText("10");
    await expect(history).toContainText(money(100));
    await expect(history).toContainText(money(4));
    await expect(history).toContainText("opening lot");
    await expect(history).toContainText("2026-02-01");
    await expect(history).toContainText("Sell");
    await expect(history).toContainText("partial take");
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 7");
    await closeHistory(page);

    await expect(page.locator("#portfolio-history-body tr")).toHaveCount(2);
    await expect(page.locator("#portfolio-history-body")).toContainText("ABC");
    await expect(page.locator("#portfolio-history-body")).toContainText("opening lot");
    await expect(page.locator("#portfolio-history-body")).toContainText("partial take");

    await page.reload();
    await page.clock.setFixedTime(FROZEN_CLOCK);
    await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
    await page.locator(".card").filter({ hasText: "Orders" }).click();
    await expect(page.locator("#portfolio-history-body tr")).toHaveCount(2);
    await openHistory(page, "ABC");
    await expect(page.locator("#asset-history-body")).toContainText("opening lot");
    await expect(page.locator("#asset-history-body")).toContainText("partial take");
    await closeHistory(page);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#btn-export").click()
    ]);
    const exportPath = path.join(test.info().outputDir, "f38-export.json");
    await download.saveAs(exportPath);
    const exported = JSON.parse(fs.readFileSync(exportPath, "utf8"));
    expect(exported.portfolios[0].assets[0].orders).toHaveLength(2);
    expect(exported.portfolios[0].assets[0].orders.map(function (order) {
      return order.notes;
    })).toEqual(expect.arrayContaining(["opening lot", "partial take"]));

    await addAsset(page, {
      name: "Temp",
      type: "Cash",
      custom: true,
      value: 1
    });
    await expect(assetRow(page, "Temp")).toBeVisible();

    await page.locator("#import-file").setInputFiles(exportPath);
    await expect(page.locator("#import-dialog")).toBeVisible();
    await page.locator("#btn-import-confirm").click();
    await expect(page.locator("#import-dialog")).toBeHidden();
    await expect(page.locator("#view-overview")).toBeVisible();
    await page.locator(".card").filter({ hasText: "Orders" }).click();
    await expect(assetRow(page, "ABC")).toBeVisible();
    await expect(assetRow(page, "Temp")).toHaveCount(0);
    await expect(page.locator("#portfolio-history-body tr")).toHaveCount(2);
    await openHistory(page, "ABC");
    await expect(page.locator("#asset-history-body")).toContainText("opening lot");
    await expect(page.locator("#asset-history-body")).toContainText("partial take");
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 7");
  });

  test("closed holding stays on the asset table and keeps history", async function ({ page, app }) {
    await createPortfolio(page, "Closed history");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 200
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 4,
      price: 50,
      date: "2026-01-01",
      account: "IB",
      notes: "in"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "ABC", {
      side: "sell",
      quantity: 4,
      price: 60,
      date: "2026-02-01",
      account: "IB",
      notes: "out"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 0");
    await expect(page.locator("#history-dialog-meta")).toContainText("history kept");
    await expect(page.locator("#asset-history-body tr")).toHaveCount(2);
    await closeHistory(page);

    await expect(assetRow(page, "ABC")).toBeVisible();
    await expect(assetRow(page, "ABC").getByText("Closed · quantity 0")).toBeVisible();
    await expect(page.locator("#portfolio-history-body tr")).toHaveCount(2);
    await openHistory(page, "ABC");
    await expect(page.locator("#asset-history-body")).toContainText("in");
    await expect(page.locator("#asset-history-body")).toContainText("out");
  });

  test("oversell is blocked and state stays unchanged", async function ({ page, app }) {
    await createPortfolio(page, "Oversell");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 100
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 2,
      price: 50,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();

    const before = await readState(page);
    await addOrder(page, "ABC", {
      side: "sell",
      quantity: 3,
      price: 50,
      date: "2026-02-01"
    });
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/larger than the shares bought/i);
    await expect(page.locator("#order-dialog")).toBeVisible();
    await page.locator("#btn-order-cancel").click();
    await expect(page.locator("#asset-history-body tr")).toHaveCount(1);

    const after = await readState(page);
    expect(after.portfolios[0].assets[0].orders).toHaveLength(1);
    expect(after.portfolios[0].assets[0].quantity).toBe(2);
    expect(after.portfolios[0].assets[0].orders).toEqual(before.portfolios[0].assets[0].orders);
  });

  test("delete order asks confirm; cancel leaves history", async function ({ page, app }) {
    await createPortfolio(page, "Delete order");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 100
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 2,
      price: 50,
      date: "2026-01-01",
      notes: "keep me"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();

    app.dialogs.nextConfirm = "dismiss";
    await page.locator("#asset-history-body [data-delete-order]").click();
    await expect.poll(function () {
      return app.dialogs.confirms.length;
    }).toBeGreaterThan(0);
    expect(app.dialogs.confirms[0]).toMatch(/Delete this buy/i);
    await expect(page.locator("#asset-history-body tr")).toHaveCount(1);
    await expect(page.locator("#asset-history-body")).toContainText("keep me");

    const state = await readState(page);
    expect(state.portfolios[0].assets[0].orders).toHaveLength(1);
  });

  test("locked FIFO orders show the first indicator set on the row and history header", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "FIFO indicators");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");
    await closeHistory(page);

    const row = assetRow(page, "ABC");
    await expect(row).toContainText("Avg buy " + money(120));
    await expect(row).toContainText("Net " + money(325));
    await expect(row).toContainText("Win 100.0%");
    await expect(row).toContainText("AHP closed 47.4d");
    await expect(row).toContainText("open 59.0d");
    await expect(row.locator("[data-cost-weight]")).toHaveText("100.0%");

    await openHistory(page, "ABC");
    await expectIndicator(page, "#history-indicators", "average-buy", money(120));
    await expectIndicator(page, "#history-indicators", "remaining-cost", money(600));
    await expectIndicator(page, "#history-indicators", "net-investment", money(325));
    await expectIndicator(page, "#history-indicators", "win-rate", "100.0%");
    await expectIndicator(page, "#history-indicators", "ahp-closed", "47.4d");
    await expectIndicator(page, "#history-indicators", "ahp-open", "59.0d");
    await expect(page.locator("#history-dialog-meta")).toContainText("Remaining quantity 5");
  });

  test("fee buy shows average buy $101", async function ({ page, app }) {
    await createPortfolio(page, "Fees");
    await addAsset(page, {
      name: "FEE",
      type: "Stocks",
      custom: true,
      value: 1000
    });
    await addOrder(page, "FEE", {
      side: "buy",
      quantity: 10,
      price: 100,
      date: "2026-01-01",
      fees: 10
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);
    await expect(assetRow(page, "FEE")).toContainText("Avg buy " + money(101));
    await openHistory(page, "FEE");
    await expectIndicator(page, "#history-indicators", "average-buy", money(101));
    await expectIndicator(page, "#history-indicators", "remaining-cost", money(1010));
  });

  test("open-only asset shows win rate —", async function ({ page, app }) {
    await createPortfolio(page, "Open only");
    await addAsset(page, {
      name: "HOLD",
      type: "Stocks",
      custom: true,
      value: 500
    });
    await addOrder(page, "HOLD", {
      side: "buy",
      quantity: 5,
      price: 100,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);
    await expect(assetRow(page, "HOLD")).toContainText("Win —");
    await openHistory(page, "HOLD");
    await expectIndicator(page, "#history-indicators", "win-rate", "—");
    await closeHistory(page);
    await expect(page.locator("#detail-indicators")).toContainText("Win rate —");
  });

  test("same-day buy and sell shows AHP 1.0d", async function ({ page, app }) {
    await createPortfolio(page, "Same day");
    await addAsset(page, {
      name: "DAY",
      type: "Stocks",
      custom: true,
      value: 0
    });
    await addOrder(page, "DAY", {
      side: "buy",
      quantity: 10,
      price: 100,
      date: "2026-04-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await addOrder(page, "DAY", {
      side: "sell",
      quantity: 10,
      price: 110,
      date: "2026-04-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);
    await expect(assetRow(page, "DAY")).toContainText("AHP closed 1.0d");
    await openHistory(page, "DAY");
    await expectIndicator(page, "#history-indicators", "ahp-closed", "1.0d");
  });

  test("cash remaining cost appears in cost weight", async function ({ page, app }) {
    await createPortfolio(page, "Weights");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");
    await closeHistory(page);
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 400
    });
    await addOrder(page, "Cash", {
      side: "buy",
      quantity: 1,
      price: 400,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    await expect(assetRow(page, "ABC").locator("[data-cost-weight]")).toHaveText("60.0%");
    await expect(assetRow(page, "Cash").locator("[data-cost-weight]")).toHaveText("40.0%");
    await expectIndicator(page, "#portfolio-indicators", "remaining-cost", money(1000));
  });

  test("asset dialog has no quantity or entry-price editors", async function ({ page, app }) {
    await createPortfolio(page, "Dialog");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-dialog #asset-quantity")).toHaveCount(0);
    await expect(page.locator("#asset-dialog #asset-entry-price")).toHaveCount(0);
    await expect(page.locator("#asset-dialog")).not.toContainText("Entry price");
    await expect(page.locator("#asset-dialog label").filter({ hasText: /^Quantity$/ })).toHaveCount(0);
  });
});
