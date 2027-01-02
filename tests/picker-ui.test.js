// Headless test for picker.html against a fake Bybit. Usage: node tests/picker-ui.test.js [folder of candle exports to use as coins]
const { chromium } = require("/opt/npm-tools/node_modules/playwright"), path = require("path"), fs = require("fs"), zlib = require("zlib"), root = path.join(__dirname, "..");
const MS = { "30": 18e5, "60": 36e5, "120": 72e5, "240": 144e5, "360": 216e5, "720": 432e5, D: 864e5, W: 6048e5 }, coins = {};
let NOW = Date.UTC(2027, 0, 2, 2, 10);
const dir = process.argv[2];
if (dir) for (const f of fs.readdirSync(dir).filter((x) => /USDT_.*\.json$/.test(x))) { const d = JSON.parse(fs.readFileSync(path.join(dir, f))); coins[d.symbol] = (iv) => d.bybitRows[iv] || []; NOW = Math.max(NOW, d.now); }
else {
  const make = (cl) => (iv) => { const s = Math.floor(NOW / MS[iv]) * MS[iv]; let p = cl[0]; return cl.map((c, i) => { const o = p; p = c; return [s - (cl.length - 1 - i) * MS[iv], o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c].map((x, j) => (j ? x.toFixed(2) : String(x))); }).reverse(); };
  const chop = Array.from({ length: 140 }, (_, i) => 200 + Math.sin(i * 1.7) * 0.8), t = [...chop]; let p = t[139]; for (const [n, s] of [[7, -1], [4, 0.9], [9, -1.5]]) for (let i = 0; i < n; i++) t.push(p += s);
  coins.FRESHUSDT = make(t); coins.CHOPUSDT = make(chop);
}
(async () => {
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }), bad = [], ok = (n, c) => { console.log(`  ${c ? "ok  " : "FAIL"} ${n}`); if (!c) bad.push(n); };
  for (const [name, width, height] of [["desktop", 1400, 900], ["phone", 390, 844]]) {
    const pg = await b.newPage({ viewport: { width, height }, acceptDownloads: true }); let down = false; const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route("https://api.bybit.com/**", (r) => { if (down) return r.abort(); const u = new URL(r.request().url()), q = u.searchParams, ep = u.pathname.split("/").pop(); const list = ep === "kline" ? coins[q.get("symbol")](q.get("interval")).slice(0, +q.get("limit")) : Object.keys(coins).map((s) => (ep === "tickers" ? { symbol: s, turnover24h: "5e6" } : { symbol: s, status: "Trading", contractType: "LinearPerpetual", quoteCoin: "USDT", priceFilter: { tickSize: dir ? "0.00001" : "0.01" } })); r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ retCode: 0, result: { list }, time: NOW }) }); });
    await pg.goto("file://" + root + "/picker.html"); await pg.click("#scan"); await pg.waitForFunction(() => /Done at/.test(document.getElementById("progress").textContent));
    const list = await pg.textContent("#list"); if (!dir) { ok(`${name}: new trend listed, chop not`, /FRESH/.test(list) && !/CHOP/.test(list)); await pg.fill("#sym", "chop"); await pg.click("#find button"); ok(`${name}: look-up says why a coin is missing`, /Not shown/.test(await pg.textContent("#detail"))); await pg.click("#list .row"); } else console.log(list);
    ok(`${name}: no sideways scrolling`, await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const [dl] = await Promise.all([pg.waitForEvent("download"), pg.click("#save")]), snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(await dl.path()))), s0 = Object.keys(coins)[0];
    const back = await pg.evaluate(([c]) => window.TTSnapshot.unpack(c.rows["60"], c.tick), [snap.coins[s0]]), orig = coins[s0]("60").slice(0, 600);
    ok(`${name}: snapshot holds every coin and gives back the same candles`, Object.keys(snap.coins).length === Object.keys(coins).length && back.length === orig.length && back.every((x, i) => x.every((v, j) => Math.abs(+v - +orig[i][j]) < 1e-9)));
    await pg.screenshot({ path: `/tmp/picker-${name}.png`, fullPage: true });
    if (name === "desktop") { const before = await pg.textContent("#list"); down = true; await pg.click("#scan"); await pg.waitForFunction(() => /Can't reach/.test(document.getElementById("progress").textContent), null, { timeout: 30000 }); ok("Bybit being down keeps the last list", (await pg.textContent("#list")) === before); }
    ok(`${name}: no script errors`, !errs.length); if (errs.length) console.log(errs); await pg.close();
  }
  await b.close(); console.log(bad.length ? `\n${bad.length} failed` : "\nall passed"); process.exit(bad.length ? 1 : 0);
})();
