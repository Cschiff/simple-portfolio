"use strict";

const {
  test,
  expect,
  money,
  createPortfolio,
  addAsset,
  addFifoOrders,
  openPortfolio
} = require("./helpers");

test.describe("F9 detail table", function () {
  test("open from overview, show totals and columns, then return", async function ({ page, app }) {
    await createPortfolio(page, "Detail");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");
    await page.locator("#btn-back").click();

    await openPortfolio(page, "Detail");
    await expect(page.locator("#portfolio-name")).toHaveValue("Detail");
    await expect(page.locator("#portfolio-total")).toHaveText(money(650));
    await expect(page.locator("#detail-pnl")).toContainText("Unrealized");
    await expect(page.locator("#detail-allocations")).toBeVisible();

    const headers = page.locator("#view-detail .asset-table").first().locator("th");
    await expect(headers).toContainText([
      "Name",
      "Platform",
      "Type",
      "Risk",
      "Price",
      "Value",
      "P/L",
      "Cost weight",
      "Share",
      "Actions"
    ]);

    await page.locator("#btn-back").click();
    await expect(page.locator("#view-overview")).toBeVisible();
    await expect(page.locator("#view-detail")).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "Detail" })).toBeVisible();
  });
});
