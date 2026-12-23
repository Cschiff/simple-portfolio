"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Storage = require("../../storage.js");

function memoryStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    getItem: function (key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem: function (key, value) {
      data[key] = String(value);
    },
    removeItem: function (key) {
      delete data[key];
    },
    _data: data
  };
}

function validDoc(overrides) {
  return Object.assign(
    {
      version: 1,
      currency: "USD",
      dailyRefreshEnabled: false,
      lastDailyRefreshDate: null,
      portfolios: [
        {
          id: "p1",
          name: "Main",
          assets: [
            {
              id: "a1",
              name: "ABC",
              platform: "Binance",
              type: "Stocks",
              risk: "Medium",
              value: 200,
              custom: true,
              provider: "",
              ticker: "",
              orders: [
                {
                  id: "o1",
                  side: "buy",
                  quantity: 2,
                  price: 100,
                  date: "2026-01-01",
                  fees: 0,
                  account: "Binance",
                  notes: "",
                  createdAt: 1
                }
              ]
            }
          ]
        }
      ]
    },
    overrides || {}
  );
}

describe("storage migrate and validate", function () {
  it("accepts version 1 and refuses unknown or future versions", function () {
    const ok = Storage.migrateState({ version: 1, portfolios: [] });
    assert.equal(ok.ok, true);
    assert.equal(ok.data.version, 1);

    const future = Storage.migrateState({ version: 2, portfolios: [] });
    assert.equal(future.ok, false);
    assert.match(future.error, /Unsupported portfolio version 2/);
    assert.match(future.error, /version 1 only/);

    const past = Storage.migrateState({ version: 0, portfolios: [] });
    assert.equal(past.ok, false);
    assert.match(past.error, /Unsupported portfolio version 0/);

    const missing = Storage.migrateState({ portfolios: [] });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Missing or unknown portfolio version/);

    assert.equal(Storage.migrateState(null).ok, false);
    assert.equal(Storage.isValidState(validDoc()), true);
    assert.equal(Storage.isValidState({ version: 1, portfolios: "nope" }), false);
  });
});

