"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset,
  refreshPrices,
  readState
} = require("./helpers");

test.describe("F21 provider and ticker", function () {
  test("listed assets set source and ticker; type defaults; changing ticker clears lastQuote", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Listed");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await page.locator("#asset-type").selectOption("Crypto");
    await expect(page.locator("#asset-custom")).not.toBeChecked();
    await expect(page.locator("#asset-provider")).toHaveValue("coingecko");
    await page.locator("#asset-type").selectOption("Stocks");
    await expect(page.locator("#asset-custom")).not.toBeChecked();
    await expect(page.locator("#asset-provider")).toHaveValue("finnhub");
    await page.locator("#btn-asset-cancel").click();

    app.setQuotePrice("AAPL", 190);
    await addAsset(page, {
      name: "Apple",
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "AAPL",
      value: 0
    });
    await addAsset(page, {
      name: "Bitcoin",
      type: "Crypto",
      custom: false,
      provider: "coingecko",
      ticker: "bitcoin",
      value: 0
    });

    let state = await readState(page);
    expect(state.portfolios[0].assets[0].provider).toBe("finnhub");
    expect(state.portfolios[0].assets[0].ticker).toBe("AAPL");
    expect(state.portfolios[0].assets[1].provider).toBe("coingecko");
    expect(state.portfolios[0].assets[1].ticker).toBe("bitcoin");

    await refreshPrices(page);
    state = await readState(page);
    expect(state.portfolios[0].assets[0].lastQuote.price).toBe(190);
    await expect(assetRow(page, "Apple").locator("td").nth(4)).toContainText("$190.00");

    await assetRow(page, "Apple").getByRole("button", { name: "Edit" }).click();
    await page.locator("#asset-ticker").fill("MSFT");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    state = await readState(page);
    const apple = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "Apple";
    });
    expect(apple.ticker).toBe("MSFT");
    expect(apple.lastQuote).toBeNull();
    await expect(assetRow(page, "Apple").locator("td").nth(4)).toHaveText("—");
  });
});
