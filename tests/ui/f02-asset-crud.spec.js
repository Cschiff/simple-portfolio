"use strict";

const {
  test,
  expect,
  money,
  assetRow,
  createPortfolio,
  addAsset,
  readState
} = require("./helpers");

test.describe("F2 asset CRUD", function () {
  test("add, edit, and delete assets; same name on two platforms stays two rows; quantity is on the add form", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Assets");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-dialog #asset-quantity")).toBeVisible();
    await expect(page.locator("#asset-dialog")).toContainText("Quantity");
    await expect(page.locator("#asset-dialog #asset-entry-price")).toHaveCount(0);
    await page.locator("#btn-asset-cancel").click();

    await addAsset(page, {
      name: "Emergency",
      platform: "Nexo",
      type: "Cash",
      custom: true,
      value: 0
    });
    await expect(assetRow(page, "Emergency").locator("td").nth(5)).toHaveText(money(0));

    await addAsset(page, {
      name: "BTC",
      platform: "Binance",
      type: "Cash",
      custom: true,
      value: 200
    });
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await page.locator("#asset-name").fill("BTC");
    await page.locator("#asset-platform").selectOption("Nexo");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("50");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(page.locator("#asset-table-body tr")).toHaveCount(3);
    await expect(page.locator("#asset-table-body tr").filter({ hasText: "BTC" })).toHaveCount(2);

    await assetRow(page, "Emergency").getByRole("button", { name: "Edit" }).click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await page.locator("#asset-name").fill("Reserve");
    await page.locator("#asset-value").fill("75");
    await page.locator("#asset-risk").selectOption("Low");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    await expect(assetRow(page, "Reserve")).toBeVisible();
    await expect(assetRow(page, "Reserve")).toContainText("Low");
    await expect(assetRow(page, "Reserve").locator("[data-edit-value]")).toHaveText(money(75));
    await expect(assetRow(page, "Emergency")).toHaveCount(0);

    await assetRow(page, "Reserve").getByRole("button", { name: "Delete" }).click();
    await expect(assetRow(page, "Reserve")).toHaveCount(0);

    const state = await readState(page);
    expect(state.portfolios[0].assets.map(function (asset) {
      return asset.platform;
    }).sort()).toEqual(["Binance", "Nexo"]);
    expect(state.portfolios[0].assets.every(function (asset) {
      return asset.name === "BTC";
    })).toBe(true);
  });
});
