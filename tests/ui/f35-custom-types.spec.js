"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  allocationCard,
  reloadApp,
  exportState,
  importJsonFile,
  writeTempJson,
  readState,
  openPortfolio,
  assetRow
} = require("./helpers");
const path = require("node:path");

test.describe("F35 custom types", function () {
  test("added type survives reload and export/import, appears in allocations, and follows refresh rules", async function ({
    page,
    app
  }) {
    const quoteBodies = [];
    page.on("request", function (req) {
      if (req.url().indexOf("/api/quotes") !== -1 && req.method() === "POST") {
        quoteBodies.push(req.postDataJSON());
      }
    });

    await createPortfolio(page, "Types");
    await page.locator("#btn-add-asset").click();
    await page.locator("#btn-add-type").click();
    await page.locator("#new-type-name").fill("Commodities");
    await page.locator("#btn-save-type").click();
    await expect(page.locator("#asset-type")).toHaveValue("Commodities");
    await expect(page.locator("#asset-custom")).toBeChecked();
    await page.locator("#asset-name").fill("Gold bar");
    await page.locator("#asset-platform").selectOption("Nexo");
    await page.locator("#asset-value").fill("90");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(assetRow(page, "Gold bar")).toContainText("Commodities");
    await expect(allocationCard(page, "#detail-allocations", "By type")).toContainText("Commodities 100%");

    await page.locator("#btn-refresh-prices").click();
    await expect(page.locator("#price-status")).toContainText("Add a price source");
    expect(quoteBodies).toEqual([]);

    await reloadApp(page);
    await openPortfolio(page, "Types");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-type option").filter({ hasText: "Commodities" })).toHaveCount(1);
    await page.locator("#btn-asset-cancel").click();

    const exported = await exportState(page);
    expect(exported.body.assetTypes).toEqual(expect.arrayContaining(["Commodities"]));
    const exportCopy = path.join(test.info().outputDir, "f35-export.json");
    await writeTempJson(exportCopy, exported.body);

    await addAsset(page, {
      name: "Temp",
      type: "Cash",
      custom: true,
      value: 1
    });
    await page.locator("#btn-back").click();
    await importJsonFile(page, exportCopy);
    await openPortfolio(page, "Types");
    await expect(assetRow(page, "Gold bar")).toBeVisible();
    await expect(assetRow(page, "Temp")).toHaveCount(0);
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-type option").filter({ hasText: "Commodities" })).toHaveCount(1);
    await page.locator("#btn-asset-cancel").click();

    await assetRow(page, "Gold bar").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-custom").setChecked(false);
    await page.locator("#asset-provider").selectOption("finnhub");
    await page.locator("#asset-ticker").fill("GLD");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await page.locator("#btn-refresh-prices").click();
    await expect.poll(function () {
      return quoteBodies.length;
    }).toBeGreaterThan(0);
    const tickers = (quoteBodies[quoteBodies.length - 1].quotes || []).map(function (item) {
      return item.ticker;
    });
    expect(tickers).toEqual(["GLD"]);

    const state = await readState(page);
    expect(state.assetTypes).toEqual(expect.arrayContaining(["Commodities"]));
  });
});
