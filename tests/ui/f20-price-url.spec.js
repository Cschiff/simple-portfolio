"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset,
  readState
} = require("./helpers");

test.describe("F20 price URL", function () {
  test("empty URL is allowed; https saves and shows Price; invalid URL blocks save", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Links");
    await addAsset(page, {
      name: "No link",
      type: "Cash",
      custom: true,
      value: 10
    });
    await expect(assetRow(page, "No link").locator("a.price-link")).toHaveCount(0);

    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Linked");
    await page.locator("#asset-platform").selectOption("Nexo");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("20");
    await page.locator("#asset-price-url").fill("https://example.com/price");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();
    const link = assetRow(page, "Linked").locator("a.price-link");
    await expect(link).toHaveText("Price");
    await expect(link).toHaveAttribute("href", "https://example.com/price");

    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Bad link");
    await page.locator("#asset-platform").selectOption("Nexo");
    await page.locator("#asset-type").selectOption("Cash");
    await page.locator("#asset-value").fill("5");
    await page.locator("#asset-price-url").fill("ftp://example.com/price");
    await page.locator("#asset-form button[type='submit']").click();
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/valid http or https price link/i);
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(assetRow(page, "Bad link")).toHaveCount(0);

    const state = await readState(page);
    expect(state.portfolios[0].assets.map(function (asset) {
      return asset.name;
    })).toEqual(["No link", "Linked"]);
    expect(state.portfolios[0].assets[1].priceUrl).toBe("https://example.com/price");
  });
});
