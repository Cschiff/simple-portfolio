"use strict";

const path = require("node:path");
const {
  test,
  expect,
  createPortfolio,
  addAsset,
  allocationCard,
  writeTempJson,
  importJsonFile,
  openPortfolio
} = require("./helpers");

test.describe("F15 allocation by platform", function () {
  test("overview and detail show By platform; empty platform labels Unspecified", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Venues");
    await addAsset(page, {
      name: "Binance cash",
      platform: "Binance",
      type: "Cash",
      custom: true,
      value: 70
    });
    await addAsset(page, {
      name: "Nexo cash",
      platform: "Nexo",
      type: "Cash",
      custom: true,
      value: 30
    });
    const detailPlatform = allocationCard(page, "#detail-allocations", "By platform");
    await expect(detailPlatform).toContainText("Binance 70%");
    await expect(detailPlatform).toContainText("Nexo 30%");

    await page.locator("#btn-back").click();
    const overviewPlatform = allocationCard(page, "#overview-allocations", "By platform");
    await expect(overviewPlatform).toContainText("Binance 70%");
    await expect(overviewPlatform).toContainText("Nexo 30%");

    const backupPath = path.join(test.info().outputDir, "f15-unspecified.json");
    await writeTempJson(backupPath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-unspec",
          name: "Blank platform",
          assets: [
            {
              id: "a-unspec",
              name: "Loose cash",
              platform: "",
              type: "Cash",
              risk: "Low",
              value: 40,
              orders: []
            }
          ]
        }
      ]
    });
    await importJsonFile(page, backupPath);
    await expect(page.locator(".card").filter({ hasText: "Blank platform" })).toBeVisible();
    await expect(allocationCard(page, "#overview-allocations", "By platform")).toContainText(
      "Unspecified 100%"
    );
    await openPortfolio(page, "Blank platform");
    await expect(allocationCard(page, "#detail-allocations", "By platform")).toContainText(
      "Unspecified 100%"
    );
  });
});
