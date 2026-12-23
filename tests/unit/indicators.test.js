"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Orders = require("../../orders.js");

const AS_OF = "2026-04-01";

function nearlyEqual(actual, expected, message) {
  assert.equal(typeof actual, "number", message || "expected a number");
  assert.ok(
    Math.abs(actual - expected) <= 1e-9,
    (message ? message + ": " : "") + actual + " !== " + expected
  );
}

function makeOrder(fields) {
  return {
    id: fields.id,
    side: fields.side,
    quantity: fields.quantity,
    price: fields.price,
    date: fields.date,
    fees: fields.fees == null ? 0 : fields.fees,
    account: fields.account || "",
    notes: fields.notes || "",
    createdAt: fields.createdAt == null ? 1 : fields.createdAt
  };
}

function makeAsset(fields) {
  return Object.assign(
    {
      id: "asset-1",
      name: "ABC",
      platform: "Binance",
      type: "Stocks",
      risk: "Medium",
      value: 0,
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      quantity: 0,
      lastQuote: null,
      orders: []
    },
    fields
  );
}

function fifoOrders() {
  return [
    makeOrder({
      id: "buy-1",
      side: "buy",
      quantity: 10,
      price: 100,
      date: "2026-01-01",
      createdAt: 1
    }),
    makeOrder({
      id: "buy-2",
      side: "buy",
      quantity: 10,
      price: 120,
      date: "2026-02-01",
      createdAt: 2
    }),
    makeOrder({
      id: "sell-1",
      side: "sell",
      quantity: 15,
      price: 125,
      date: "2026-03-01",
      createdAt: 3
    })
  ];
}

function fifoAsset() {
  return makeAsset({
    id: "fifo",
    orders: fifoOrders(),
    lastQuote: { price: 130 }
  });
}

describe("3.1 locked FIFO example", function () {
  it("matches remaining qty, cost, P/L, AHP, and win rate as-of 2026-04-01", function () {
    const result = Orders.computeAssetOrders(fifoAsset(), AS_OF);
    assert.equal(result.oversell, false);
    nearlyEqual(result.quantity, 5, "remaining quantity");
    nearlyEqual(result.remainingCostBasis, 600, "remaining cost");
    nearlyEqual(result.averageBuyPrice, 120, "average buy");
    nearlyEqual(result.realizedCostSold, 1600, "cost basis sold");
    nearlyEqual(result.realizedPnl, 275, "realized P/L");
    nearlyEqual(result.unrealizedPnl, 50, "unrealized P/L");
    nearlyEqual(result.netInvestment, 325, "net investment");
    nearlyEqual(result.ahpClosedDays, 47.375, "AHP closed");
    assert.equal(Number(result.ahpClosedDays.toFixed(1)), 47.4);
    nearlyEqual(result.ahpOpenDays, 59, "AHP open");
    assert.equal(Number(result.ahpOpenDays.toFixed(1)), 59.0);
    nearlyEqual(result.winRate, 1, "win rate");
    assert.equal(result.closedSellCount, 1);
  });

  it("uses UTC midnight day counts that DST cannot shift", function () {
    assert.equal(Orders.holdingPeriodDays("2026-01-01", "2026-03-01"), 59);
    assert.equal(Orders.holdingPeriodDays("2026-02-01", "2026-03-01"), 28);
    assert.equal(Orders.holdingPeriodDays("2026-02-01", "2026-04-01"), 59);
  });
});

describe("3.2 win rate on closed sells only", function () {
  it("is 0.5 when one of two closed sells wins", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 5,
          price: 120,
          date: "2026-01-10",
          createdAt: 2
        }),
        makeOrder({
          id: "s2",
          side: "sell",
          quantity: 5,
          price: 90,
          date: "2026-01-20",
          createdAt: 3
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.winRate, 0.5);
    assert.equal(result.closedSellCount, 2);
    assert.equal(result.winningClosedSellCount, 1);
  });

  it("is null when the asset only has open buys", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01"
        })
      ],
      lastQuote: { price: 110 }
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.winRate, null);
    assert.equal(result.closedSellCount, 0);
    nearlyEqual(result.quantity, 10);
  });

  it("ignores remaining open qty when a closed sell already won", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 4,
          price: 130,
          date: "2026-02-01",
          createdAt: 2
        })
      ],
      lastQuote: { price: 90 }
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.quantity, 6);
    nearlyEqual(result.winRate, 1);
    assert.equal(result.closedSellCount, 1);
    assert.ok(result.unrealizedPnl < 0);
  });

  it("does not count a sell whose realized P/L is exactly 0 after fees", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 10,
          price: 101,
          date: "2026-02-01",
          fees: 10,
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.realizedPnl, 0);
    nearlyEqual(result.winRate, 0);
    assert.equal(result.closedSellCount, 1);
    assert.equal(result.winningClosedSellCount, 0);
  });

  it("counts one sell that consumes two FIFO lots as one closed sell", function () {
    const result = Orders.computeAssetOrders(fifoAsset(), AS_OF);
    assert.equal(result.closedSellCount, 1);
    nearlyEqual(result.winRate, 1);
  });
});