describe("storage corrupt load recovery inputs", function () {
  it("treats invalid JSON as recovery and keeps the raw string", function () {
    const raw = "{not-json";
    const inspected = Storage.inspectRawDocument(raw);
    assert.equal(inspected.loadedValid, false);
    assert.ok(inspected.recovery);
    assert.equal(inspected.recovery.raw, raw);
    assert.match(inspected.recovery.reason, /not valid JSON/i);
    assert.deepEqual(inspected.state.portfolios, []);

    const store = memoryStorage({ [Storage.STORAGE_KEY]: raw });
    const loaded = Storage.loadFromStorage(store);
    assert.equal(loaded.recovery.raw, raw);
    assert.equal(store.getItem(Storage.CORRUPT_KEY), raw);
  });

  it("recovers when version or schema validation fails", function () {
    const badVersion = JSON.stringify({ version: 9, portfolios: [] });
    const versionLoad = Storage.inspectRawDocument(badVersion);
    assert.equal(versionLoad.loadedValid, false);
    assert.match(versionLoad.recovery.reason, /Unsupported portfolio version 9/);

    const badSchema = JSON.stringify({ version: 1, portfolios: [{ id: 1 }] });
    const schemaLoad = Storage.inspectRawDocument(badSchema);
    assert.equal(schemaLoad.loadedValid, false);
    assert.match(schemaLoad.recovery.reason, /failed validation/);
  });

  it("keeps reward orders and still drops unknown sides", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders.push({
      id: "r1",
      side: "reward",
      quantity: 3,
      price: 0,
      date: "2026-01-02",
      fees: 0,
      createdAt: 2
    });
    const loaded = Storage.inspectRawDocument(JSON.stringify(doc));
    assert.equal(loaded.loadedValid, true);
    assert.equal(loaded.loadWarnings, null);
    assert.equal(loaded.state.portfolios[0].assets[0].orders.length, 2);
    assert.equal(loaded.state.portfolios[0].assets[0].orders[1].side, "reward");
    assert.equal(loaded.state.portfolios[0].assets[0].quantity, 5);
    assert.equal(Storage.orderDropReason({ side: "hold" }), "invalid side");

    const preview = Storage.previewImport(doc, Storage.defaultState());
    assert.equal(preview.issues.droppedOrders.length, 0);
    assert.equal(preview.next.portfolios[0].assets[0].orders.length, 2);
    assert.equal(preview.next.portfolios[0].assets[0].orders[1].side, "reward");
  });

  it("loads a valid document and reports dropped orders", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders.push({
      id: "bad",
      side: "hold",
      quantity: 1,
      price: 10,
      date: "2026-01-02"
    });
    const raw = JSON.stringify(doc);
    const loaded = Storage.inspectRawDocument(raw);
    assert.equal(loaded.loadedValid, true);
    assert.equal(loaded.recovery, null);
    assert.equal(loaded.loadWarnings.droppedOrders.length, 1);
    assert.equal(loaded.loadWarnings.droppedOrders[0].reason, "invalid side");
    assert.equal(loaded.state.portfolios[0].assets[0].orders.length, 1);
    assert.equal(loaded.state.portfolios[0].assets[0].orders[0].id, "o1");
    assert.equal(loaded.cleaned, true);
  });

  it("refuses an oversell document on load and keeps the raw bytes", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders.push({
      id: "o2",
      side: "sell",
      quantity: 9,
      price: 100,
      date: "2026-01-03",
      fees: 0,
      createdAt: 2
    });
    const raw = JSON.stringify(doc);
    const inspected = Storage.inspectRawDocument(raw);
    assert.equal(inspected.loadedValid, false);
    assert.ok(inspected.recovery);
    assert.equal(inspected.recovery.raw, raw);
    assert.match(inspected.recovery.reason, /sell/i);
    assert.deepEqual(inspected.state.portfolios, []);

    const store = memoryStorage({ [Storage.STORAGE_KEY]: raw });
    const loaded = Storage.loadFromStorage(store);
    assert.equal(loaded.loadedValid, false);
    assert.equal(store.getItem(Storage.CORRUPT_KEY), raw);
    assert.equal(store.getItem(Storage.STORAGE_KEY), raw);
  });

  it("refuses a document that becomes an oversell after dropping an invalid buy", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders = [
      {
        id: "bad-buy",
        side: "buy",
        quantity: 0,
        price: 100,
        date: "2026-01-01",
        fees: 0,
        createdAt: 1
      },
      {
        id: "sell",
        side: "sell",
        quantity: 1,
        price: 100,
        date: "2026-01-02",
        fees: 0,
        createdAt: 2
      }
    ];
    const inspected = Storage.inspectRawDocument(JSON.stringify(doc));
    assert.equal(inspected.loadedValid, false);
    assert.ok(inspected.recovery);
    assert.match(inspected.recovery.reason, /sell/i);
  });

  it("marks a clean saved document as not needing a persist", function () {
    const saved = Storage.normalizeState(validDoc());
    const loaded = Storage.inspectRawDocument(JSON.stringify(saved));
    assert.equal(loaded.loadedValid, true);
    assert.equal(loaded.cleaned, false);
  });

  it("marks a legacy quantity document as cleaned so load can persist the migrate", function () {
    const doc = validDoc();
    delete doc.portfolios[0].assets[0].orders;
    doc.portfolios[0].assets[0].quantity = 2;
    doc.portfolios[0].assets[0].entryPrice = 100;
    const loaded = Storage.inspectRawDocument(JSON.stringify(doc));
    assert.equal(loaded.loadedValid, true);
    assert.equal(loaded.cleaned, true);
    assert.equal(loaded.state.portfolios[0].assets[0].orders.length, 1);
  });
});

