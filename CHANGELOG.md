# Changelog

## 1.1.0 (27 December 2026)

This version needs Node.js 22 or later.

If you pinned an Australian share other than VAS.AX in an earlier version, close it and pin it
again. It was booked as if its price were in US dollars.

### Both simulated books

- Both start version 2 of their rules. Results from version 1 stay on the page, counted apart.
- The autopilot can buy a breakout. The old rule asked for a price that its own entry advice ruled
  out, so it never could.
- The autopilot chooses from every scanned stock, where it used to see only the day's lists. It buys
  and sells stocks only while New York is open, and waits 20 hours before buying back a name it sold.
- Holdings pinned by hand no longer count in the autopilot's return, win rate or trade sizes, and
  you can close them.
- Each book is compared with SPY over the same days.
- Coins and stocks that share a ticker no longer share a price.
- Stock splits are followed.
- The momentum book waits if too few stocks could be ranked.
- A reset saves a copy of the old book first, and a damaged file is kept. Only the computer that
  runs the app can change a book.

### Backtests

- The full results are in `docs/results`, and `npm run backtest:breakout` and
  `npm run backtest:momentum` work them out again.
- The momentum test also counts each stock only from the day it joined the index, which removes most
  of the lead it seemed to have.
- The check inside the app draws its stocks at random and reports the middle of 20 samples. It used
  to test that day's leaders once.

### Dashboard

- Headlines, names and links from outside are shown as text and can't run as code.
- Every control works with a keyboard and has a name for screen readers. The page fits a phone.
- Alerts for breakouts and dips can go off.
- Every scanned stock gets a rating, and shows the same one everywhere.

### Watchers

- News about cuts to interest rates, taxes and drug prices is read the right way round.
- An alert says how old the post is, skips a repeat, and is tried again if Telegram was down.
- The token radar follows each simulated trade through five-minute prices, rejects a token whose
  safety report lacks a check, and leaves out one trade that was saved at an impossible price.
- `djt-history` is a new branch that keeps every alert and trade, and is only ever added to.

### Settings

- `PAPERTRAIL_DATA_DIR` moves the books and saved prices to another folder.

## 1.0.0 (28 July 2026)

First version under the name PaperTrail.
