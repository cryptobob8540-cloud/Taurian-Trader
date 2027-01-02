# Strategy: Trend Following v2 (daily breakout, exits on touch) — ON STANDBY

**Change from v1 (owner, 2 Jan 2027):** the trade closes the moment price hits the take profit or the 20-day low line. v1 waited for a daily close below the line and sold at the next open. Everything else is the same.

**The results table below was measured with v1's exit.** Re-run the Trend backtest page for v2 numbers.

**Status:** modestly profitable in testing, not traded. Kept on standby while other strategies are explored (owner, 31 Dec 2026).
**Origin:** rebuild of "The Inspired Traders Trend Following Strategy" (RhysSharman, TradingView), fitted to its published BTCUSDT 1D trade list (21/21 entries, 20/21 exits match). Tested in Taurian Trader's Trend backtest page (v0.13.6).

## Rules

**Timeframe:** daily candles (Bybit daily close = 11:00 am Melbourne). Long only.

**Entry** (all at the daily close, fill at the next day's open):
1. Close is above the highest close of the previous 39 days (a 40-day closing high).
2. Close is above the 50-day simple moving average.
3. At least 9 days since this coin's last exit.
4. **Market filter:** BTC's daily close is above its own 200-day SMA. (No new trades while BTC is below it; open trades carry on.)
5. **Coins:** only the top 30–50 Bybit USDT perps by average daily turnover over the last 30 days (at the time of the signal, not today's list).
6. The coin has at least 365 days of history.

**Exit — Half + ride** (best overall in testing):
- Sell **half** with a limit order at **+100%** from the entry price (it can fill on the entry day).
- Sell the **rest** the moment price hits the 20-day low line (lowest close of the previous 19 days), with a stop order resting there. If a day opens below the line, it fills at that open.
- If one daily candle hits both levels, the backtest assumes the stop came first.
- Alternative on the Top 30 only: no take profit, exit everything at the 20-day closing low (about the same result).

**Sizing and risk:**
- **0.75% risk per trade** (1% at most). Position size = balance × risk % ÷ 20%. At 0.75% that's 3.75% of the balance per trade.
- **Max 20 trades open**, total exposure no more than 100% of the account (no leverage).
- **1x only.** 26% of trades dip more than 20% below entry before ending; at 5x about 1 in 4 trades would be liquidated.
- The stop is the 20-day low line, which can sit well below the entry, so a trade **can still lose more than the risk %**. (v1 had no stop in the market; its worst dip was −91%.)

## Test results (full Bybit history to 29 Dec 2026, about 5.6 years, fees included, no funding)

Top N by turnover **at the time**, 20 open, 1% risk, 1x:

| Setup | Exit | A year | Biggest drawdown | Worst losing streak |
|---|---|---|---|---|
| Top 30, no filter | Half + ride | +6% | 31.2% | 27 |
| **Top 30, BTC > 200-day** | 20-day low | **+10%** | **23.5%** | 18 |
| **Top 30, BTC > 200-day** | Half + ride | **+9%** | **23.5%** | 18 |
| **Top 50, BTC > 200-day** | Half + ride | **+10%** | **25.9%** | 16 |
| Top 50, BTC > 200-day, **0.75% risk** | Half + ride | +8% | 19.9% | 16 |
| Top 100, BTC > 200-day | Half + ride | +6% | 37.9% | 20 |
| Top 150, BTC > 200-day | Half + ride | 0% | 49.7% | 18 |

Raw signal stats, all coins, BTC > 200-day filter, +100% TP: profit factor 1.70 (1.30 without the filter), +6.3% average per trade, win rate 37%.

**What the tests showed:**
- Ranking coins by **today's** turnover made results look far better than they were (Top 30, +100% TP: +15% a year with hindsight vs +3% without). Always rank at the time.
- The **BTC 200-day filter** was the one change that held up: roughly double the yearly return and 8–10 points less drawdown. 50- and 100-day filters helped less.
- **Bigger coins work better.** Going past the top 50 adds drawdown without adding return.
- **Above 1% risk, returns fall** (the account fills up and losses compound).
- Long flat periods are normal (e.g. 2021–2023, most of 2025) while the filter keeps you out.

**Expect real results to be lower** (funding fees, coins that were delisted are missing from the data, slippage): roughly **+5–8% a year with drawdowns around 25%**.

## If it's ever traded
- Bybit sub-account holding only the money for this strategy; API key with trade permission only, no withdrawals, IP-locked.
- A daily scheduled job just after 11:00 am Melbourne: check the filter and signals, buy at market, place the +100% limit for half, check 20-day-low exits. Daily report and a kill switch.
- Testnet first, then a small real amount, compared against the backtest before scaling up.

## Open ideas (not tested yet)
- Compare against holding BTC with a profit-taking rule.
- Spot instead of perps (no funding fees).
- Profits from perp trades rolled into spot holds until +100% (owner idea, 31 Dec; needs the delisted-coin caveat in mind).