describe("storage save return and snapshots", function () {
  it("returns write failure and leaves the previous primary document intact", function () {
    const previous = JSON.stringify(validDoc());
    const inner = memoryStorage({ [Storage.STORAGE_KEY]: previous });
    const throwing = {
      getItem: inner.getItem,
      setItem: function (key, value) {
        if (key === Storage.STORAGE_KEY) {
          throw new Error("QuotaExceededError");
        }
        inner.setItem(key, value);
      },
      removeItem: inner.removeItem
    };
    const next = Storage.normalizeState(validDoc({ dailyRefreshEnabled: true }));
    const result = Storage.saveToStorage(throwing, next);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "write");
    assert.equal(inner.getItem(Storage.STORAGE_KEY), previous);
    assert.equal(inner.getItem(Storage.LAST_GOOD_KEY), null);
  });

  it("writes last-good from the previous primary after a successful save", function () {
    const first = Storage.normalizeState(validDoc());
    const store = memoryStorage();
    assert.equal(Storage.saveToStorage(store, first).ok, true);
    const previous = store.getItem(Storage.STORAGE_KEY);

    const secondDoc = validDoc();
    secondDoc.portfolios[0].name = "Renamed";
    const second = Storage.normalizeState(secondDoc);
    assert.equal(Storage.saveToStorage(store, second).ok, true);
    assert.equal(store.getItem(Storage.LAST_GOOD_KEY), previous);
    const saved = JSON.parse(store.getItem(Storage.STORAGE_KEY));
    assert.equal(saved.portfolios[0].name, "Renamed");
  });

  it("does not copy a corrupt previous primary into last-good", function () {
    const lastGood = JSON.stringify(validDoc());
    const store = memoryStorage({
      [Storage.STORAGE_KEY]: "{not-json",
      [Storage.LAST_GOOD_KEY]: lastGood,
      [Storage.CORRUPT_KEY]: "{not-json"
    });
    const next = Storage.normalizeState(validDoc({ dailyRefreshEnabled: true }));
    assert.equal(Storage.saveToStorage(store, next).ok, true);
    assert.equal(store.getItem(Storage.LAST_GOOD_KEY), lastGood);
    assert.equal(store.getItem(Storage.CORRUPT_KEY), "{not-json");
    const saved = JSON.parse(store.getItem(Storage.STORAGE_KEY));
    assert.equal(saved.dailyRefreshEnabled, true);
  });

  it("returns oversell without writing", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders.push({
      id: "o2",
      side: "sell",
      quantity: 9,
      price: 100,
      date: "2026-01-03",
      fees: 0,
      createdAt: 2
    });
    const store = memoryStorage({ [Storage.STORAGE_KEY]: "keep-me" });
    const result = Storage.saveToStorage(store, doc);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "oversell");
    assert.equal(result.oversell, "ABC");
    assert.equal(store.getItem(Storage.STORAGE_KEY), "keep-me");
  });
});

describe("storage order-drop reporting and import preview", function () {
  it("lists dropped orders with a reason and keeps valid rows", function () {
    const doc = validDoc();
    doc.portfolios[0].assets[0].orders.push(
      { id: "bad-qty", side: "buy", quantity: 0, price: 10, date: "2026-01-02" },
      { id: "bad-date", side: "sell", quantity: 1, price: 10, date: "tomorrow" }
    );
    const issues = Storage.collectImportIssues(doc);
    assert.equal(issues.droppedOrders.length, 2);
    assert.equal(issues.droppedOrders[0].reason, "invalid quantity");
    assert.equal(issues.droppedOrders[1].reason, "invalid date");

    const preview = Storage.previewImport(doc, Storage.defaultState());
    assert.equal(preview.issues.droppedOrders.length, 2);
    assert.equal(preview.next.portfolios[0].assets[0].orders.length, 1);
    assert.equal(preview.blocked, false);
    assert.equal(preview.hasWarnings, true);
  });
});