describe("3.3 average buy price with fees", function () {
  it("is $101 after a 10 @ $100 buy with a $10 fee", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.averageBuyPrice, 101);
    nearlyEqual(result.remainingCostBasis, 1010);
  });

  it("keeps sell fees out of the remaining cost pool", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10,
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 4,
          price: 110,
          date: "2026-02-01",
          fees: 5,
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.quantity, 6);
    nearlyEqual(result.averageBuyPrice, 101);
    nearlyEqual(result.remainingCostBasis, 606);
  });

  it("uses ((Buy Qty × Buy Price) + Buy Fee) / Buy Qty", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 8,
          price: 50,
          date: "2026-01-01",
          fees: 16
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.averageBuyPrice, (8 * 50 + 16) / 8);
  });

  it("is null when remaining quantity is 0", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 10,
          price: 110,
          date: "2026-02-01",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.quantity, 0);
    assert.equal(result.averageBuyPrice, null);
  });
});

describe("3.4 cost weight on remaining cost", function () {
  function portfolioDoc(assets) {
    return {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Main",
          assets: assets
        }
      ]
    };
  }

  it("weights two holdings 0.6 and 0.4 from remaining costs $600 and $400", function () {
    const doc = portfolioDoc([
      makeAsset({
        id: "a",
        orders: [
          makeOrder({
            id: "a-buy",
            side: "buy",
            quantity: 5,
            price: 120,
            date: "2026-02-01"
          })
        ],
        lastQuote: { price: 130 }
      }),
      makeAsset({
        id: "b",
        orders: [
          makeOrder({
            id: "b-buy",
            side: "buy",
            quantity: 4,
            price: 100,
            date: "2026-01-01"
          })
        ],
        lastQuote: { price: 100 }
      })
    ]);
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    nearlyEqual(results.byAssetId.a.remainingCostBasis, 600);
    nearlyEqual(results.byAssetId.b.remainingCostBasis, 400);
    nearlyEqual(results.byAssetId.a.costWeight, 0.6);
    nearlyEqual(results.byAssetId.b.costWeight, 0.4);
  });

  it("uses remaining cost, not market value, when those shares differ", function () {
    const doc = portfolioDoc([
      fifoAsset(),
      makeAsset({
        id: "other",
        orders: [
          makeOrder({
            id: "o-buy",
            side: "buy",
            quantity: 4,
            price: 100,
            date: "2026-01-01"
          })
        ],
        lastQuote: { price: 50 }
      })
    ]);
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    const fifoMarket = 5 * 130;
    const otherMarket = 4 * 50;
    const marketShare = fifoMarket / (fifoMarket + otherMarket);
    nearlyEqual(results.byAssetId.fifo.costWeight, 0.6);
    nearlyEqual(results.byAssetId.other.costWeight, 0.4);
    assert.ok(Math.abs(marketShare - 0.6) > 0.01);
  });

  it("includes cash and custom remaining cost in the denominator", function () {
    const doc = portfolioDoc([
      makeAsset({
        id: "listed",
        orders: [
          makeOrder({
            id: "l-buy",
            side: "buy",
            quantity: 5,
            price: 120,
            date: "2026-02-01"
          })
        ],
        lastQuote: { price: 130 }
      }),
      makeAsset({
        id: "cash",
        name: "Cash",
        type: "Cash",
        custom: true,
        provider: "",
        ticker: "",
        value: 250,
        orders: [
          makeOrder({
            id: "c-buy",
            side: "buy",
            quantity: 1,
            price: 250,
            date: "2026-01-01"
          })
        ]
      }),
      makeAsset({
        id: "custom",
        name: "Art",
        type: "Other",
        custom: true,
        provider: "",
        ticker: "",
        value: 150,
        orders: [
          makeOrder({
            id: "u-buy",
            side: "buy",
            quantity: 1,
            price: 150,
            date: "2026-01-01"
          })
        ]
      })
    ]);
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    nearlyEqual(results.byAssetId.listed.remainingCostBasis, 600);
    nearlyEqual(results.byAssetId.cash.remainingCostBasis, 250);
    nearlyEqual(results.byAssetId.custom.remainingCostBasis, 150);
    nearlyEqual(results.byAssetId.listed.costWeight, 600 / 1000);
    nearlyEqual(results.byAssetId.cash.costWeight, 250 / 1000);
    nearlyEqual(results.byAssetId.custom.costWeight, 150 / 1000);
  });

  it("keeps a qty-0 asset with orders in byAssetId at remaining cost 0", function () {
    const doc = portfolioDoc([
      makeAsset({
        id: "open",
        orders: [
          makeOrder({
            id: "o-buy",
            side: "buy",
            quantity: 5,
            price: 120,
            date: "2026-02-01"
          })
        ]
      }),
      makeAsset({
        id: "closed",
        orders: [
          makeOrder({
            id: "c-buy",
            side: "buy",
            quantity: 10,
            price: 100,
            date: "2026-01-01",
            createdAt: 1
          }),
          makeOrder({
            id: "c-sell",
            side: "sell",
            quantity: 10,
            price: 110,
            date: "2026-02-01",
            createdAt: 2
          })
        ]
      })
    ]);
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    assert.ok(Object.prototype.hasOwnProperty.call(results.byAssetId, "closed"));
    nearlyEqual(results.byAssetId.closed.quantity, 0);
    nearlyEqual(results.byAssetId.closed.remainingCostBasis, 0);
    nearlyEqual(results.byAssetId.closed.costWeight, 0);
  });

  it("sets costWeight to null when portfolio remaining cost is 0", function () {
    const doc = portfolioDoc([
      makeAsset({
        id: "closed",
        orders: [
          makeOrder({
            id: "c-buy",
            side: "buy",
            quantity: 10,
            price: 100,
            date: "2026-01-01",
            createdAt: 1
          }),
          makeOrder({
            id: "c-sell",
            side: "sell",
            quantity: 10,
            price: 110,
            date: "2026-02-01",
            createdAt: 2
          })
        ]
      })
    ]);
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    nearlyEqual(results.byPortfolioId.p1.remainingCostBasis, 0);
    assert.equal(results.byAssetId.closed.costWeight, null);
  });
});

