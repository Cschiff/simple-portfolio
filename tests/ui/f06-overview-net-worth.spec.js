"use strict";

const {
  test,
  expect,
  money,
  signedMoney,
  createPortfolio,
  addAsset,
  addFifoOrders
} = require("./helpers");

test.describe("F6 overview net worth", function () {
  test("grand total sums market values; empty overview; P/L appears when orders exist", async function ({
    page,
    app
  }) {
    await expect(page.locator("#overview-empty")).toBeVisible();
    await expect(page.locator("#grand-total")).toHaveText(money(0));

    await createPortfolio(page, "Alpha");
    await addAsset(page, {
      name: "Cash A",
      type: "Cash",
      custom: true,
      value: 120
    });
    await page.locator("#btn-back").click();

    await createPortfolio(page, "Beta");
    await addAsset(page, {
      name: "Cash B",
      type: "Cash",
      custom: true,
      value: 80
    });
    await page.locator("#btn-back").click();
    await expect(page.locator("#grand-total")).toHaveText(money(200));
    await expect(page.locator("#pnl-summary")).toHaveText("");

    await page.locator(".card").filter({ hasText: "Alpha" }).click();
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");
    await page.locator("#btn-back").click();
    await expect(page.locator("#grand-total")).toHaveText(money(850));
    await expect(page.locator("#pnl-summary")).toContainText("Unrealized " + signedMoney(50));
    await expect(page.locator("#pnl-summary")).toContainText("Realized " + signedMoney(275));
  });
});
