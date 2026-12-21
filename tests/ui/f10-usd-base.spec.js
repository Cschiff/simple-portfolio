"use strict";

const path = require("node:path");
const {
  test,
  expect,
  money,
  writeTempJson,
  importJsonFile,
  readState,
  openPortfolio
} = require("./helpers");

test.describe("F10 USD base", function () {
  test("currency UI is a fixed USD label; EUR imports load without FX conversion", async function ({
    page,
    app
  }) {
    await expect(page.locator("#currency-label")).toHaveText("USD");
    await expect(page.locator("select#currency-label")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /currency/i })).toHaveCount(0);
    await expect(page.locator("option").filter({ hasText: "EUR" })).toHaveCount(0);
    await expect(page.locator("option").filter({ hasText: "GBP" })).toHaveCount(0);
    await expect(page.locator("#grand-total")).toHaveText(money(0));

    const backupPath = path.join(test.info().outputDir, "f10-eur.json");
    await writeTempJson(backupPath, {
      version: 1,
      currency: "EUR",
      portfolios: [
        {
          id: "p-eur",
          name: "Euro book",
          assets: [
            {
              id: "a-eur",
              name: "Cash",
              platform: "Nexo",
              type: "Cash",
              risk: "Low",
              value: 100
            }
          ]
        }
      ]
    });

    await importJsonFile(page, backupPath);
    await expect(page.locator("#view-overview")).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Euro book" })).toBeVisible();
    await expect(page.locator("#grand-total")).toHaveText(money(100));
    await expect(page.locator("#currency-label")).toHaveText("USD");

    const state = await readState(page);
    expect(state.currency).toBe("USD");
    expect(state.portfolios[0].assets[0].value).toBe(100);

    await openPortfolio(page, "Euro book");
    await expect(page.locator("#portfolio-total")).toHaveText(money(100));
    await expect(page.locator("#asset-table-body")).toContainText(money(100));
  });
});
