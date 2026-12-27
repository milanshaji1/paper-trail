# Forward-test record

The Watch workflow writes this branch. Each line is added once, when the run
that produced it is saved, and never changed. The commits show when.

- `alerts.jsonl`: every alert about a post or an order, and whether it was delivered.
- `opened-trades.jsonl`: every simulated trade as it was opened, before its result was known.
  The memecoin radar opens one for each token it alerts on, unless it holds that token already.
- `closed-trades.jsonl`: every simulated trade with its result.

`loggedAt` is when a line was added here. The first commit copied in what the
state files held at the time, so for those entries it is later than the event.
Times without a date are milliseconds since 1970, UTC.

`rules` is the version of the trading rules a trade was opened under, and a trade
without it is version 1. Results under different versions should not be added
together. The best result on record, BASE on 23 August 2026, was saved with a
price that was not real. `lib/meme/book.js` on the main branch says why it does
not count.
