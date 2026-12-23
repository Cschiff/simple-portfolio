"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset
} = require("./helpers");

test.describe("F13 platform required", function () {
  test("asset save requires a platform and the table shows it", async function ({ page, app }) {
    await createPortfolio(page, "Platforms");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-platform")).toHaveValue("");
    await page.locator("#asset-name").fill("No platform");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("10");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-table-body tr")).toHaveCount(0);
    await page.locator("#btn-asset-cancel").click();

    await addAsset(page, {
      name: "Saved",
      platform: "Nexo",
      type: "Cash",
      custom: true,
      value: 10
    });
    await expect(assetRow(page, "Saved").locator("td").nth(1)).toHaveText("Nexo");
  });
});
