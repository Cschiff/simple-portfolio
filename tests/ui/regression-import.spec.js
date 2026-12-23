"use strict";

const path = require("node:path");
const {
  test,
  expect,
  money,
  readState,
  assetRow,
  writeTempJson,
  importJsonFile,
  openPortfolio
} = require("./helpers");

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

test.describe("import validation", function () {
  // Bug 2: duplicate asset ids share results and History/Edit/Delete
  test("duplicate asset ids keep independent results and History, Edit, and Delete targets", async function ({
    page,
    app
  }) {
    const filePath = path.join(test.info().outputDir, "duplicate-asset-ids.json");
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
    await expect(one).toContainText("Avg cost " + money(10));
    await expect(two).toContainText("Avg cost " + money(11));
    await expect(one).not.toContainText("Avg cost " + money(11));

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

  // Bug 8: import keeps string lastQuote.price with no warning
  test("a string lastQuote.price is warned or treated as a live numeric quote", async function ({
    page,
    app
  }) {
    const filePath = path.join(test.info().outputDir, "string-last-quote.json");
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
