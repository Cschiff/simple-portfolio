"use strict";

const {
  test,
  expect,
  money,
  createPortfolio,
  addAsset,
  reloadApp,
  openPortfolio
} = require("./helpers");

test.describe("F1 portfolios", function () {
  test("create, rename, persist, delete, and empty overview CTA", async function ({ page, app }) {
    await expect(page.locator("#overview-empty")).toBeVisible();
    await expect(page.locator("#btn-add-portfolio-empty")).toBeVisible();

    await page.locator("#btn-add-portfolio-empty").click();
    await expect(page.locator("#view-detail")).toBeVisible();
    await expect(page.locator("#portfolio-name")).toHaveValue("Untitled portfolio");

    await page.locator("#btn-back").click();
    await expect(page.locator("#view-overview")).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Untitled portfolio" })).toBeVisible();
    await expect(page.locator("#overview-empty")).toBeHidden();

    await openPortfolio(page, "Untitled portfolio");
    await page.locator("#portfolio-name").fill("Retirement");
    await page.locator("#portfolio-name").press("Tab");
    await expect(page.locator("#portfolio-name")).toHaveValue("Retirement");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 250
    });

    await reloadApp(page);
    await expect(page.locator(".card").filter({ hasText: "Retirement" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Retirement" })).toContainText(money(250));

    await createPortfolio(page, "Brokerage");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 100
    });
    await page.locator("#btn-back").click();
    await expect(page.locator(".card")).toHaveCount(2);
    await expect(page.locator(".card").filter({ hasText: "Retirement" })).toContainText(money(250));
    await expect(page.locator(".card").filter({ hasText: "Brokerage" })).toContainText(money(100));

    await openPortfolio(page, "Brokerage");
    await page.locator("#btn-delete-portfolio").click();
    await expect.poll(function () {
      return app.dialogs.confirms.join(" ");
    }).toMatch(/Delete "Brokerage"/);
    await expect(page.locator("#view-overview")).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Brokerage" })).toHaveCount(0);
    await expect(page.locator(".card").filter({ hasText: "Retirement" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Retirement" })).toContainText("1 asset");

    await openPortfolio(page, "Retirement");
    await page.locator("#btn-delete-portfolio").click();
    await expect(page.locator("#overview-empty")).toBeVisible();
    await expect(page.locator("#btn-add-portfolio-empty")).toBeVisible();
  });
});
