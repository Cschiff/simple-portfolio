"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  reloadApp,
  seedStorage,
  openPortfolio
} = require("./helpers");

test.describe("F14 platform list", function () {
  test("default platforms, add persists across reload, asset platforms merge on load", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Platform list");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-platform option").filter({ hasText: "Binance" })).toHaveCount(1);
    await expect(page.locator("#asset-platform option").filter({ hasText: "Nexo" })).toHaveCount(1);
    await expect(page.locator("#asset-platform option").filter({ hasText: "Interactive Brokers" })).toHaveCount(1);

    await page.locator("#btn-add-platform").click();
    await page.locator("#new-platform-name").fill("Kraken");
    await page.locator("#btn-save-platform").click();
    await expect(page.locator("#asset-platform")).toHaveValue("Kraken");
    await page.locator("#btn-asset-cancel").click();

    await reloadApp(page);
    await openPortfolio(page, "Platform list");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-platform option").filter({ hasText: "Kraken" })).toHaveCount(1);
    await page.locator("#btn-asset-cancel").click();

    await addAsset(page, {
      name: "Held",
      platform: "Kraken",
      type: "Cash",
      custom: true,
      value: 5
    });

    await seedStorage(page, {
      version: 1,
      currency: "USD",
      platforms: ["Binance", "Nexo", "Interactive Brokers"],
      portfolios: [
        {
          id: "p-merge",
          name: "Merged",
          assets: [
            {
              id: "a-merge",
              name: "Alt",
              platform: "Coinbase",
              type: "Cash",
              risk: "Low",
              value: 20,
              orders: []
            }
          ]
        }
      ]
    });
    await reloadApp(page);
    await openPortfolio(page, "Merged");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-platform option").filter({ hasText: "Coinbase" })).toHaveCount(1);
    await expect(page.locator("#asset-platform option").filter({ hasText: "Binance" })).toHaveCount(1);
  });
});
