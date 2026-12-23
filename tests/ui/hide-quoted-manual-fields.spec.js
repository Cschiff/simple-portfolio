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

async function expectQuotedFields(page) {
  await expect(page.locator("#asset-quantity")).toBeVisible();
  await expect(page.locator("#manual-price-fields")).toBeHidden();
  await expect(page.locator("#asset-price")).toBeHidden();
  await expect(page.locator("#asset-value")).toBeHidden();
  await expect(page.locator("#asset-price-url")).toBeHidden();
  await expect(page.locator("#price-api-fields")).toBeVisible();
}

async function expectCustomFields(page) {
  await expect(page.locator("#asset-quantity")).toBeVisible();
  await expect(page.locator("#manual-price-fields")).toBeVisible();
  await expect(page.locator("#asset-price")).toBeVisible();
  await expect(page.locator("#asset-value")).toBeVisible();
  await expect(page.locator("#asset-price-url")).toBeVisible();
  await expect(page.locator("#price-api-fields")).toBeHidden();
}

test.describe("quoted vs custom asset form fields", function () {
  test("quoted add form asks for quantity and hides Price, Value, and price link; Custom shows them", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Fields");
    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-type")).toHaveValue("Stocks");
    await expect(page.locator("#asset-custom")).not.toBeChecked();
    await expectQuotedFields(page);

    await page.locator("#asset-custom").setChecked(true);
    await expectCustomFields(page);
    await page.locator("#asset-quantity").fill("2");
    await page.locator("#asset-price").fill("40");
    await page.locator("#asset-value").fill("80");
    await page.locator("#asset-price-url").fill("https://example.com/manual");
    await expect(page.locator("#asset-price")).toHaveValue("40");
    await expect(page.locator("#asset-value")).toHaveValue("80");
    await expect(page.locator("#asset-price-url")).toHaveValue("https://example.com/manual");

    await page.locator("#asset-custom").setChecked(false);
    await expectQuotedFields(page);

    await page.locator("#asset-type").selectOption("Cash");
    await expect(page.locator("#asset-custom")).toBeChecked();
    await expectCustomFields(page);

    await page.locator("#btn-asset-cancel").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await page.locator("#btn-add-asset").click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-type")).toHaveValue("Stocks");
    await expectQuotedFields(page);
    await page.locator("#btn-asset-cancel").click();
  });

  test("quoted save stores quantity and ignores hidden Price, Value, and price link", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Quoted save");
    await page.locator("#btn-add-asset").click();
    await page.locator("#asset-name").fill("Apple");
    await page.locator("#asset-platform").selectOption("Interactive Brokers");
    await expect(page.locator("#asset-type")).toHaveValue("Stocks");
    await expectQuotedFields(page);
    await page.locator("#asset-quantity").fill("5");
    await page.locator("#asset-ticker").fill("AAPL");
    await page.locator("#asset-form button[type='submit']").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    let state = await readState(page);
    expect(state.portfolios[0].assets[0].custom).toBe(false);
    expect(state.portfolios[0].assets[0].quantity).toBe(5);
    expect(state.portfolios[0].assets[0].value).toBe(0);
    expect(state.portfolios[0].assets[0].priceUrl).toBe("");
    await expect(assetRow(page, "Apple").locator("[data-edit-value]")).toHaveText(money(0));

    await addAsset(page, {
      name: "House",
      platform: "Nexo",
      type: "Real Estate",
      custom: true,
      quantity: 1,
      price: 500000,
      value: 500000,
      priceUrl: "https://example.com/house"
    });
    state = await readState(page);
    const house = state.portfolios[0].assets.find(function (asset) {
      return asset.name === "House";
    });
    expect(house.custom).toBe(true);
    expect(house.quantity).toBe(1);
    expect(house.value).toBe(500000);
    expect(house.priceUrl).toBe("https://example.com/house");
    await expect(assetRow(page, "House").locator("a.price-link")).toHaveAttribute(
      "href",
      "https://example.com/house"
    );
  });

  test("edit form uses the same quantity, Price, Value, and price link visibility", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Edit fields");
    await addAsset(page, {
      name: "Bitcoin",
      type: "Crypto",
      custom: false,
      provider: "coingecko",
      ticker: "bitcoin",
      quantity: 2
    });
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 80
    });

    await assetRow(page, "Bitcoin").getByRole("button", { name: "Edit" }).click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-dialog-title")).toHaveText("Edit asset");
    await expect(page.locator("#asset-custom")).not.toBeChecked();
    await expect(page.locator("#asset-quantity")).toHaveValue("2");
    await expectQuotedFields(page);
    await page.locator("#asset-custom").setChecked(true);
    await expectCustomFields(page);
    await page.locator("#asset-custom").setChecked(false);
    await expectQuotedFields(page);
    await page.locator("#btn-asset-cancel").click();
    await expect(page.locator("#asset-dialog")).toBeHidden();

    await assetRow(page, "Cash").getByRole("button", { name: "Edit" }).click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-custom")).toBeChecked();
    await expectCustomFields(page);
    await expect(page.locator("#asset-value")).toHaveValue("80");
    await page.locator("#asset-custom").setChecked(false);
    await expectQuotedFields(page);
    await page.locator("#btn-asset-cancel").click();
  });
});
