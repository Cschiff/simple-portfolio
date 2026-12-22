"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Orders = require("../../orders.js");
const Quotes = require("../../quotes.js");
const Storage = require("../../storage.js");

function listedAsset(overrides) {
  return Object.assign(
    {
      id: "a1",
      name: "ABC",
      platform: "Interactive Brokers",
      type: "Stocks",
      risk: "Medium",
      value: 50,
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      orders: []
    },
    overrides || {}
  );
}

describe("import quote validation", function () {
  // Bug 8: import keeps string lastQuote.price with no warning
  it("reports a string lastQuote.price as an invalid quote", function () {
    const doc = {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Quoted",
          assets: [
            listedAsset({
              lastQuote: { price: "130.5", currency: "USD", asOf: "2026-04-01" }
            })
          ]
        }
      ]
    };
    const issues = Storage.collectImportIssues(doc);
    assert.ok(
      issues.badQuotes.length > 0,
      "non-numeric lastQuote.price must be listed as an invalid quote"
    );
  });
});

describe("quote refresh timeout budget", function () {
  // Bug A: mixed CoinGecko+Finnhub timeout budget
  it("includes the sequential CoinGecko call when Finnhub quotes are also requested", function () {
    const pending = [
      { id: "btc", provider: "coingecko", ticker: "bitcoin" },
      { id: "aapl", provider: "finnhub", ticker: "AAPL" }
    ];
    // Same sizing refreshPrices() uses today: Finnhub uniqueness only.
    const timeoutMs = Quotes.quoteFetchTimeoutMs(Quotes.countUniqueFinnhub(pending));
    const sequentialWorstCase =
      Quotes.BACKEND_PROVIDER_TIMEOUT_MS + Quotes.BACKEND_PROVIDER_TIMEOUT_MS + 5000;
    assert.ok(
      timeoutMs >= sequentialWorstCase,
      "mixed refresh abort budget must cover sequential CoinGecko plus Finnhub (" +
        timeoutMs +
        " < " +
        sequentialWorstCase +
        ")"
    );
  });
});

describe("order date and fee validation", function () {
  // Bug D: impossible calendar dates pass order validation
  it("rejects impossible calendar dates", function () {
    assert.equal(Orders.isOrderDate("2026-13-40"), false);
    assert.equal(
      Orders.normalizeOrder(
        {
          id: "bad-date",
          side: "buy",
          quantity: 1,
          price: 10,
          date: "2026-13-40",
          fees: 0
        },
        listedAsset()
      ),
      null
    );

    const issues = Storage.collectImportIssues({
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Dates",
          assets: [
            listedAsset({
              orders: [
                {
                  id: "bad-date",
                  side: "buy",
                  quantity: 1,
                  price: 10,
                  date: "2026-13-40",
                  fees: 0
                }
              ]
            })
          ]
        }
      ]
    });
    assert.equal(issues.droppedOrders.length, 1);
    assert.equal(issues.droppedOrders[0].reason, "invalid date");
  });

  // Bug E: negative order fees become 0 with no import warning
  it("drops or warns on negative fees instead of coercing them to 0", function () {
    const order = {
      id: "neg-fee",
      side: "buy",
      quantity: 1,
      price: 10,
      date: "2026-01-01",
      fees: -5
    };
    const normalized = Orders.normalizeOrder(order, listedAsset());
    const issues = Storage.collectImportIssues({
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Fees",
          assets: [listedAsset({ orders: [order] })]
        }
      ]
    });
    const dropped = issues.droppedOrders.some(function (row) {
      return row.orderId === "neg-fee";
    });
    const keptNegative = normalized && normalized.fees < 0;
    assert.ok(
      normalized == null || dropped || keptNegative,
      "negative fees must not silently become 0"
    );
    if (normalized) {
      assert.notEqual(normalized.fees, 0);
    }
  });
});
