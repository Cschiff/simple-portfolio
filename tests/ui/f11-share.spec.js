"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset
} = require("./helpers");

test.describe("F11 share", function () {
  test("share equals market value over portfolio total; zero total does not crash", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Shares");
    await addAsset(page, {
      name: "Zero",
      type: "Cash",
      custom: true,
      value: 0
    });
    await expect(page.locator("#portfolio-total")).toHaveText("$0.00");
    await expect(assetRow(page, "Zero").locator("td").nth(8)).toHaveText("—");
    await expect(page.locator("#asset-table-body")).not.toContainText("Infinity");

    await assetRow(page, "Zero").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-value").fill("300");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await addAsset(page, {
      name: "Rest",
      type: "Cash",
      custom: true,
      value: 100
    });
    await expect(assetRow(page, "Zero").locator("td").nth(8)).toHaveText("75.0%");
    await expect(assetRow(page, "Rest").locator("td").nth(8)).toHaveText("25.0%");
  });
});
