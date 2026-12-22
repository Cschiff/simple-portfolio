"use strict";

const {
  test,
  expect,
  STORAGE_KEY,
  LAST_GOOD_KEY,
  readState,
  createPortfolio,
  addAsset,
  reloadApp,
  exportState,
  seedStorage,
  seedLastGood,
  readStorageKey,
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

test.describe("storage recovery", function () {
  // Bug 1: save during corrupt-load recovery overwrites last-good
  test("saving a new portfolio during recovery keeps the last-good snapshot restorable", async function ({
    page,
    app
  }) {
    await seedLastGood(page, lastGoodDoc());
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

  // Bug 3: oversell document loads; boot save alerts on reload
  test("loading an oversell document does not alert on every reload", async function ({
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

  // Bug 5: Dismiss to empty leaves last-good unreachable
  test("dismiss to empty still offers restore of last-good", async function ({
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

  // Bug 6: top-bar Export during recovery downloads empty state
  test("export during recovery does not download an empty portfolio document", async function ({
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
});

test.describe("storage load and save", function () {
  // Bug 7: successful page load writes localStorage and trips other-tab banner
  test("opening a second tab does not rewrite storage or show the other-tab banner", async function ({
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

  // Bug B: failed save leaves memory ahead of storage
  test("a failed save rolls the overview back to the last stored portfolios", async function ({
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
});
