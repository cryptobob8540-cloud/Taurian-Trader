// Headless test of the Trend Following backtest page against a fake Bybit. Usage: node tests/trendbt-ui.test.js
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const path = require("path"), root = path.resolve(__dirname, "..");
const DAY = 864e5, NOW = Date.UTC(2026, 11, 30, 12);
function series(seed) { // ~3 years of daily candles with a few trends, newest first like Bybit
  const out = []; let p = 1; const n = 1100;
  for (let i = 0; i < n; i++) { const ph = Math.floor((i + seed * 37) / 90) % 4; p *= ph === 1 ? 1.02 : ph === 3 ? 0.985 : 1 + Math.sin(i) * 0.004;
    const t = NOW - (n - i) * DAY - (NOW % DAY); out.push([String(t), String(p * 0.995), String(p * 1.02), String(p * 0.98), String(p), "1", String(1e6 * seed)]); }
  return out.reverse();
}
const DATA = { AAAUSDT: series(1), BBBUSDT: series(2), CCCUSDT: series(3), BTCUSDT: series(4) };
(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const failures = [];
  for (const vp of [{ name: "desktop", width: 1400, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: vp });
    const errs = []; page.on("pageerror", (e) => errs.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    let kl = 0;
    await page.route("https://api.bybit.com/**", (r) => {
      const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams; let result;
      if (ep === "instruments-info") result = { list: Object.keys(DATA).map((s) => ({ symbol: s, status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", symbolType: "" })), nextPageCursor: "" };
      else if (ep === "tickers") result = { list: Object.keys(DATA).map((s) => ({ symbol: s, turnover24h: "5000000" })) };
      else if (ep === "kline") { kl++; const end = q.get("end") ? +q.get("end") : Infinity; result = { list: DATA[q.get("symbol")].filter((x) => +x[0] <= end).slice(0, 1000) }; }
      r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result, time: NOW }) });
    });
    await page.addInitScript(([now]) => { Date.now = () => now; }, [NOW]);
    await page.goto("file://" + root + "/trend-backtest.html");
    await page.click("#runBtn");
    await page.waitForFunction(() => /Done/.test(document.getElementById("progress").textContent), null, { timeout: 60000 });
    const res = await page.textContent("#results");
    for (const w of ["Exits compared", "+100% TP", "20-day low", "Half + ride", "without the top 3", "Worst losing streak", "Worst dip from entry", "Liquidated at 1x"]) if (!res.includes(w)) failures.push(`${vp.name}: missing "${w}"`);
    if (kl < 6) failures.push(`${vp.name}: expected 2 pages per coin, got ${kl} kline calls`);
    const rows = await page.$$eval("#tradeRows tr[data-k]", (r) => r.length);
    if (rows < 1) failures.push(`${vp.name}: no trades listed`);
    if (!(await page.$("#results svg polyline"))) failures.push(`${vp.name}: no profit curve`);
    await page.click('[data-mode="tp100"]');
    if ((await page.getAttribute('[data-mode="tp100"]', "aria-pressed")) !== "true") failures.push(`${vp.name}: mode tab didn't switch`);
    const before = await page.textContent(".cmp"); const calls = kl;
    await page.fill("#takerPct", "0.5"); await page.press("#takerPct", "Tab");
    if ((await page.textContent(".cmp")) === before) failures.push(`${vp.name}: fee change didn't update`);
    if (kl !== calls) failures.push(`${vp.name}: settings change downloaded again`);
    const c0 = await page.textContent(".cmp");
    await page.selectOption("#btcSma", "200");
    if (!/Market filter on/.test(await page.textContent("#results"))) failures.push(`${vp.name}: market filter note missing`);
    if ((await page.textContent(".cmp")) === c0) failures.push(`${vp.name}: market filter didn't change the results`);
    await page.selectOption("#btcSma", "0");
    await page.selectOption("#leverage", "10");
    if (!/Liquidated at 10x/.test(await page.textContent(".cmp"))) failures.push(`${vp.name}: leverage change didn't update`);
    await page.selectOption("#leverage", "1");
    const acct = await page.textContent("#acct");
    if ((await page.$$eval("#acctCmp tbody tr", (r) => r.length)) !== 3) failures.push(`${vp.name}: summary table should have 3 exits`);
    if (!/All three exits, your settings/.test(acct) || !/20 open|5 open/.test(acct)) failures.push(`${vp.name}: summary heading/settings line missing`);
    for (const w of ["End balance", "Biggest drawdown", "Risk per trade, same rules", "Trades taken"]) if (!acct.includes(w)) failures.push(`${vp.name}: account missing "${w}"`);
    const a1 = await page.textContent("#acct .stat .val"); const c2 = kl;
    await page.fill("#riskPct", "3"); await page.press("#riskPct", "Tab");
    if ((await page.textContent("#acct .stat .val")) === a1) failures.push(`${vp.name}: risk change didn't update the account`);
    if (kl !== c2) failures.push(`${vp.name}: account change downloaded again`);
    await page.selectOption("#topN", "30"); await page.selectOption("#rankBy", "today");
    if (!/top 30 today/.test(await page.textContent("#acct"))) failures.push(`${vp.name}: rankBy didn't apply`);
    await page.selectOption("#rankBy", "then");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    if (wide) failures.push(`${vp.name}: page scrolls sideways`);
    await page.locator("#acct").screenshot({ path: path.join(__dirname, `shot-trendbt-${vp.name}.png`) });
    if (errs.length) failures.push(`${vp.name}: page errors: ${errs.join(" | ")}`);
    await page.close();
  }
  await browser.close();
  if (failures.length) { console.log("Trend backtest UI test FAILED:\n  " + failures.join("\n  ")); process.exit(1); }
  console.log("Trend backtest UI test passed (desktop + phone)");
})();
