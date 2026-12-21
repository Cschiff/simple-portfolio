"use strict";

const path = require("node:path");
const {
  test,
  expect,
  createPortfolio,
  addAsset,
  writeTempJson,
  importJsonFile,
  readState,
  openPortfolio
} = require("./helpers");

test.describe("F18 import", function () {
  test("valid backup replaces state; invalid file and cancel leave state; old backup migrates", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Current");
    await addAsset(page, {
      name: "Keep",
      type: "Cash",
      custom: true,
      value: 10
    });
    await page.locator("#btn-back").click();

    const validPath = path.join(test.info().outputDir, "f18-valid.json");
    await writeTempJson(validPath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-new",
          name: "Imported",
          assets: [
            {
              id: "a-new",
              name: "Incoming",
              platform: "Nexo",
              type: "Cash",
              risk: "Low",
              value: 55,
              custom: true,
              orders: []
            }
          ]
        }
      ]
    });

    app.dialogs.nextConfirm = "dismiss";
    await importJsonFile(page, validPath);
    await expect.poll(function () {
      return app.dialogs.confirms.join(" ");
    }).toMatch(/Replace all current portfolios/);
    await expect(page.locator(".card").filter({ hasText: "Current" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Imported" })).toHaveCount(0);

    const invalidPath = path.join(test.info().outputDir, "f18-invalid.json");
    await writeTempJson(invalidPath, { version: 2, portfolios: [] });
    await importJsonFile(page, invalidPath);
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/not a valid portfolio backup/i);
    await expect(page.locator(".card").filter({ hasText: "Current" })).toBeVisible();

    await importJsonFile(page, validPath);
    await expect(page.locator(".card").filter({ hasText: "Imported" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Current" })).toHaveCount(0);

    const oldPath = path.join(test.info().outputDir, "f18-old.json");
    await writeTempJson(oldPath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-old",
          name: "Legacy",
          assets: [
            {
              id: "a-old",
              name: "Old cash",
              platform: "Nexo",
              type: "Cash",
              risk: "Low",
              value: 800,
              quantity: 2,
              entryPrice: 400
            }
          ]
        }
      ]
    });
    await importJsonFile(page, oldPath);
    await openPortfolio(page, "Legacy");
    const state = await readState(page);
    expect(state.portfolios[0].assets[0].orders).toHaveLength(1);
    expect(state.portfolios[0].assets[0].orders[0].side).toBe("buy");
    expect(state.portfolios[0].assets[0].orders[0].quantity).toBe(2);
    expect(state.portfolios[0].assets[0].orders[0].price).toBe(400);
    await expect(page.locator("#portfolio-history-body")).toContainText("Migrated from previous holding");
  });
});
