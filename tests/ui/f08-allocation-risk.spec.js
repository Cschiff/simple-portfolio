"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  allocationCard,
  assetRow
} = require("./helpers");

test.describe("F8 allocation by risk", function () {
  test("overview and detail risk percentages follow market values; overview cards show a mini risk bar", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Risks");
    await expect(allocationCard(page, "#detail-allocations", "By risk")).toContainText("No values yet");

    await addAsset(page, {
      name: "Safe",
      type: "Cash",
      custom: true,
      value: 60
    });
    await assetRow(page, "Safe").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-risk").selectOption("Low");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await addAsset(page, {
      name: "Hot",
      type: "Cash",
      custom: true,
      value: 40
    });
    await assetRow(page, "Hot").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-risk").selectOption("High");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    const detailRisk = allocationCard(page, "#detail-allocations", "By risk");
    await expect(detailRisk).toContainText("Low 60%");
    await expect(detailRisk).toContainText("High 40%");

    await page.locator("#btn-back").click();
    const overviewRisk = allocationCard(page, "#overview-allocations", "By risk");
    await expect(overviewRisk).toContainText("Low 60%");
    await expect(overviewRisk).toContainText("High 40%");

    const card = page.locator(".card").filter({ hasText: "Risks" });
    await expect(card.locator(".mini-bars .bar")).toHaveCount(2);
    await expect(card.locator(".mini-bars .bar").nth(1).locator("span")).toHaveCount(2);
  });
});
