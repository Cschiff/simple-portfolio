"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  allocationCard
} = require("./helpers");

test.describe("F7 allocation by type", function () {
  test("overview and detail type percentages follow market values and hide or empty without assets", async function ({
    page,
    app
  }) {
    await expect(page.locator("#overview-allocations")).toBeHidden();

    await createPortfolio(page, "Types");
    await expect(allocationCard(page, "#detail-allocations", "By type")).toContainText("No values yet");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 75
    });
    await addAsset(page, {
      name: "Fund",
      type: "Stocks",
      custom: true,
      value: 25
    });

    const detailType = allocationCard(page, "#detail-allocations", "By type");
    await expect(detailType).toContainText("Cash 75%");
    await expect(detailType).toContainText("Stocks 25%");

    await page.locator("#btn-back").click();
    await expect(page.locator("#overview-allocations")).toBeVisible();
    const overviewType = allocationCard(page, "#overview-allocations", "By type");
    await expect(overviewType).toContainText("Cash 75%");
    await expect(overviewType).toContainText("Stocks 25%");
  });
});
