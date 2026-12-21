"use strict";

const {
  test,
  expect,
  signedMoney,
  assetRow,
  createPortfolio,
  addAsset,
  addFifoOrders
} = require("./helpers");

test.describe("F24 P/L from orders", function () {
  test("FIFO example at $130 spot shows unrealized +$50 and realized +$275 on overview and detail", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "FIFO P/L");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");

    const row = assetRow(page, "ABC");
    await expect(row.locator(".pnl-line").nth(0)).toHaveText("U " + signedMoney(50));
    await expect(row.locator(".pnl-line").nth(1)).toHaveText("R " + signedMoney(275));
    await expect(page.locator("#detail-pnl")).toContainText("Unrealized " + signedMoney(50));
    await expect(page.locator("#detail-pnl")).toContainText("Realized " + signedMoney(275));
    await expect(page.locator('#portfolio-indicators [data-indicator="unrealized-pnl"]')).toContainText(
      signedMoney(50)
    );
    await expect(page.locator('#portfolio-indicators [data-indicator="realized-pnl"]')).toContainText(
      signedMoney(275)
    );

    await page.locator("#btn-back").click();
    await expect(page.locator("#view-overview")).toBeVisible();
    await expect(page.locator("#pnl-summary")).toContainText("Unrealized " + signedMoney(50));
    await expect(page.locator("#pnl-summary")).toContainText("Realized " + signedMoney(275));
  });

  test("custom value change updates unrealized P/L", async function ({ page, app }) {
    await createPortfolio(page, "Custom spot");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 650
    });
    await addFifoOrders(page, "ABC");

    await expect(assetRow(page, "ABC").locator(".pnl-line").nth(0)).toHaveText(
      "U " + signedMoney(50)
    );

    await assetRow(page, "ABC").locator("[data-edit-value]").click();
    const input = page.locator("[data-inline-value]");
    await expect(input).toBeVisible();
    await input.fill("700");
    await input.press("Enter");

    await expect(assetRow(page, "ABC").locator(".pnl-line").nth(0)).toHaveText(
      "U " + signedMoney(100)
    );
    await expect(assetRow(page, "ABC").locator(".pnl-line").nth(1)).toHaveText(
      "R " + signedMoney(275)
    );
    await expect(page.locator("#detail-pnl")).toContainText("Unrealized " + signedMoney(100));
    await expect(page.locator("#detail-pnl")).toContainText("Realized " + signedMoney(275));

    await page.locator("#btn-back").click();
    await expect(page.locator("#pnl-summary")).toContainText("Unrealized " + signedMoney(100));
    await expect(page.locator("#pnl-summary")).toContainText("Realized " + signedMoney(275));
  });
});
