"use strict";

const {
  test,
  expect,
  createPortfolio,
  addAsset,
  openHistory
} = require("./helpers");

async function expectOnScreen(page, locator) {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box).toBeTruthy();
  expect(viewport).toBeTruthy();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
}

async function exerciseViewport(page, width, height) {
  await page.setViewportSize({ width: width, height: height });
  await expect(page.locator("#view-overview")).toBeVisible();
  await expect(page.locator("#btn-add-portfolio")).toBeVisible();
  await page.locator(".card").filter({ hasText: "Responsive" }).click();
  await expect(page.locator("#view-detail")).toBeVisible();
  await expect(page.locator(".table-wrap").first()).toBeVisible();
  const overflow = await page.locator(".table-wrap").first().evaluate(function (el) {
    return getComputedStyle(el).overflowX;
  });
  expect(overflow).toBe("auto");

  await page.locator("#btn-add-asset").click();
  await expect(page.locator("#asset-dialog")).toBeVisible();
  await expectOnScreen(page, page.locator("#asset-dialog"));
  await page.locator("#btn-asset-cancel").click();

  await openHistory(page, "Cash");
  await page.locator("#btn-history-add-order").click();
  await expect(page.locator("#order-dialog")).toBeVisible();
  await expectOnScreen(page, page.locator("#order-dialog"));
  await page.locator("#btn-order-cancel").click();
  await page.locator("#btn-history-close").click();
  await page.locator("#btn-back").click();
  await expect(page.locator("#view-overview")).toBeVisible();
}

test.describe("F34 responsive", function () {
  test("narrow and desktop viewports keep overview, detail, table wrap, and dialogs usable", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Responsive");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 25
    });
    await page.locator("#btn-back").click();

    await exerciseViewport(page, 375, 812);
    await exerciseViewport(page, 1280, 800);
  });
});
