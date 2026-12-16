// Headless UI test for the Trend Following mode (v0.7) against a fake Bybit API.
// Usage: node tests/trend-ui.test.js
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const path = require("path");
const root = path.resolve(__dirname, "..");
const DAY = 864e5, NOW = Date.UTC(2026, 11, 13, 5, 0);
const base = Array.from({ length: 120 }, (_, i) => 100 - i * 0.02 + 0.3 * Math.sin(i / 3));
const SYMS = {
  BRKUSDT: [...base, 108, 108.5],                       // breakout on the latest close → Entry
  RIDEUSDT: [...base, 108, 110, 113, 116, 118, 119],     // entered earlier → In trade
  FLATUSDT: [...base, 97],                               // nothing
};
function rows(closes) {
  const liveStart = Math.floor(NOW / DAY) * DAY, n = closes.length, out = []; let prev = closes[0];
  closes.forEach((c, i) => { const o = prev; prev = c; out.push([liveStart - (n - 1 - i) * DAY, o, Math.max(o, c) * 1.002, Math.min(o, c) * 0.998, c, 1000, 1e6].map(String)); });
  return out.reverse();
}
(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const failures = [];
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = []; page.on("pageerror", (e) => errs.push(e.message));
  await page.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
  await page.route("https://api.bybit.com/**", (r) => {
    const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams;
    let result;
    if (ep === "instruments-info") result = { list: Object.keys(SYMS).map((s) => ({ symbol: s, status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", priceFilter: { tickSize: "0.01" } })), nextPageCursor: "" };
    else if (ep === "tickers") result = { list: Object.keys(SYMS).map((s) => ({ symbol: s, turnover24h: "5000000" })) };
    else if (ep === "kline") { if (q.get("interval") !== "D") failures.push("non-daily kline requested: " + q.get("interval")); result = { list: SYMS[q.get("symbol")] ? rows(SYMS[q.get("symbol")]) : [] }; }
    r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result, time: NOW }) });
  });
  await page.addInitScript(([now]) => { Date.now = () => now;
    // a Cradle user with an earlier Cradle scan: it must survive switching strategies
    if (!localStorage.getItem("gpth-v1")) localStorage.setItem("gpth-v1", JSON.stringify({ v03: true, enabled: ["4H"], showAll: false, scan: { at: now, complete: true, checked: 1, trending: { Long: 1, Short: 0 }, market: {}, thin: 0, errors: [], alerts: [{ symbol: "CRADUSDT", direction: "Long", entry: "4H", backup: "8H", context: "Daily", grade: "A-grade", stage: "In the zone", nextClose: now + 1e6, bonuses: {}, checks: [], alert: true, trending: true }] } })); }, [NOW]);
  await page.goto("file://" + root + "/index.html");
  if (!/CRAD/.test(await page.textContent("#list"))) failures.push("Cradle list not shown on load");
  await page.click('#stratSwitch [data-strat="trend"]');
  if (!(await page.isHidden("#tfToggles"))) failures.push("timeframe toggles should hide in trend mode");
  await page.click("#scanBtn");
  await page.waitForFunction(() => /Done/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
  let list = await page.textContent("#list");
  // default filters (1 year+ history, $10m turnover) hide these synthetic coins: 122 days, $5m turnover
  if (!/hidden by the filters/.test(list)) failures.push("filters should hide short-history coins: " + list.replace(/\s+/g, " ").slice(0, 200));
  if (!/signal\(s\) hidden by the filters: BRK/.test(list)) failures.push("a filtered-out entry should still be named: " + list.replace(/\s+/g, " ").slice(0, 300));
  await page.click("#optHist"); await page.selectOption("#optTurn", "0");
  list = await page.textContent("#list");
  if (!/Enter long at next open · 1/.test(list) || !/BRK/.test(list)) failures.push("BRK should be the one entry: " + list.replace(/\s+/g, " ").slice(0, 300));
  if (/RIDE/.test(list)) failures.push("in-trade coin should be hidden in Signals only");
  await page.click("#optTp"); if (!/Rescan to apply/.test(await page.textContent("#trendOpts"))) failures.push("TP toggle should ask for a rescan");
  await page.click("#optTp");
  await page.click("#showAll");
  list = await page.textContent("#list");
  if (!/In a trade[^·]*· 1/.test(list) || !/RIDE/.test(list)) failures.push("RIDE should show as in a trade: " + list.replace(/\s+/g, " ").slice(0, 400));
  if (/FLAT/.test(list)) failures.push("FLAT should not be listed");
  await page.click('#list .row[data-sym="BRKUSDT"]');
  const d = await page.textContent("#detail");
  if (!/Take profit/.test(d) || !/40-day closing high/.test(d)) failures.push("entry detail missing plan/checks");
  await page.waitForSelector("#tv canvas", { timeout: 5000 }).catch(() => failures.push("levels chart canvas not drawn"));
  const legend = await page.evaluate(() => !!window.TrendChart);
  if (!legend) failures.push("TrendChart not loaded");
  await page.screenshot({ path: path.join(__dirname, "shot-trend.png") });
  await page.fill("#checkSym", "flat"); await page.click("#checkForm button");
  await page.waitForFunction(() => /Checked FLATUSDT/.test(document.getElementById("progress").textContent), null, { timeout: 15000 });
  if (!/✗ 40-day closing high/.test(await page.textContent("#detail"))) failures.push("FLAT check should fail the breakout");
  await page.click("#chartMode");
  if (await page.$("#tv canvas")) failures.push("TradingView chart toggle should replace the levels chart");
  await page.click("#chartMode"); await page.waitForSelector("#tv canvas", { timeout: 5000 }).catch(() => failures.push("levels chart did not come back"));
  await page.click('#stratSwitch [data-strat="cradle"]');
  if (!/CRAD/.test(await page.textContent("#list"))) failures.push("Cradle scan lost after switching back");
  if (await page.isHidden("#tfToggles")) failures.push("timeframe toggles should be back in Cradle mode");
  await page.reload();
  if (!/CRAD/.test(await page.textContent("#list"))) failures.push("Cradle mode not remembered after reload");
  if (errs.length) failures.push("page errors: " + errs.join(" | "));
  await browser.close();
  console.log(failures.length ? "FAILURES:\n" + failures.join("\n") : "Trend UI test passed");
  process.exit(failures.length ? 1 : 0);
})();
