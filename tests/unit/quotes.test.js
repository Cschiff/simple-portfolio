"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Quotes = require("../../quotes.js");

describe("quotes refresh dedupe grouping", function () {
  it("groups duplicate Finnhub tickers and keeps one id per asset", function () {
    const requests = [
      { id: "a1", provider: "finnhub", ticker: "aapl" },
      { id: "a2", provider: "finnhub", ticker: "AAPL" },
      { id: "a3", provider: "finnhub", ticker: "MSFT" },
      { id: "c1", provider: "coingecko", ticker: "bitcoin" },
      { id: "c2", provider: "coingecko", ticker: "bitcoin" }
    ];
    const groups = Quotes.groupQuoteRequests(requests);
    assert.equal(groups.length, 3);
    assert.deepEqual(groups[0].ids, ["a1", "a2"]);
    assert.equal(groups[0].ticker, "AAPL");
    assert.deepEqual(groups[1].ids, ["a3"]);
    assert.deepEqual(groups[2].ids, ["c1", "c2"]);
    assert.equal(Quotes.countUniqueFinnhub(requests), 2);
    assert.deepEqual(
      Quotes.uniqueQuoteRequests(requests).map(function (row) {
        return row.id;
      }),
      ["a1", "a3", "c1"]
    );
  });

  it("builds quote requests only for listed assets with a ticker", function () {
    const requests = Quotes.buildQuoteRequests([
      { id: "custom", custom: true, provider: "finnhub", ticker: "AAPL" },
      { id: "listed", custom: false, provider: "finnhub", ticker: "ABC" },
      { id: "blank", custom: false, provider: "finnhub", ticker: "" }
    ]);
    assert.deepEqual(requests, [{ id: "listed", provider: "finnhub", ticker: "ABC" }]);
  });
});

describe("quotes timeout classification and attempt split", function () {
  it("retries timeouts up to 3 attempts and treats 429 as a hard error", function () {
    assert.equal(Quotes.isTimeoutError({ name: "AbortError" }), true);
    assert.equal(Quotes.isTimeoutError({ message: "Provider request timed out" }), true);
    assert.equal(Quotes.isTimeoutError({ message: "HTTP 429: rate limited" }), false);
    assert.equal(Quotes.isQuoteTimeout({ timeout: true }), true);
    assert.equal(Quotes.isQuoteTimeout({ rateLimited: true, timeout: true }), false);
    assert.equal(Quotes.shouldRetryTimeout({ message: "timed out" }, 1, 3), true);
    assert.equal(Quotes.shouldRetryTimeout({ message: "timed out" }, 3, 3), false);
    assert.equal(Quotes.shouldRetryTimeout({ message: "HTTP 429" }, 1, 3), false);
    assert.equal(Quotes.quoteFetchTimeoutMs(0), 25000);
    assert.equal(Quotes.quoteFetchTimeoutMs(3), 25000);
    assert.equal(Quotes.quoteFetchTimeoutMs(4), 45000);
    assert.equal(
      Quotes.quoteFetchTimeoutMsForRequests([
        { id: "aapl", provider: "finnhub", ticker: "AAPL" }
      ]),
      25000
    );
    assert.equal(
      Quotes.quoteFetchTimeoutMsForRequests([
        { id: "btc", provider: "coingecko", ticker: "bitcoin" }
      ]),
      25000
    );
    assert.equal(
      Quotes.quoteFetchTimeoutMsForRequests([
        { id: "btc", provider: "coingecko", ticker: "bitcoin" },
        { id: "aapl", provider: "finnhub", ticker: "AAPL" }
      ]),
      45000
    );
  });

  it("retries missing and timeout quotes before the last attempt", function () {
    const pending = [
      { id: "ok", provider: "finnhub", ticker: "ABC" },
      { id: "slow", provider: "finnhub", ticker: "XYZ" },
      { id: "gone", provider: "finnhub", ticker: "NOPE" }
    ];
    const first = Quotes.partitionQuoteAttempt(
      pending,
      [
        { id: "ok", price: 10, error: null },
        { id: "slow", timeout: true, error: "timed out" }
      ],
      1,
      3
    );
    assert.deepEqual(
      first.retries.map(function (row) {
        return row.id;
      }),
      ["slow", "gone"]
    );
    assert.equal(first.applied.length, 1);
    assert.equal(first.applied[0].req.id, "ok");

    const last = Quotes.partitionQuoteAttempt(
      [{ id: "gone", provider: "finnhub", ticker: "NOPE" }],
      [],
      3,
      3
    );
    assert.equal(last.retries.length, 0);
    assert.equal(last.applied[0].missing, true);
    assert.equal(last.applied[0].quote.error, "No quote returned.");
  });
});

describe("quotes daily-refresh date commit rules", function () {
  it("starts only when enabled, online, unused today, and no refresh is running", function () {
    const ready = {
      enabled: true,
      dailyInFlight: false,
      backendOnline: true,
      lastDailyRefreshDate: null,
      today: "2026-04-01",
      refreshInFlight: false
    };
    assert.equal(Quotes.canStartDailyRefresh(ready), true);
    assert.equal(Quotes.canStartDailyRefresh(Object.assign({}, ready, { enabled: false })), false);
    assert.equal(Quotes.canStartDailyRefresh(Object.assign({}, ready, { dailyInFlight: true })), false);
    assert.equal(Quotes.canStartDailyRefresh(Object.assign({}, ready, { backendOnline: false })), false);
    assert.equal(
      Quotes.canStartDailyRefresh(Object.assign({}, ready, { lastDailyRefreshDate: "2026-04-01" })),
      false
    );
    assert.equal(Quotes.canStartDailyRefresh(Object.assign({}, ready, { refreshInFlight: true })), false);
  });

  it("commits the date after a settled cycle and skips mutex collisions", function () {
    assert.equal(Quotes.shouldCommitDailyRefreshDate({ skipped: false }), true);
    assert.equal(Quotes.shouldCommitDailyRefreshDate({ skipped: true, reason: "empty" }), true);
    assert.equal(Quotes.shouldCommitDailyRefreshDate(undefined), true);
    assert.equal(Quotes.shouldCommitDailyRefreshDate({ skipped: true, reason: "mutex" }), false);
    assert.equal(Quotes.dailyRefreshDateAfterCycle("2026-04-01", { skipped: false }), "2026-04-01");
    assert.equal(
      Quotes.dailyRefreshDateAfterCycle("2026-04-01", { skipped: true, reason: "empty" }),
      "2026-04-01"
    );
    assert.equal(
      Quotes.dailyRefreshDateAfterCycle("2026-04-01", { skipped: true, reason: "mutex" }),
      null
    );
  });
});
