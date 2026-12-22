"use strict";

const {
  test,
  expect,
  readState,
  assetRow,
  seedStorage,
  preparePage,
  FROZEN_CLOCK
} = require("./helpers");

test.describe("ticker lookup recovery", function () {
  // Bug C: recovery revalidate treats lookup HTTP 500 as an invalid ticker
  test("lookup HTTP 500 during revalidate leaves the ticker unvalidated", async function ({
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
