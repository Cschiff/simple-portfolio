"use strict";

const {
  test,
  expect,
  STORAGE_KEY,
  LAST_GOOD_KEY,
  CORRUPT_KEY,
  readState,
  createPortfolio,
  addAsset,
  addOrder,
  closeHistory,
  reloadApp,
  seedStorage,
  seedLastGood,
  readStorageKey
} = require("./helpers");

test.describe("F16 localStorage", function () {
  test("mutations write finance-portfolios-v1; reload restores; corrupt JSON shows recovery", async function ({
    page,
    app
  }) {
    expect(await page.evaluate(function (key) {
      return localStorage.getItem(key);
    }, STORAGE_KEY)).toBeNull();

    await createPortfolio(page, "Persisted");
    await addAsset(page, {
      name: "ABC",
      type: "Stocks",
      custom: true,
      value: 200
    });
    await addOrder(page, "ABC", {
      side: "buy",
      quantity: 2,
      price: 100,
      date: "2026-01-01"
    });
    await expect(page.locator("#order-dialog")).toBeHidden();
    await closeHistory(page);

    const written = await readState(page);
    expect(written.version).toBe(1);
    expect(written.portfolios[0].name).toBe("Persisted");
    expect(written.portfolios[0].assets[0].name).toBe("ABC");
    expect(written.portfolios[0].assets[0].orders).toHaveLength(1);

    await reloadApp(page);
    await page.locator(".card").filter({ hasText: "Persisted" }).click();
    await expect(page.locator("#asset-table-body")).toContainText("ABC");
    await expect(page.locator("#portfolio-history-body")).toContainText("Buy");
    const restored = await readState(page);
    expect(restored.version).toBe(1);
    expect(restored.portfolios[0].assets[0].orders).toHaveLength(1);
    await expect(page.locator("#storage-recovery-banner")).toBeHidden();

    await seedStorage(page, "{not-json");
    await reloadApp(page);
    await expect(page.locator("#storage-recovery-banner")).toBeVisible();
    await expect(page.locator("#storage-recovery-message")).toContainText(/not valid JSON/i);
    await expect(page.locator("#overview-empty")).toBeVisible();
    await expect(page.locator(".card")).toHaveCount(0);
    expect(await readStorageKey(page, CORRUPT_KEY)).toBe("{not-json");
  });

  test("restore last-good recovers from corrupt primary", async function ({ page, app }) {
    const good = {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-good",
          name: "Last good",
          assets: [
            {
              id: "a-good",
              name: "Cash",
              platform: "Binance",
              type: "Cash",
              risk: "Low",
              value: 42,
              custom: true,
              orders: []
            }
          ]
        }
      ]
    };
    await seedLastGood(page, good);
    await seedStorage(page, "{not-json");
    await reloadApp(page);

    await expect(page.locator("#storage-recovery-banner")).toBeVisible();
    await expect(page.locator("#btn-recovery-restore")).toBeEnabled();
    await page.locator("#btn-recovery-restore").click();

    await expect(page.locator("#storage-recovery-banner")).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "Last good" })).toBeVisible();
    const restored = await readState(page);
    expect(restored.portfolios[0].name).toBe("Last good");
    expect(restored.portfolios[0].assets[0].value).toBe(42);
    expect(await readStorageKey(page, CORRUPT_KEY)).toBeNull();
  });

  test("failed setItem leaves previous document and alerts to Export", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Keep me");
    await addAsset(page, {
      name: "Cash",
      type: "Cash",
      custom: true,
      value: 10
    });
    await page.locator("#btn-back").click();

    const before = await readStorageKey(page, STORAGE_KEY);
    expect(before).toBeTruthy();

    await page.evaluate(function () {
      var original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "finance-portfolios-v1") {
          throw new DOMException("QuotaExceededError");
        }
        return original.call(this, key, value);
      };
    });

    await page.locator("#btn-add-portfolio").click();
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).toMatch(/Could not save portfolios|Export/i);

    const after = await readStorageKey(page, STORAGE_KEY);
    expect(after).toBe(before);
    const parsed = JSON.parse(after);
    expect(parsed.portfolios[0].name).toBe("Keep me");
  });

  test("storage event from another tab shows Reload / Keep editing banner", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Mine");
    await page.locator("#btn-back").click();
    await expect(page.locator("#storage-tab-banner")).toBeHidden();

    await page.evaluate(function (key) {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: key,
          newValue: '{"version":1,"portfolios":[]}',
          oldValue: localStorage.getItem(key),
          storageArea: localStorage
        })
      );
    }, STORAGE_KEY);

    await expect(page.locator("#storage-tab-banner")).toBeVisible();
    await expect(page.locator("#storage-tab-banner")).toContainText(/another tab/i);
    await page.locator("#btn-tab-keep").click();
    await expect(page.locator("#storage-tab-banner")).toBeHidden();
  });

  test("dropped orders on load are reported once", async function ({ page, app }) {
    await seedStorage(page, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p1",
          name: "With drops",
          assets: [
            {
              id: "a1",
              name: "ABC",
              platform: "Binance",
              type: "Stocks",
              risk: "Medium",
              value: 0,
              custom: true,
              orders: [
                {
                  id: "o-good",
                  side: "buy",
                  quantity: 1,
                  price: 10,
                  date: "2026-01-01",
                  fees: 0,
                  account: "",
                  notes: "",
                  createdAt: 1
                },
                {
                  id: "o-bad",
                  side: "hold",
                  quantity: 1,
                  price: 10,
                  date: "2026-01-02",
                  fees: 0,
                  account: "",
                  notes: "",
                  createdAt: 2
                }
              ]
            }
          ]
        }
      ]
    });
    await reloadApp(page);

    await expect(page.locator("#storage-load-banner")).toBeVisible();
    await expect(page.locator("#storage-load-message")).toContainText(/dropped/i);
    await expect(page.locator("#storage-load-message")).toContainText(/invalid side/i);
    await expect(page.locator(".card").filter({ hasText: "With drops" })).toBeVisible();

    await page.locator("#btn-load-dismiss").click();
    await expect(page.locator("#storage-load-banner")).toBeHidden();
  });
});
