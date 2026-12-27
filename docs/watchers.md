# The two watchers

These are side experiments. Both run on GitHub Actions, send alerts to a phone through Telegram and
fill two panels on the dashboard. The dashboard works without them, and nothing they do places an
order.

They are slow. The schedule asks for a run every 5 minutes, but GitHub drops most of those when it
is busy. In the 30 days to 25 December 2026 the watchers ran 85 times: 2.8 a day, with a median gap
of 7.0 hours and a longest one of 26.1 hours. So an alert says what happened, usually too late to
trade on. `node scripts/watch-cadence.js` prints the current figures.

## Memecoin radar

It looks for new tokens whose trading is speeding up, before they are widely talked about. Every
alert also opens a simulated trade, so there is a record of whether it works.

It doesn't. These are the trades from 11 August to 25 December 2026:

| | Trades | Made money | Median |
| --- | --- | --- | --- |
| All | 170 | 17% | -49.5% |
| Higher score | 52 | 13% | -58.7% |
| Lower score | 118 | 19% | -48.0% |

The average trade lost 31.9%, the best made 371.2% and the worst lost everything. A higher score did
worse than a lower one, so the score isn't picking winners. One more trade, in a token called BASE,
is left out because its recorded price wasn't real. The dashboard lists it apart, with the reason.
`node scripts/meme-scorecard.js` prints the current record.

All of those trades were made under version 1 of the rules, which looked at prices only when the
watcher ran. Version 2 follows each trade through the five-minute prices of its own pool, and had no
finished trades on that date. Results under the two are never added together.

### How a token gets an alert

1. The radar reads new and trending pools on Solana and Base from GeckoTerminal. It also checks
   which tokens are paying DexScreener for promotion, and how often each one is mentioned on 4chan's
   /biz/ board.
2. It compares the last 5 and 15 minutes with the hour before: volume, number of buyers, and the
   balance of buying and selling. A pool less than an hour old is compared over its own age, and one
   under five minutes old has nothing to compare yet. Paid promotion counts against a token.
3. At 45 points a token can get an alert, and 65 points is the higher score.
4. The 12 highest scorers of each run go through a safety check, and only a token that passes gets an
   alert. The others are logged as unchecked. The limit of 12 keeps within what the free services
   allow.

The safety check is pass or fail. It uses [RugCheck](https://rugcheck.xyz) on Solana and
[GoPlus](https://gopluslabs.io) on Base. A token fails if more of it can be created, if transfers can
be frozen or paused, if it can't be sold, or if it takes more than 10% of a sale in tax. It also needs
$15,000 in its pool and 50 holders, and no more than 60% may sit with the ten largest. On Base, a
report with one of the main checks missing is a fail too. The dashboard lists what was rejected and
why.

### How a simulated trade ends

It closes when the price falls 40%, when it rises 150%, or after 48 hours, whichever comes first. If
one five-minute candle reaches both prices, it counts as the loss. Each trade is charged 3% on each
side, because a small pool doesn't fill at the quoted price.

## Trump posts and official documents

It reads three public sources, none of which needs a key: Donald Trump's Truth Social posts through
[CNN's archive](https://ix.cnn.io/data/truth-social/truth_archive.json), the White House's
[presidential actions](https://www.whitehouse.gov/presidential-actions/) and the
[Federal Register](https://www.federalregister.gov/developers/api/v1). It doesn't read X.

Each item gets up to 100 points from fixed rules, so every score can be traced to its reasons:

| Part | Most points | What earns them |
| --- | --- | --- |
| Mechanism | 40 | It names something that moves prices: tariffs, interest rates, export controls, sanctions, drug prices |
| Names | 25 | It names a company, a product or a country |
| Commitment | 15 | "I am imposing a 50% tariff" scores more than "we're thinking about tariffs" |
| Detail | 10 | It gives a rate, an amount or a date |
| Novelty | 10 | It isn't a line that keeps coming back |

An alert needs 40 points, and 70 counts as high. In the 90 days to 25 December 2026 that made 45
alerts from Truth Social, about one every two days, and 2 of them were high.
`node scripts/djt-calibrate.js` repeats the count over the whole archive of about 38,500 posts.

Every alert starts with how old the post is, and says "Late" first if that is over an hour. Then it
says what happened and who is exposed. A post that says "I am imposing a 50% Tariff on Copper,
effective August 1." reads:

> Trump posted a tariff measure on copper at 50%, stated as a firm commitment. On the stated
> mechanism that is a tailwind for FCX and SCCO and a headwind for CAT, BA, GE and HON (+4 more).

When the wording doesn't show which way a measure goes, the alert says so and names nobody as helped
or hurt. It describes exposure and never predicts a price.

A post that only repeats an alert from the past week is skipped, unless it has a new name or number.
An alert that Telegram didn't accept is kept and tried again for up to 48 hours.

A contract address or a link to a token launch skips the scoring. That has happened three times in
the whole archive: the $TRUMP launch, its repost and $MELANIA.

## Run them yourself

Both commands print what they would send, and write nothing:

```bash
node scripts/djt-watch.js --dry-run
```

```bash
node scripts/meme-watch.js --dry-run --show-all
```

For alerts on your phone, create a bot with [@BotFather](https://t.me/BotFather), copy its token, and
run the setup script. It checks the token, finds your chat, saves both to `.env` and sends a test.

```bash
node scripts/telegram-setup.js --from-clipboard
```

To run them on GitHub, save the same two values as repository secrets. `.env.example` lists the
limits you can change.

## Where the record is kept

GitHub keeps no files between runs, so the watchers save theirs to two branches. `djt-data` holds
the latest state, which the dashboard reads. `djt-history` holds one line for every alert, every
trade as it was opened and every trade as it ended. Lines are only ever added to it, so its commits
show what was on record before each result was known.
