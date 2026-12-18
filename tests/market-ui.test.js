// v0.10.0: market choice — Crypto perps (default), TradFi (stock/commodity… perps + xStock spot), Spot pairs.
// Usage: node tests/market-ui.test.js .
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const path = require("path"), fs = require("fs"), http = require("http");
const root = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => { const p = path.join(root, decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "") || "index.html"); if (!p.startsWith(root) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" }); fs.createReadStream(p).pipe(res); });
const LINEAR = [["BTCUSDT", "", "USDT", "BTC"], ["NEWUSDT", "innovation", "USDT", "NEW"], ["TSLAUSDT", "stock", "USDT", "TSLA"], ["XAUUSDT", "commodity", "USDT", "XAU"], ["BTCUSDC", "", "USDC", "BTC"], ["ONLYUSDC", "", "USDC", "ONLY"]];
const SPOT = [["BTCUSDT", "", "USDT", "BTC"], ["SPOTONLYUSDT", "", "USDT", "SPOTONLY"], ["TSLAXUSDT", "xstocks", "USDT", "TSLAX"]];
(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); const BASE = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const page = await browser.newPage(); const failures = []; let klines = [];
  await page.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
  await page.route("https://api.bybit.com/**", (r) => {
    const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams, cat = q.get("category");
    let result;
    if (ep === "instruments-info") result = { list: (cat === "spot" ? SPOT : LINEAR).map(([s, t, q, b]) => ({ symbol: s, symbolType: t, baseCoin: b || s.replace("USDT", ""), status: "Trading", contractType: "LinearPerpetual", quoteCoin: q || "USDT", priceFilter: { tickSize: "0.01" } })), nextPageCursor: "" };
    else if (ep === "tickers") result = { list: (cat === "spot" ? SPOT : LINEAR).map(([s]) => ({ symbol: s, turnover24h: "5000000" })) };
    else { klines.push(`${cat}:${q.get("symbol")}`); result = { list: [] }; }
    r.fulfill({ contentType: "application/json", body: JSON.stringify({ retCode: 0, time: Date.now(), result }) });
  });
  page.on("pageerror", (e) => failures.push("page error: " + e.message));
  await page.goto(BASE + "/index.html"); await page.waitForTimeout(500);
  const scanned = async () => { klines = []; await page.click("#scanBtn"); await page.waitForFunction(() => !document.getElementById("scanBtn").disabled, null, { timeout: 30000 }); return [...new Set(klines)].sort(); };
  const expect = (got, want, label) => { if (JSON.stringify(got) !== JSON.stringify(want.sort())) failures.push(`${label}: got ${got.join(",")} want ${want.join(",")}`); };
  expect(await scanned(), ["linear:BTCUSDT", "linear:NEWUSDT"], "default = crypto perps only (TradFi split off)");
  await page.click('#mktToggles [data-mkt="tradfi"]');
  expect(await scanned(), ["linear:BTCUSDT", "linear:NEWUSDT", "linear:TSLAUSDT", "linear:XAUUSDT"], "crypto + TradFi perps");
  await page.click('#mktToggles [data-mkt="spot"]'); await page.click('#mktToggles [data-mkt="perp"]'); await page.click('#mktToggles [data-mkt="tradfi"]');
  expect(await scanned(), ["spot:BTCUSDT", "spot:SPOTONLYUSDT"], "spot only (no xStocks without TradFi)");
  await page.click('#mktToggles [data-mkt="perp"]');
  expect(await scanned(), ["linear:BTCUSDT", "linear:NEWUSDT", "spot:SPOTONLYUSDT"], "perps + spot: spot pairs that have a perp are skipped");
  await page.click('#mktToggles [data-mkt="usdc"]');
  expect(await scanned(), ["linear:BTCUSDT", "linear:NEWUSDT", "linear:ONLYUSDC", "spot:SPOTONLYUSDT"], "USDC perps: only coins without a USDT perp being scanned");
  await page.click('#mktToggles [data-mkt="perp"]');
  expect(await scanned(), ["linear:BTCUSDC", "linear:ONLYUSDC", "spot:SPOTONLYUSDT"], "USDC + spot without USDT perps");
  await page.click('#mktToggles [data-mkt="perp"]'); await page.click('#mktToggles [data-mkt="usdc"]');
  await page.click('#mktToggles [data-mkt="spot"]'); await page.click('#mktToggles [data-mkt="perp"]'); // last one can't be switched off
  if (await page.getAttribute('#mktToggles [data-mkt="perp"]', "aria-pressed") !== "true") failures.push("all markets could be switched off");
  await page.reload(); await page.waitForTimeout(300);
  if (await page.getAttribute('#mktToggles [data-mkt="perp"]', "aria-pressed") !== "true" || await page.getAttribute('#mktToggles [data-mkt="tradfi"]', "aria-pressed") !== "false") failures.push("market choice not remembered");
  await browser.close(); server.close();
  if (failures.length) { console.log("FAIL\n" + failures.join("\n")); process.exit(1); }
  console.log("market UI: all passed");
})();
