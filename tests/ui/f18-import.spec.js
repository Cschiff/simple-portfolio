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

    await importJsonFile(page, validPath, { confirm: false });
    await expect(page.locator("#import-dialog")).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "Current" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Imported" })).toHaveCount(0);

    const invalidPath = path.join(test.info().outputDir, "f18-invalid.json");
    await writeTempJson(invalidPath, { version: 2, portfolios: [] });
    await importJsonFile(page, invalidPath, { preview: false });
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/Unsupported portfolio version 2|not a valid portfolio backup/i);
    await expect(page.locator("#import-dialog")).toBeHidden();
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

  test("diff popup surfaces dropped orders; confirm required; oversell blocks after preview", async function ({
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

    const dropsPath = path.join(test.info().outputDir, "f18-drops.json");
    await writeTempJson(dropsPath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-drop",
          name: "With drops",
          assets: [
            {
              id: "a-drop",
              name: "Droppable",
              platform: "Nexo",
              type: "Cash",
              risk: "Low",
              value: 100,
              custom: true,
              orders: [
                {
                  id: "o-good",
                  side: "buy",
                  quantity: 1,
                  price: 100,
                  date: "2026-01-15",
                  fees: 0
                },
                {
                  id: "o-bad-side",
                  side: "hold",
                  quantity: 2,
                  price: 50,
                  date: "2026-01-16",
                  fees: 0
                },
                {
                  id: "o-bad-qty",
                  side: "buy",
                  quantity: 0,
                  price: 10,
                  date: "2026-01-17",
                  fees: 0
                }
              ]
            }
          ]
        }
      ]
    });

    await importJsonFile(page, dropsPath, { confirm: "leave-open" });
    const dialog = page.locator("#import-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Orders that would be dropped");
    await expect(dialog.locator("[data-import-dropped-orders]")).toContainText("invalid side");
    await expect(dialog.locator("[data-import-dropped-orders]")).toContainText("invalid quantity");
    await expect(dialog).toContainText("Portfolios:");
    await expect(page.locator("#btn-import-confirm")).toBeEnabled();

    await page.locator("#btn-import-cancel").click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "Current" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "With drops" })).toHaveCount(0);

    await importJsonFile(page, dropsPath);
    await expect(page.locator(".card").filter({ hasText: "With drops" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Current" })).toHaveCount(0);
    const afterDrops = await readState(page);
    expect(afterDrops.portfolios[0].assets[0].orders).toHaveLength(1);
    expect(afterDrops.portfolios[0].assets[0].orders[0].id).toBe("o-good");

    const oversellPath = path.join(test.info().outputDir, "f18-oversell.json");
    await writeTempJson(oversellPath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-over",
          name: "Oversell book",
          assets: [
            {
              id: "a-over",
              name: "Over asset",
              platform: "Nexo",
              type: "Cash",
              risk: "Low",
              value: 0,
              custom: true,
              orders: [
                {
                  id: "o-buy",
                  side: "buy",
                  quantity: 1,
                  price: 10,
                  date: "2026-01-10",
                  fees: 0
                },
                {
                  id: "o-sell",
                  side: "sell",
                  quantity: 5,
                  price: 10,
                  date: "2026-01-11",
                  fees: 0
                }
              ]
            }
          ]
        }
      ]
    });

    await importJsonFile(page, oversellPath, { confirm: "leave-open" });
    await expect(dialog).toBeVisible();
    await expect(page.locator("#import-diff-block")).toBeVisible();
    await expect(page.locator("#import-diff-block")).toContainText(/Cannot replace|larger than the shares/i);
    await expect(page.locator("#btn-import-confirm")).toBeDisabled();
    await page.locator("#btn-import-cancel").click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "With drops" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Oversell book" })).toHaveCount(0);
    expect(app.dialogs.confirms.join(" ")).not.toMatch(/Replace all current portfolios/);
  });
});
