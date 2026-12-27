# PaperTrail

[![Tests](https://github.com/milanshaji1/paper-trail/actions/workflows/test.yml/badge.svg)](https://github.com/milanshaji1/paper-trail/actions/workflows/test.yml)

PaperTrail scans about 1,550 US stocks and 50 cryptocurrencies, rates each one from 1 to 5, and
says what price it would wait for before buying. Then it tests its own advice. It replays the rules
over past prices, and it trades them forward with fake money next to an index fund bought on the
same day.

The ratings haven't beaten the index fund. A second strategy, momentum, still comes out ahead, but
most of its lead disappeared once I took the hindsight out.

![The dashboard: the S&P 500 at the top, then twelve stocks with a score, a rating and a price to wait for](docs/screenshot.png)

## What the tests found

The autopilot buys stocks rated 4 or 5 (at low risk, only 5) in an uptrend near their 52-week high.
I dealt 1,486 stocks at random into 200 groups and ran the rules on each group, from
15 October 2025 to 24 December 2026.

| Risk setting | Median return | Median worst fall | Groups that beat SPY | All stocks at once |
| --- | --- | --- | --- | --- |
| High | -0.8% | 16.3% | 40 of 200 | +5.8% |
| Medium | -1.4% | 11.2% | 13 of 200 | -1.2% |
| Low | -0.8% | 7.0% | 5 of 200 | -1.2% |
| SPY, bought and held | +11.1% | 11.6% | | |

The app moves its stop price up behind the 50-day average. At high risk I also tried a looser stop
and one that never moves. They beat SPY in 40 and 51 of the 200 groups, with medians of 0.0% and
+1.4%, which is still well short of the index.

The momentum book holds the 15 stocks that rose most over the past year, not counting the last
month, and picks again every four weeks. These results run from 26 January 2018 to
18 December 2026.

| Stocks it could choose from | Return a year | Worst fall |
| --- | --- | --- |
| Today's S&P 500, as if known in 2018 | 39.6% | 49% |
| The same companies, each one only from the day it joined the index | 15.1% | 49% |
| SPY, bought and held | 11.0% | 32% |

The first row is the mistake a quick backtest makes. Many of these companies joined the index after
their shares had soared, and a rule that buys what has soared gains the most from knowing that
early. Even 15.1% is too kind, because companies that have left the index are still missing. With
the companies dealt into 96 random groups, the middle result was 11.5% a year, and 58 of them beat
SPY.

Every group's figure is in [docs/results](docs/results), with the stocks used and the ones left out.
`npm run backtest:breakout` and `npm run backtest:momentum` work them out again.

### What had to be fixed, and what isn't

1. Stale prices: the momentum book once traded at the last weekly close, which could be more than
   15% away from the market. It now uses the live price.
2. Hindsight in the list: the backtest drew its stocks from that day's leaders, which lead because
   they rose. It now draws them at random from the whole list.
3. Survivorship: the lists are today's index members, so companies that failed or were dropped are
   missing. This isn't fixed. The momentum table measures one part of it.

Dividends are left out for the strategies and for SPY. A trade costs 0.1%, with nothing added for
the gap between buying and selling prices.

## Trading forward

A backtest can always be bent to fit the past, so both strategies also run live, each with a
simulated $100,000. Each book is shown against SPY over the same days. When a rule changes, new
trades count under a new version and the old version's results stay on the page.

Both books trade only while the app is running, and the autopilot buys and sells stocks only while
New York is open. You can also hold something by hand, such as an index fund. Those holdings are
listed apart and don't count towards the autopilot's record.
[docs/autopilot.md](docs/autopilot.md) has the rules in full.

![The backtest panel: the full test first, then a quick check on a random sample](docs/backtest.png)

The quick check in this picture beat SPY by 3.1 points. That was luck: in the full test above it,
40 of 200 random groups beat SPY and the rest didn't.

## Run it

You need [Node.js](https://nodejs.org) 22 or later. Express is the only dependency, and there is no
build step.

```bash
git clone https://github.com/milanshaji1/paper-trail.git
cd paper-trail
npm install
npm start
```

Open http://localhost:4000. Prices appear within a minute and ratings within about five, because
the app asks for price histories slowly. It keeps them, so the next start is faster.

Four sources need no key: CNBC for prices and history, CoinGecko for crypto, Google News for
headlines, and Wikipedia for index members and company summaries. Finnhub and FRED need a free one.
To add settings, copy `.env.example` to `.env`.

| Setting | What it does |
| --- | --- |
| `FINNHUB_API_KEY` | Adds analyst ratings to the score, and the date of the next earnings report |
| `FRED_API_KEY` | Adds US interest rates, inflation and unemployment |
| `COINGECKO_DEMO_KEY` | Raises the request limit for coin prices |
| `PORT` | Uses another port than 4000 |
| `PAPERTRAIL_DATA_DIR` | Keeps the books and saved prices in another folder than `data/` |

The dashboard also opens on a phone on the same network. Only the computer that runs it can reset a
book, trade by hand or change a setting.

## How it works

`server.js` keeps one snapshot in memory. It refreshes stocks every 60 seconds, crypto every 90
seconds and news every 5 minutes, and the page asks only for that snapshot. Each stock's price
history is fetched once after the market closes, at most four at a time.

A rating blends trend, momentum, quality, valuation and risk. If one of them has no data, its weight
goes to the others, and the page shows each part. The entry advice comes from the same figures: a
buy zone, a dip or a breakout to wait for, or a reason to stay out.

| Part | Where |
| --- | --- |
| Prices, coins, news, index members | `lib/cnbc.js`, `lib/crypto.js`, `lib/news.js`, `lib/sp500.js` |
| Indicators, rating, entry advice, outlook | `lib/indicators.js`, `lib/conviction.js`, `lib/outlook.js` |
| The two simulated books | `lib/paper.js`, `lib/momentum.js`, `lib/book.js` |
| Backtests | `lib/backtest.js`, `lib/backtest-daily.js`, `scripts/backtest-breakout.mjs`, `scripts/backtest-momentum.mjs` |
| The page, in plain JavaScript | `public/` |

## Tests

`npm test` runs the suite. GitHub runs it on Node 22 and 24 for every push to `main` and every pull
request. The tests use saved or made-up replies, so they need no network. Among other things they
check that:

- a decision can't see a later price, in either backtest
- a stock split, a missing price or two assets with the same ticker can't corrupt a book
- headlines, names and links from outside can't run as code on the page
- the tables above match the results files

Some tests open the page in Chrome. They are skipped if Chrome isn't installed.

## Two side experiments

The dashboard also shows two watchers that run on GitHub Actions and send alerts to a phone. One
scores Donald Trump's posts and official documents for likely market impact. The other looks for new
crypto tokens whose trading is speeding up.

The token radar loses money. Of 170 simulated trades up to 25 December 2026, 17% made a profit, and
the middle one lost 49.5%. Both watchers run far less often than their schedule asks: 2.8 times a
day in the month before that date. [docs/watchers.md](docs/watchers.md) has the details.

## Limits

- Prices can be 15 minutes late, so this is a tool for research and too slow for day trading.
- The autopilot's backtest covers one stretch of 14 months and says little about other markets.
- The backtests rate stocks on prices alone. Old company figures and analyst ratings aren't
  available, and using today's would be hindsight.
- Nothing here can place an order, and none of it is financial advice.

[MIT licence](LICENSE). [CHANGELOG.md](CHANGELOG.md) lists what changed between versions.