describe("3.5 net investment", function () {
  it("is sum(Buy Value + Buy Fee) − sum(Sell Value − Sell Fee)", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10,
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 10,
          price: 110,
          date: "2026-02-01",
          fees: 5,
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.netInvestment, 10 * 100 + 10 - (10 * 110 - 5));
  });

  it("is $325 for the FIFO example with zero fees", function () {
    const result = Orders.computeAssetOrders(fifoAsset(), AS_OF);
    nearlyEqual(result.netInvestment, 325);
  });

  it("is $1,010 after buy 10 @ $100 with a $10 fee", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.netInvestment, 1010);
  });

  it("is −$85 after that buy and a sell 10 @ $110 with a $5 sell fee", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10,
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 10,
          price: 110,
          date: "2026-02-01",
          fees: 5,
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.netInvestment, -85);
  });
});

describe("3.6 same-day floor of 1", function () {
  it("uses holding period 1 and AHP closed 1 for a same-day buy and sell", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-04-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 10,
          price: 110,
          date: "2026-04-01",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(Orders.holdingPeriodDays("2026-04-01", "2026-04-01"), 1);
    nearlyEqual(result.ahpClosedDays, 1);
  });

  it("uses AHP open 1 when the buy date equals the as-of date", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: AS_OF
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    nearlyEqual(result.ahpOpenDays, 1);
  });
});

