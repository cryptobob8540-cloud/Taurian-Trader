// Headless UI test for Taurian Trader v0.3 against a fake Bybit API.
// Usage: node ui.test.js /path/to/taurian-trader
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const path = require("path");
const root = path.resolve(process.argv[2]);
const IV = { "5": 3e5, "15": 9e5, "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, "D": 864e5, "W": 6048e5 };
const NOW = Date.UTC(2026, 11, 2, 15, 7);

function cleanCloses() {
  const cl = []; let p = 100;
  for (let i = 0; i < 40; i++) cl.push(p += 0.4);
  for (let k = 0; k < 7; k++) { for (let i = 0; i < 7; i++) cl.push(p += k === 6 ? 1.3 : 1); for (let i = 0; i < 4; i++) cl.push(p -= 0.9); } /* last leg a bit stronger: genuinely convergent MACD (v0.10.3, no allowance) */
  cl.splice(cl.length - 2, 2); // live candle is the 2nd pullback candle → Approaching
  return cl;
}
function choppyCloses() { const cl = []; let p = 100, s = 9; for (let i = 0; i < 300; i++) { s = (s * 16807) % 2147483647; cl.push(p += 0.05 + (s / 2147483647 - 0.5) * 3); } return cl; }
function rows(closes, iv, wick, limit) {
  const ms = IV[iv], liveStart = Math.floor(NOW / ms) * ms, n = Math.min(closes.length, limit);
  const cl = closes.slice(-n), out = []; let prev = cl[0];
  cl.forEach((c, i) => { const o = prev; prev = c; out.push([String(liveStart - (n - 1 - i) * ms), o, Math.max(o, c) + wick, Math.min(o, c) - wick, c, 1000, 1e6].map(String)); });
  return out.reverse();
}
const SYMS = { GOODUSDT: () => cleanCloses(), CHOPUSDT: () => choppyCloses() };

(async () => {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const failures = [];
  for (const vp of [{ name: "desktop", width: 1400, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: vp });
    const errs = [], endSeen = []; page.on("pageerror", (e) => errs.push(e.message));
    await page.route("**/s3.tradingview.com/**", (r) => r.fulfill({ body: "" }));
    await page.route("https://api.bybit.com/**", (r) => {
      const u = new URL(r.request().url()), ep = u.pathname.split("/").pop(), q = u.searchParams;
      if (ep === "kline" && q.get("end")) endSeen.push(+q.get("end"));
      let result;
      if (ep === "instruments-info") result = { list: Object.keys(SYMS).map((s) => ({ symbol: s, status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", priceFilter: { tickSize: "0.01" } })), nextPageCursor: "" };
      else if (ep === "tickers") result = { list: Object.keys(SYMS).map((s) => ({ symbol: s, turnover24h: "5000000" })) };
      else if (ep === "kline") { const s = q.get("symbol"); result = { list: SYMS[s] ? rows(SYMS[s](), q.get("interval"), s === "CHOPUSDT" ? 1.2 : 0.15, +q.get("limit") || 200) : [] }; }
      r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result, time: NOW }) });
    });
    await page.addInitScript(([now]) => { const D = Date; Date.now = () => now; // fixed clock
      // a returning user from v0.2 with 15m off
      if (!localStorage.getItem("gpth-v1")) localStorage.setItem("gpth-v1", JSON.stringify({ enabled: ["30m", "1H", "2H", "4H"], showAll: true })); }, [NOW]);
    await page.goto("file://" + root + "/index.html");
    const on15 = await page.getAttribute('#tfToggles [data-tf="15m"]', "aria-pressed");
    if (on15 !== "true") failures.push(`${vp.name}: 15m not switched on for a returning user (${on15})`);
    await page.click("#scanBtn");
    await page.waitForFunction(() => /Done/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
    const list = await page.textContent("#list");
    if (!/GOOD/.test(list)) failures.push(`${vp.name}: clean coin not alerted. List: ${list.slice(0, 300)}`);
    if (/CHOP/.test(list)) failures.push(`${vp.name}: choppy coin alerted`);
    const rowsN = await page.$$eval("#list .row", (r) => r.length);
    if (rowsN) { await page.click("#list .row"); const d = await page.textContent("#detail"); if (!/Liquid/.test(d)) failures.push(`${vp.name}: liquidity line missing in detail`); if (!/Approaching/.test(d)) failures.push(`${vp.name}: expected Approaching stage`); }
    // check any chart on the choppy coin
    await page.fill("#checkSym", "chop"); await page.selectOption("#checkTf", "4H"); await page.click("#checkForm button");
    await page.waitForFunction(() => /Checked CHOPUSDT/.test(document.getElementById("progress").textContent), null, { timeout: 15000 });
    const d2 = await page.textContent("#detail");
    if (!/Not an alert/.test(d2)) failures.push(`${vp.name}: choppy check should say Not an alert`);
    // v0.9.3: "As of" date on Check any chart fetches candles ending then (older examples)
    if (endSeen.length) failures.push(`${vp.name}: end= sent without an As-of date`);
    await page.fill("#checkAt", "2026-10-31T23:00"); await page.click("#checkForm button[type=submit]");
    await page.waitForFunction(() => /Checked CHOPUSDT 4H as of/.test(document.getElementById("progress").textContent), null, { timeout: 15000 });
    const want = await page.evaluate(() => new Date("2026-10-31T23:00").getTime());
    if (!endSeen.length || endSeen.some((e) => e !== want)) failures.push(`${vp.name}: As-of check didn't fetch candles ending at the chosen time (${endSeen.slice(0, 3)} vs ${want})`);
    await page.click("#checkAtClear"); if (await page.inputValue("#checkAt")) failures.push(`${vp.name}: Now button didn't clear the date`);
    await page.screenshot({ path: path.join(__dirname, `shot-${vp.name}.png`), fullPage: vp.name === "phone" });
    if (errs.length) failures.push(`${vp.name}: page errors: ${errs.join(" | ")}`);
    console.log(`${vp.name}: list = ${list.replace(/\s+/g, " ").trim().slice(0, 160)}`);
    await page.close();
  }
  await browser.close();
  console.log(failures.length ? "FAILURES:\n" + failures.join("\n") : "UI test passed (desktop + phone)");
  process.exit(failures.length ? 1 : 0);
})();
