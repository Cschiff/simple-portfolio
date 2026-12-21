"use strict";

const {
  test,
  expect,
  assetRow,
  createPortfolio,
  addAsset,
  readState
} = require("./helpers");

test.describe("F5 confirm delete", function () {
  test("cancel keeps portfolio and asset; accept removes them", async function ({ page, app }) {
    await createPortfolio(page, "Keep me");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 80
    });

    app.dialogs.nextConfirm = "dismiss";
    await assetRow(page, "Cash").getByRole("button", { name: "Delete" }).click();
    await expect.poll(function () {
      return app.dialogs.confirms.length;
    }).toBeGreaterThan(0);
    expect(app.dialogs.confirms[0]).toMatch(/Delete "Cash"/);
    await expect(assetRow(page, "Cash")).toBeVisible();

    app.dialogs.nextConfirm = "dismiss";
    await page.locator("#btn-delete-portfolio").click();
    await expect.poll(function () {
      return app.dialogs.confirms.length;
    }).toBeGreaterThan(1);
    expect(app.dialogs.confirms[1]).toMatch(/Delete "Keep me"/);
    await expect(page.locator("#view-detail")).toBeVisible();
    await expect(assetRow(page, "Cash")).toBeVisible();

    let state = await readState(page);
    expect(state.portfolios).toHaveLength(1);
    expect(state.portfolios[0].assets).toHaveLength(1);

    await assetRow(page, "Cash").getByRole("button", { name: "Delete" }).click();
    await expect(assetRow(page, "Cash")).toHaveCount(0);
    state = await readState(page);
    expect(state.portfolios[0].assets).toHaveLength(0);

    await page.locator("#btn-delete-portfolio").click();
    await expect(page.locator("#overview-empty")).toBeVisible();
    state = await readState(page);
    expect(state.portfolios).toHaveLength(0);
  });
});
