// Headless test of the backtest page against a fake Bybit serving two real exported charts.
// Usage: node tests/bt-ui.test.js
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const fs = require("fs"), path = require("path");
const root = path.resolve(__dirname, "..");
const fx = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", f)));
const DATA = { HYPERUSDT: fx("HYPERUSDT_16H_2026-12-10-07-09.json"), RENDERUSDT: fx("RENDERUSDT_16H_2026-12-10-07-08.json") };
const NOW = Math.max(...Object.values(DATA).map((d) => d.now));

(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const failures = [];
  let klineCalls = 0;
  for (const vp of [{ name: "desktop", width: 1400, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: vp });
    const errs = []; page.on("pageerror", (e) => errs.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    await page.route("https://api.bybit.com/**", (r) => {
      const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams;
      let result;
      if (ep === "instruments-info") result = { list: Object.keys(DATA).map((s) => ({ symbol: s, status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", priceFilter: { tickSize: "0.0001" } })), nextPageCursor: "" };
      else if (ep === "tickers") result = { list: Object.keys(DATA).map((s) => ({ symbol: s, turnover24h: "5000000" })) };
      else if (ep === "kline") {
        klineCalls++;
        const rows = DATA[q.get("symbol")]?.bybitRows[q.get("interval")] || [];
        const end = q.get("end") ? +q.get("end") : Infinity;
        result = { list: rows.filter((x) => +x[0] <= end).slice(0, +q.get("limit") || 200) };
      }
      r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result, time: NOW }) });
    });
    await page.addInitScript(([now]) => { Date.now = () => now;
      localStorage.setItem("taurian-bt-v1", JSON.stringify({ tfs: ["16H"], months: "3", coins: "50" })); }, [NOW]);
    await page.goto("file://" + root + "/backtest.html");
    const est = await page.textContent("#estimate");
    if (!/pages of candles/.test(est)) failures.push(`${vp.name}: no download estimate (${est})`);
    await page.click("#runBtn");
    await page.waitForFunction(() => /Done/.test(document.getElementById("progress").textContent), null, { timeout: 60000 });
    const res = await page.textContent("#results");
    if (!/Trades taken/.test(res)) failures.push(`${vp.name}: no stats`);
    if (!/Exit plans compared/.test(res)) failures.push(`${vp.name}: no exit plan comparison`);
    const n = await page.$$eval("#tradeRows tr[data-k]", (r) => r.length);
    if (n < 1) failures.push(`${vp.name}: no trades listed`);
    else {
      await page.click("#tradeRows tr[data-k]");
      const d = await page.textContent("#tradeDetail");
      if (!/HYPERUSDT|RENDERUSDT/.test(d)) failures.push(`${vp.name}: trade detail missing`);
      if (!(await page.$("#tradeDetail svg"))) failures.push(`${vp.name}: trade chart missing`);
      await page.click("#mSkip"); await page.fill("#mNote", "test note"); await page.dispatchEvent("#mNote", "change");
      const marks = await page.evaluate(() => JSON.parse(localStorage.getItem("taurian-bt-marks")));
      if (!marks || Object.values(marks)[0].take !== false) failures.push(`${vp.name}: mark not saved`);
    }
    // risk setting change recomputes instantly
    const before = await page.textContent("#results .stat .val");
    await page.fill("#riskPct", "2.6"); await page.press("#riskPct", "Tab");
    const after = await page.textContent("#results .stat .val");
    if (n && before === after) failures.push(`${vp.name}: risk change didn't update the return (${before} → ${after})`);
    // entry setting change re-runs on cached candles (no new downloads)
    const calls = klineCalls;
    await page.fill("#fibMax", "0.5"); await page.press("#fibMax", "Tab");
    await page.waitForFunction(() => /Re-ran/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
    if (klineCalls !== calls) failures.push(`${vp.name}: entry change downloaded again`);
    // compare row click switches plan
    await page.click('#results tr[data-plan="tp1"][data-two="false"]');
    if ((await page.inputValue("#exitPlan")) !== "tp1") failures.push(`${vp.name}: plan row click didn't switch`);
    await page.screenshot({ path: `/tmp/bt-${vp.name}.png`, fullPage: true });
    if (errs.length) failures.push(`${vp.name}: page errors: ${errs.join(" | ")}`);
    console.log(`${vp.name}: ${n} trade rows · ${(await page.textContent("#progress")).trim()}`);
    await page.close();
  }
  // the scanner page still loads cleanly
  const page = await browser.newPage(); const errs = []; page.on("pageerror", (e) => errs.push(e.message));
  await page.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
  await page.goto("file://" + root + "/index.html");
  if (!(await page.$('a[href="backtest.html"]'))) failures.push("scanner: no link to the backtest");
  if (errs.length) failures.push("scanner: page errors " + errs.join(" | "));
  await browser.close();
  console.log(failures.length ? "FAILURES:\n" + failures.join("\n") : "Backtest UI test passed (desktop + phone)");
  process.exit(failures.length ? 1 : 0);
})();
