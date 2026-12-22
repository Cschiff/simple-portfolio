"use strict";

const path = require("node:path");
const {
  test,
  expect,
  STORAGE_KEY,
  LAST_GOOD_KEY,
  CORRUPT_KEY,
  money,
  readState,
  assetRow,
  createPortfolio,
  addAsset,
  reloadApp,
  writeTempJson,
  importJsonFile,
  exportState,
  openPortfolio,
  seedStorage,
  seedLastGood,
  readStorageKey,
  preparePage,
  FROZEN_CLOCK,
  stubBackend,
  attachDialogs
} = require("./helpers");

function lastGoodDoc() {
  return {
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
}

function oversellDoc() {
  return {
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
                fees: 0,
                account: "",
                notes: "",
                createdAt: 1
              },
              {
                id: "o-sell",
                side: "sell",
                quantity: 5,
                price: 10,
                date: "2026-01-11",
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
  };
}

function duplicateAssetBackup() {
  return {
    version: 1,
    currency: "USD",
    portfolios: [
      {
        id: "p-dup",
        name: "Dup book",
        assets: [
          {
            id: "dup",
            name: "One",
            platform: "Binance",
            type: "Stocks",
            risk: "Medium",
            value: 10,
            custom: true,
            orders: [
              {
                id: "o-one",
                side: "buy",
                quantity: 1,
                price: 10,
                date: "2026-01-01",
                fees: 0,
                account: "Binance",
                notes: "",
                createdAt: 1
              }
            ]
          },
          {
            id: "dup",
            name: "Two",
            platform: "Binance",
            type: "Stocks",
            risk: "Medium",
            value: 99,
            custom: true,
            orders: [
              {
                id: "o-two",
                side: "buy",
                quantity: 9,
                price: 11,
                date: "2026-01-02",
                fees: 0,
                account: "Binance",
                notes: "",
                createdAt: 2
              }
            ]
          }
        ]
      }
    ]
  };
}

test.describe("confirmed bug regressions", function () {
  test("Bug 1: save during corrupt-load recovery must not overwrite last-good", async function ({
    page,
    app
  }) {
    const good = lastGoodDoc();
    await seedLastGood(page, good);
    await seedStorage(page, "{not-json");
    await reloadApp(page);

    await expect(page.locator("#storage-recovery-banner")).toBeVisible();
    await expect(page.locator("#btn-recovery-restore")).toBeEnabled();

    await page.locator("#btn-add-portfolio").click();

    const lastGoodRaw = await readStorageKey(page, LAST_GOOD_KEY);
    expect(lastGoodRaw).toBeTruthy();
    const parsedLastGood = JSON.parse(lastGoodRaw);
    expect(parsedLastGood.portfolios[0].name).toBe("Last good");
    expect(parsedLastGood.portfolios[0].assets[0].value).toBe(42);

    await page.locator("#btn-recovery-restore").click();
    await expect.poll(function () {
      return app.dialogs.alerts.join(" ");
    }).not.toMatch(/last-good snapshot is not valid JSON/i);
    await expect(page.locator(".card").filter({ hasText: "Last good" })).toBeVisible();
    const restored = await readState(page);
    expect(restored.portfolios[0].name).toBe("Last good");
  });

  test("Bug 2: duplicate asset ids must not share results or History/Edit/Delete targets", async function ({
    page,
    app
  }) {
    const filePath = path.join(test.info().outputDir, "bug2-duplicate-ids.json");
    await writeTempJson(filePath, duplicateAssetBackup());

    await importJsonFile(page, filePath, { confirm: "leave-open" });
    const dialog = page.locator("#import-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Duplicate asset ids/i);

    const confirm = page.locator("#btn-import-confirm");
    if (await confirm.isDisabled()) {
      await page.locator("#btn-import-cancel").click();
      await expect(dialog).toBeHidden();
      return;
    }

    const previewText = await dialog.innerText();
    await confirm.click();
    await expect(dialog).toBeHidden();

    await openPortfolio(page, "Dup book");
    const one = assetRow(page, "One");
    const two = assetRow(page, "Two");
    await expect(one).toBeVisible();
    await expect(two).toBeVisible();
    await expect(one).toContainText("Avg buy " + money(10));
    await expect(two).toContainText("Avg buy " + money(11));
    await expect(one).not.toContainText("Avg buy " + money(11));

    await two.getByRole("button", { name: "History" }).click();
    await expect(page.locator("#history-dialog")).toBeVisible();
    await expect(page.locator("#history-dialog-title")).toHaveText("History · Two");
    await page.locator("#btn-history-close").click();
    expect(previewText).toMatch(/Assets:\s*0\s*→\s*2/);

    await two.getByRole("button", { name: "Edit" }).click();
    await expect(page.locator("#asset-dialog")).toBeVisible();
    await expect(page.locator("#asset-name")).toHaveValue("Two");
    await page.locator("#btn-asset-cancel").click();

    await two.getByRole("button", { name: "Delete" }).click();
    await expect(assetRow(page, "Two")).toHaveCount(0);
    await expect(assetRow(page, "One")).toBeVisible();
  });

  test("Bug 3: oversell documents must not load into a boot-save alert loop", async function ({
    page,
    app
  }) {
    await seedStorage(page, oversellDoc());
    await reloadApp(page);

    expect(app.dialogs.alerts.join(" ")).not.toMatch(/Cannot save: a sell/i);

    const recoveryVisible = await page.locator("#storage-recovery-banner").isVisible();
    const oversellCard = page.locator(".card").filter({ hasText: "Oversell book" });
    const loadedAsNormal = (await oversellCard.count()) > 0 && !recoveryVisible;
    expect(
      loadedAsNormal,
      "Oversell documents should be refused on load the same way import blocks them"
    ).toBe(false);

    app.dialogs.alerts.length = 0;
    await reloadApp(page);
    expect(app.dialogs.alerts.join(" ")).not.toMatch(/Cannot save: a sell/i);
  });

  test("Bug 5: Dismiss to empty must leave last-good reachable", async function ({
    page,
    app
  }) {
    await seedLastGood(page, lastGoodDoc());
    await seedStorage(page, "{not-json");
    await reloadApp(page);
    await expect(page.locator("#storage-recovery-banner")).toBeVisible();

    await page.locator("#btn-recovery-dismiss").click();
    await reloadApp(page);

    expect(await readStorageKey(page, LAST_GOOD_KEY)).toBeTruthy();
    const restore = page.getByRole("button", { name: /Restore last-good/i });
    await expect(restore).toBeVisible();
    await restore.click();
    await expect(page.locator(".card").filter({ hasText: "Last good" })).toBeVisible();
    const restored = await readState(page);
    expect(restored.portfolios[0].name).toBe("Last good");
  });

  test("Bug 6: top-bar Export during recovery must not download empty in-memory state", async function ({
    page,
    app
  }) {
    await seedLastGood(page, lastGoodDoc());
    await seedStorage(page, "{not-json");
    await reloadApp(page);
    await expect(page.locator("#storage-recovery-banner")).toBeVisible();
    await expect(page.locator("#overview-empty")).toBeVisible();

    const exportBtn = page.locator("#btn-export");
    if (!(await exportBtn.isEnabled())) {
      return;
    }

    const exported = await exportState(page);
    const names = (exported.body.portfolios || []).map(function (portfolio) {
      return portfolio.name;
    });
    expect(names).toContain("Last good");
    expect(exported.body.portfolios.length).toBeGreaterThan(0);
  });

  test("Bug 7: successful page load must not write localStorage or trip the other-tab banner", async function ({
    page,
    app
  }) {
    await createPortfolio(page, "Mine");
    await page.locator("#btn-back").click();
    await expect(page.locator("#storage-tab-banner")).toBeHidden();
    const before = await readStorageKey(page, STORAGE_KEY);
    expect(before).toBeTruthy();

    // Fixture freezes time, so a same-instant boot rewrite can stringify identically
    // and skip the storage event. Advance the second tab one second so a load-time
    // save changes computedAt the way a real second tab does.
    const pageB = await page.context().newPage();
    await stubBackend(pageB);
    attachDialogs(pageB);
    await pageB.clock.setFixedTime(new Date(FROZEN_CLOCK.getTime() + 1000));
    await pageB.goto("/");
    await expect(pageB.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
    await expect(pageB.locator(".card").filter({ hasText: "Mine" })).toBeVisible();
    await expect(pageB.locator("#price-status")).toContainText("Backend online");

    await expect(page.locator("#storage-tab-banner")).toBeHidden();
    const after = await readStorageKey(page, STORAGE_KEY);
    expect(after).toBe(before);
    await pageB.close();
  });

  test("Bug 8: import must warn or coerce a string lastQuote.price", async function ({
    page,
    app
  }) {
    const filePath = path.join(test.info().outputDir, "bug8-string-quote.json");
    await writeTempJson(filePath, {
      version: 1,
      currency: "USD",
      portfolios: [
        {
          id: "p-quote",
          name: "Quoted",
          assets: [
            {
              id: "a-listed",
              name: "Listed",
              platform: "Interactive Brokers",
              type: "Stocks",
              risk: "Medium",
              value: 50,
              custom: false,
              provider: "finnhub",
              ticker: "ABC",
              quantity: 2,
              lastQuote: {
                price: "130.5",
                currency: "USD",
                asOf: "2026-04-01",
                cached: false,
                error: null
              },
              orders: [
                {
                  id: "o-buy",
                  side: "buy",
                  quantity: 2,
                  price: 100,
                  date: "2026-01-01",
                  fees: 0,
                  account: "Interactive Brokers",
                  notes: "",
                  createdAt: 1
                }
              ]
            }
          ]
        }
      ]
    });

    await importJsonFile(page, filePath, { confirm: "leave-open" });
    const dialog = page.locator("#import-dialog");
    await expect(dialog).toBeVisible();
    const warned = /Invalid lastQuote/i.test(await dialog.innerText());
    if (warned) {
      await page.locator("#btn-import-cancel").click();
      return;
    }

    await page.locator("#btn-import-confirm").click();
    await expect(dialog).toBeHidden();
    await openPortfolio(page, "Quoted");
    const row = assetRow(page, "Listed");
    await expect(row.locator("td").nth(4)).toContainText(money(130.5));
    await expect(row.locator("td").nth(5)).toHaveText(money(2 * 130.5));
    await expect(row.locator("[data-edit-value]")).toHaveCount(0);
    const state = await readState(page);
    expect(typeof state.portfolios[0].assets[0].lastQuote.price).toBe("number");
    expect(state.portfolios[0].assets[0].lastQuote.price).toBe(130.5);
  });
});

test.describe("likely bug regressions", function () {
  test("Bug B: failed save must not leave memory ahead of storage", async function ({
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
    await expect(page.locator(".card").filter({ hasText: "Keep me" })).toBeVisible();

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
    await expect
      .poll(function () {
        return app.dialogs.alerts.join(" ");
      })
      .toMatch(/Could not save portfolios|Export/i);

    await expect(page.locator("#view-detail")).toBeHidden();
    await expect(page.locator(".card").filter({ hasText: "Keep me" })).toBeVisible();
    await expect(page.locator(".card").filter({ hasText: "Untitled portfolio" })).toHaveCount(0);
    const stored = await readState(page);
    expect(stored.portfolios.map(function (item) {
      return item.name;
    })).toEqual(["Keep me"]);
  });

  test("Bug C: recovery revalidate must not treat lookup HTTP 500 as an invalid ticker", async function ({
    page
  }) {
    const ctx = await preparePage(page, {
      health: "down",
      lookup: { valid: true }
    });
    await seedStorage(page, {
      version: 1,
      portfolios: [
        {
          id: "p-reval",
          name: "Reval",
          assets: [
            {
              id: "a-abc",
              name: "ABC Co",
              platform: "Interactive Brokers",
              type: "Stocks",
              risk: "Medium",
              value: 0,
              priceUrl: "",
              custom: false,
              provider: "finnhub",
              ticker: "ABC",
              quantity: 0,
              orders: [],
              lastQuote: null,
              tickerUnvalidated: true
            }
          ]
        }
      ]
    });
    ctx.setHealth({ ok: true, finnhub: true, coingecko: true });
    ctx.setLookup({ httpStatus: 500, error: "forced lookup crash", errorClass: "provider_error" });
    await page.reload();
    await page.clock.setFixedTime(FROZEN_CLOCK);
    await expect(page.getByRole("heading", { name: "Portfolios", exact: true })).toBeVisible();
    await expect
      .poll(function () {
        return ctx.lookupHits.length;
      })
      .toBeGreaterThan(0);
    await expect(page.locator("#price-status")).toContainText(
      /could not run|Ticker invalid after backend recovery|forced lookup|Lookup failed/i
    );
    await expect(page.locator("#price-status")).not.toContainText(/Ticker invalid after backend recovery/i);
    const recovered = await readState(page);
    expect(recovered.portfolios[0].assets[0].tickerUnvalidated).toBe(true);
    await page.locator(".card").filter({ hasText: "Reval" }).click();
    await expect(page.locator("#view-detail")).toBeVisible();
    await expect(assetRow(page, "ABC Co")).toContainText("Ticker not validated");
    expect(ctx.liveHits).toEqual([]);
  });
});
