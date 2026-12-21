"use strict";

const { test, expect, preparePage } = require("./helpers");

test.describe("F31 health", function () {
  test("backend up shows online status", async function ({ page, app }) {
    await expect(page.locator("#price-status")).toHaveText("Backend online.");
    expect(app.liveHits).toEqual([]);
  });

  test("missing Finnhub key is mentioned while backend is online", async function ({ page }) {
    const ctx = await preparePage(page, {
      health: { ok: true, finnhub: false, coingecko: true }
    });
    await expect(page.locator("#price-status")).toHaveText(
      "Backend online. Add FINNHUB_API_KEY in backend/.env.dev to refresh stocks."
    );
    expect(ctx.liveHits).toEqual([]);
    expect(ctx.metricsHits).toEqual([]);
  });

  test("offline status includes the python backend hint", async function ({ page }) {
    const ctx = await preparePage(page, { health: "down" });
    await expect(page.locator("#price-status")).toContainText("Start it with python backend/server.py");
    expect(ctx.liveHits).toEqual([]);
    expect(ctx.metricsHits).toEqual([]);
  });
});
