"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset,
  allocationCard
} = require("./helpers");

const DEFAULT_TYPES = ["Cash", "Stocks", "Bonds", "Crypto", "Real Estate", "Other"];

test.describe("F3 type and risk", function () {
  test("type options, default Medium risk, and allocation updates after type or risk change", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Allocation inputs");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    for (const type of DEFAULT_TYPES) {
      await expect(page.locator("#asset-type option").filter({ hasText: type })).toHaveCount(1);
    }
    await expect(page.locator("#asset-risk")).toHaveValue("Medium");
    await page.locator("#btn-asset-cancel").click();

    await addAsset(page, {
      name: "Fund",
      type: "Stocks",
      custom: true,
      value: 400
    });
    await expect(assetRow(page, "Fund")).toContainText("Stocks");
    await expect(assetRow(page, "Fund")).toContainText("Medium");
    await expect(allocationCard(page, "#detail-allocations", "By type")).toContainText("Stocks 100%");
    await expect(allocationCard(page, "#detail-allocations", "By risk")).toContainText("Medium 100%");

    await assetRow(page, "Fund").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-type").selectOption("Crypto");
    await page.locator("#asset-risk").selectOption("High");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await expect(assetRow(page, "Fund")).toContainText("Crypto");
    await expect(assetRow(page, "Fund")).toContainText("High");
    await expect(allocationCard(page, "#detail-allocations", "By type")).toContainText("Crypto 100%");
    await expect(allocationCard(page, "#detail-allocations", "By risk")).toContainText("High 100%");
    await expect(allocationCard(page, "#detail-allocations", "By type")).not.toContainText("Stocks");
  });
});