describe("3.7 no closed sells showing empty", function () {
  it("returns winRate null for an asset with buys only", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 2,
          price: 50,
          date: "2026-01-01"
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.winRate, null);
  });

  it("returns empty indicators for an asset with no orders", function () {
    const asset = makeAsset({ orders: [] });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.winRate, null);
    assert.equal(result.quantity, 0);
    assert.equal(result.averageBuyPrice, null);
    nearlyEqual(result.remainingCostBasis, 0);
    nearlyEqual(result.netInvestment, 0);
    assert.equal(result.ahpClosedDays, null);
    assert.equal(result.ahpOpenDays, null);
    assert.equal(result.closedSellCount, 0);
  });

  it("returns rollup winRate null when the portfolio has no closed sells", function () {
    const doc = {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Main",
          assets: [
            makeAsset({
              id: "open",
              orders: [
                makeOrder({
                  id: "b1",
                  side: "buy",
                  quantity: 3,
                  price: 40,
                  date: "2026-01-01"
                })
              ]
            })
          ]
        }
      ]
    };
    const results = Orders.recomputeOrderResults(doc, AS_OF);
    assert.equal(results.byAssetId.open.winRate, null);
    assert.equal(results.byPortfolioId.p1.winRate, null);
    assert.equal(results.overview.winRate, null);
  });
});

describe("3.8 extra engine guards", function () {
  it("sorts by date, then buys before sells, then createdAt, then id", function () {
    const orders = [
      makeOrder({
        id: "sell-same",
        side: "sell",
        quantity: 1,
        price: 10,
        date: "2026-01-02",
        createdAt: 1
      }),
      makeOrder({
        id: "buy-later-id",
        side: "buy",
        quantity: 1,
        price: 10,
        date: "2026-01-02",
        createdAt: 5
      }),
      makeOrder({
        id: "buy-b",
        side: "buy",
        quantity: 1,
        price: 10,
        date: "2026-01-02",
        createdAt: 5
      }),
      makeOrder({
        id: "buy-a",
        side: "buy",
        quantity: 1,
        price: 10,
        date: "2026-01-02",
        createdAt: 5
      }),
      makeOrder({
        id: "buy-early",
        side: "buy",
        quantity: 1,
        price: 10,
        date: "2026-01-01",
        createdAt: 9
      })
    ];
    const sorted = orders.slice().sort(Orders.compareOrders).map(function (order) {
      return order.id;
    });
    assert.deepEqual(sorted, [
      "buy-early",
      "buy-a",
      "buy-b",
      "buy-later-id",
      "sell-same"
    ]);

    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 5,
          price: 12,
          date: "2026-01-02",
          createdAt: 1
        }),
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 5,
          price: 10,
          date: "2026-01-02",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.oversell, false);
    nearlyEqual(result.quantity, 0);
    nearlyEqual(result.realizedPnl, 10);
  });

  it("flags oversell and does not treat the illegal timeline as success", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 5,
          price: 10,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 6,
          price: 12,
          date: "2026-01-02",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.oversell, true);
  });

  it("slices partial lots as ((lotQty × lotPrice) + lotFee) / lotQty × sliceQty", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 10,
          price: 100,
          date: "2026-01-01",
          fees: 10,
          createdAt: 1
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 4,
          price: 120,
          date: "2026-02-01",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    const sliceCost = ((10 * 100 + 10) / 10) * 4;
    nearlyEqual(result.realizedCostSold, sliceCost);
    nearlyEqual(result.remainingCostBasis, ((10 * 100 + 10) / 10) * 6);
    nearlyEqual(result.quantity, 6);
  });

  it("migrates quantity + entryPrice with no orders into one synthetic buy", function () {
    const source = {
      quantity: 3,
      entryPrice: 50,
      value: 180,
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      platform: "Binance"
    };
    const migrated = Orders.normalizeAssetOrders(source, source);
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].side, "buy");
    nearlyEqual(migrated[0].quantity, 3);
    nearlyEqual(migrated[0].price, 50);
  });

  it("does not duplicate the synthetic buy on a second load", function () {
    const source = {
      quantity: 3,
      entryPrice: 50,
      value: 180,
      custom: false,
      provider: "finnhub",
      ticker: "ABC",
      platform: "Binance"
    };
    const first = Orders.normalizeAssetOrders(source, source);
    const secondSource = Object.assign({}, source, { orders: first });
    const second = Orders.normalizeAssetOrders(secondSource, secondSource);
    assert.equal(second.length, 1);
    assert.equal(second[0].id, first[0].id);
  });

  it("migrates value-only custom and Cash holdings to buy qty 1 at value", function () {
    const cash = Orders.migrateAssetOrders({
      type: "Cash",
      custom: true,
      value: 1000,
      platform: "Nexo"
    });
    assert.equal(cash.length, 1);
    nearlyEqual(cash[0].quantity, 1);
    nearlyEqual(cash[0].price, 1000);

    const custom = Orders.migrateAssetOrders({
      type: "Other",
      custom: true,
      value: 250,
      platform: "Nexo"
    });
    assert.equal(custom.length, 1);
    nearlyEqual(custom[0].quantity, 1);
    nearlyEqual(custom[0].price, 250);
  });

  it("leaves listed value-only rows with an empty orders list", function () {
    const listed = Orders.migrateAssetOrders({
      type: "Stocks",
      custom: false,
      provider: "finnhub",
      ticker: "AAPL",
      value: 500
    });
    assert.deepEqual(listed, []);
  });

  it("keeps schema version 1 on a migrated document", function () {
    const data = {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Main",
          assets: [
            {
              id: "a1",
              name: "ABC",
              type: "Stocks",
              risk: "Medium",
              value: 180,
              quantity: 3,
              entryPrice: 50,
              provider: "finnhub",
              ticker: "ABC"
            }
          ]
        }
      ]
    };
    data.portfolios[0].assets[0].orders = Orders.normalizeAssetOrders(
      data.portfolios[0].assets[0],
      data.portfolios[0].assets[0]
    );
    assert.equal(data.version, 1);
    assert.equal(data.portfolios[0].assets[0].orders.length, 1);
  });
});

