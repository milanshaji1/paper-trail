# How the two books trade

PaperTrail runs two strategies forward, each with a simulated $100,000. Neither is connected to a
broker, and neither can place an order. This page describes version 2 of the rules of both, in
`lib/paper.js` and `lib/momentum.js`.

## The autopilot

It buys and sells on the dashboard's own ratings and entry advice. You choose how much risk it takes.

| | Low | Medium | High (default) |
| --- | --- | --- | --- |
| Lowest rating it buys | 5 | 4 | 4 |
| Buys in the buy zone | yes | yes | yes |
| Buys a rise above the 52-week high | no | no | yes |
| Size of a position | 5% | 8% | 12% |
| Most positions | 8 | 10 | 12 |
| Most coins | 0 | 3 | 4 |
| Skips a stock that reports within | 7 days | 3 days | never |

Low risk holds no coins because a coin can score 4 at most. High risk buys before an earnings report
but says so on the trade. It never gets to 12 positions: at 12% each, the cash runs out after eight.

### When it buys

- Buy zone: the stock is in an uptrend, within 3% of its 52-week high, and its RSI is between 40
  and 68. An uptrend means the price is above the 50-day average, and that average is above the
  200-day one.
- Breakout: the price passes a 52-week high that it was more than 3% below when the app last looked.
- The best rating comes first, until the positions or the cash run out.
- A stock trades only while New York is open and after its first trade of the day. Coins trade at any
  time.
- A name that was sold isn't bought back for 20 hours, so a price that hovers around its stop can't
  cause a string of trades.
- A new book waits until more than half of the stocks are rated and New York is open. Otherwise it
  would fill up with coins, which load first.

### When it sells

The first of these that applies closes the whole position:

1. The price is at or below the stop. A stock's stop starts at its 50-day average and rises with it,
   but never falls. A coin's stop is 15% below the price paid, and moves up to that price once the
   coin is 10% ahead.
2. The entry advice turns to "avoid".
3. The rating falls to 2 or lower.

### How it keeps score

- Every purchase and sale costs 0.1%.
- Holdings you pin by hand are never sold by the autopilot. They have their own total, and its
  returns, trade sizes and win rate leave them out.
- Each trade records the version of the rules it was opened under. When the rules change, results
  under the old version stay on the page, counted apart.
- Stock splits are worked out from the price history. Until that has settled, the position is left
  alone.

[The backtest](results/breakout.json) runs the same buying, selling and sizing code on daily closing
prices. It leaves out coins, earnings dates, company figures and analyst ratings, because there is no
honest way to know what those said in the past.

## The momentum book

Every 28 days it ranks all the stocks by their return over twelve months, not counting the last
month. It holds the top 15 in equal amounts, sells the ones that dropped out and trims the rest back
to an equal share. There are no stops. If fewer than 1,000 stocks can be ranked, it waits. It trades
at the latest price, which is the last close if New York is shut.

Holding past winners is an old idea, from
[Jegadeesh and Titman (1993)](https://doi.org/10.1111/j.1540-6261.1993.tb04702.x). The last month is
left out because stocks that have just jumped tend to give some of it back.

## Where the books are kept

Both live in `data/` as `paper.json` and `momentum.json`, and survive a restart. A reset first saves
the old book beside it as `paper.backup-<date>.json`. A file that can't be read is kept too, as
`paper.corrupt-<date>.json`, and the app starts a new book.