describe("staking rewards", function () {
  it("accepts side reward and still drops unknown sides", function () {
    const reward = Orders.normalizeOrder(
      {
        id: "r1",
        side: "reward",
        quantity: 10,
        price: 0,
        date: "2026-02-01",
        fees: 0
      },
      makeAsset()
    );
    assert.equal(reward.side, "reward");
    assert.equal(reward.quantity, 10);
    assert.equal(reward.price, 0);
    assert.equal(
      Orders.normalizeOrder(
        {
          id: "h1",
          side: "hold",
          quantity: 1,
          price: 1,
          date: "2026-02-01"
        },
        makeAsset()
      ),
      null
    );
  });

  it("sorts a same-day reward before a same-day sell", function () {
    const sorted = [
      makeOrder({
        id: "sell-same",
        side: "sell",
        quantity: 1,
        price: 1,
        date: "2026-02-01",
        createdAt: 1
      }),
      makeOrder({
        id: "reward-same",
        side: "reward",
        quantity: 1,
        price: 0,
        date: "2026-02-01",
        createdAt: 2
      }),
      makeOrder({
        id: "buy-same",
        side: "buy",
        quantity: 1,
        price: 1,
        date: "2026-02-01",
        createdAt: 3
      })
    ]
      .slice()
      .sort(Orders.compareOrders)
      .map(function (order) {
        return order.id;
      });
    assert.deepEqual(sorted, ["reward-same", "buy-same", "sell-same"]);
  });

  it("opens a zero-cost lot, leaves net investment and win rate unchanged, and raises listed unrealized P/L", function () {
    const asset = makeAsset({
      lastQuote: { price: 1 },
      orders: [
        makeOrder({
          id: "b1",
          side: "buy",
          quantity: 1000,
          price: 1,
          date: "2026-01-01",
          createdAt: 1
        }),
        makeOrder({
          id: "r1",
          side: "reward",
          quantity: 10,
          price: 0,
          date: "2026-02-01",
          createdAt: 2
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.oversell, false);
    nearlyEqual(result.quantity, 1010);
    nearlyEqual(result.remainingCostBasis, 1000);
    nearlyEqual(result.averageBuyPrice, 1000 / 1010);
    nearlyEqual(result.netInvestment, 1000);
    nearlyEqual(result.unrealizedPnl, 10);
    assert.equal(result.winRate, null);
    assert.equal(result.closedSellCount, 0);
    nearlyEqual(result.ahpOpenDays, (1000 * 90 + 10 * 59) / 1010);
  });

  it("lets a same-day sell consume a reward lot", function () {
    const asset = makeAsset({
      orders: [
        makeOrder({
          id: "r1",
          side: "reward",
          quantity: 5,
          price: 0,
          date: "2026-03-01",
          createdAt: 2
        }),
        makeOrder({
          id: "s1",
          side: "sell",
          quantity: 5,
          price: 1,
          date: "2026-03-01",
          createdAt: 1
        })
      ]
    });
    const result = Orders.computeAssetOrders(asset, AS_OF);
    assert.equal(result.oversell, false);
    nearlyEqual(result.quantity, 0);
    nearlyEqual(result.remainingCostBasis, 0);
    nearlyEqual(result.realizedPnl, 5);
    nearlyEqual(result.netInvestment, -5);
    nearlyEqual(result.winRate, 1);
    assert.equal(result.closedSellCount, 1);
  });

  it("flags oversell after a reward a later sell depended on is removed", function () {
    const orders = [
      makeOrder({
        id: "b1",
        side: "buy",
        quantity: 5,
        price: 1,
        date: "2026-01-01",
        createdAt: 1
      }),
      makeOrder({
        id: "r1",
        side: "reward",
        quantity: 5,
        price: 0,
        date: "2026-02-01",
        createdAt: 2
      }),
      makeOrder({
        id: "s1",
        side: "sell",
        quantity: 8,
        price: 1,
        date: "2026-03-01",
        createdAt: 3
      })
    ];
    const withReward = makeAsset({ orders: orders });
    assert.equal(Orders.computeAssetOrders(withReward, AS_OF).oversell, false);
    nearlyEqual(Orders.computeAssetOrders(withReward, AS_OF).quantity, 2);

    const withoutReward = makeAsset({
      orders: orders.filter(function (order) {
        return order.id !== "r1";
      })
    });
    assert.equal(Orders.computeAssetOrders(withoutReward, AS_OF).oversell, true);
  });

  it("does not change a custom holding's manual value when a reward raises quantity", function () {
    const doc = {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Custom",
          assets: [
            makeAsset({
              id: "usdt-custom",
              name: "USDT",
              custom: true,
              provider: "",
              ticker: "",
              value: 1000,
              orders: [
                makeOrder({
                  id: "b1",
                  side: "buy",
                  quantity: 1000,
                  price: 1,
                  date: "2026-01-01",
                  createdAt: 1
                }),
                makeOrder({
                  id: "r1",
                  side: "reward",
                  quantity: 10,
                  price: 0,
                  date: "2026-02-01",
                  createdAt: 2
                })
              ]
            })
          ]
        }
      ]
    };
    Orders.recomputeOrderResults(doc, AS_OF);
    const asset = doc.portfolios[0].assets[0];
    nearlyEqual(asset.quantity, 1010);
    nearlyEqual(asset.value, 1000);
    nearlyEqual(doc.orderResults.byAssetId["usdt-custom"].netInvestment, 1000);
    nearlyEqual(doc.orderResults.byAssetId["usdt-custom"].unrealizedPnl, 0);
  });

  it("updates listed value from remaining quantity times quote after a reward", function () {
    const doc = {
      version: 1,
      portfolios: [
        {
          id: "p1",
          name: "Listed",
          assets: [
            makeAsset({
              id: "usdt",
              name: "USDT",
              type: "Crypto",
              provider: "coingecko",
              ticker: "tether",
              value: 0,
              lastQuote: { price: 1 },
              orders: [
                makeOrder({
                  id: "b1",
                  side: "buy",
                  quantity: 1000,
                  price: 1,
                  date: "2026-01-01",
                  createdAt: 1
                }),
                makeOrder({
                  id: "r1",
                  side: "reward",
                  quantity: 10,
                  price: 0,
                  date: "2026-02-01",
                  createdAt: 2
                })
              ]
            })
          ]
        }
      ]
    };
    Orders.recomputeOrderResults(doc, AS_OF);
    nearlyEqual(doc.portfolios[0].assets[0].quantity, 1010);
    nearlyEqual(doc.portfolios[0].assets[0].value, 1010);
    nearlyEqual(doc.orderResults.byAssetId.usdt.unrealizedPnl, 10);
    nearlyEqual(doc.orderResults.byAssetId.usdt.netInvestment, 1000);
  });
});
