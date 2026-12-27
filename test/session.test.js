// The New York session clock. Dates come from the exchange's published calendar:
// https://www.nyse.com/markets/hours-calendars
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  nyClock, isTradingDay, isUsMarketOpen, sessionShare, previousSession, lastFinishedSession,
} from "../lib/session.js";

// New York is UTC-5 in winter and UTC-4 in summer.
const winter = (date, time) => Date.parse(`${date}T${time}:00-05:00`);
const summer = (date, time) => Date.parse(`${date}T${time}:00-04:00`);

test("the clock reads New York time in winter and in summer", () => {
  assert.deepEqual(nyClock(Date.parse("2026-12-29T01:30:00Z")), { date: "2026-12-28", minutes: 20 * 60 + 30 });
  assert.deepEqual(nyClock(Date.parse("2026-07-07T13:30:00Z")), { date: "2026-07-07", minutes: 9 * 60 + 30 });
  assert.deepEqual(nyClock(Date.parse("2026-12-28T05:00:00Z")), { date: "2026-12-28", minutes: 0 });
});

test("the market is open from 9:30 to 16:00 on a normal weekday", () => {
  assert.equal(isUsMarketOpen(winter("2026-12-28", "08:58")), false);
  assert.equal(isUsMarketOpen(winter("2026-12-28", "09:29")), false);
  assert.equal(isUsMarketOpen(winter("2026-12-28", "09:30")), true);
  assert.equal(isUsMarketOpen(winter("2026-12-29", "11:00")), true);
  assert.equal(isUsMarketOpen(winter("2026-12-28", "15:59")), true);
  assert.equal(isUsMarketOpen(winter("2026-12-28", "16:00")), false);
  assert.equal(isUsMarketOpen(summer("2026-07-07", "09:30")), true);
});

test("the market is shut on weekends and holidays", () => {
  assert.equal(isUsMarketOpen(winter("2026-12-26", "11:00")), false, "Saturday");
  assert.equal(isUsMarketOpen(winter("2026-12-27", "11:00")), false, "Sunday");
  assert.equal(isUsMarketOpen(winter("2026-12-25", "11:00")), false, "Christmas Day");
});

test("Christmas Eve 2026 closes at 1 pm", () => {
  assert.equal(isUsMarketOpen(winter("2026-12-24", "12:59")), true);
  assert.equal(isUsMarketOpen(winter("2026-12-24", "13:00")), false);
});

test("every published holiday from 2026 to 2028 is a day off, and only those", () => {
  const holidays = [
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
    "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
  ];
  const off = [];
  for (let t = Date.UTC(2026, 0, 1); t <= Date.UTC(2028, 11, 31); t += 864e5) {
    const d = new Date(t);
    const date = d.toISOString().slice(0, 10);
    const weekday = d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
    if (!weekday) assert.equal(isTradingDay(date), false, `${date} is a weekend`);
    else if (!isTradingDay(date)) off.push(date);
  }
  assert.deepEqual(off, holidays);
});

test("every published early close ends at 1 pm", () => {
  for (const date of ["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]) {
    const offset = date.slice(5, 7) === "07" ? summer : winter;
    assert.equal(isUsMarketOpen(offset(date, "12:59")), true, `${date} before 1 pm`);
    assert.equal(isUsMarketOpen(offset(date, "13:00")), false, `${date} at 1 pm`);
  }
});

test("the share of the session that has passed", () => {
  assert.equal(sessionShare(winter("2026-12-28", "08:57")), null, "before the open nothing has traded");
  assert.equal(sessionShare(winter("2026-12-28", "12:45")), 0.5);
  assert.equal(sessionShare(winter("2026-12-24", "11:15")), 0.5, "half of a short session");
  assert.equal(sessionShare(winter("2026-12-28", "18:00")), 1, "after the close the day's volume is complete");
  assert.equal(sessionShare(winter("2026-12-26", "11:00")), 1, "on a Saturday the volume shown is Friday's");
});

test("the previous session skips weekends and holidays", () => {
  assert.equal(previousSession("2026-12-29"), "2026-12-28");
  assert.equal(previousSession("2026-12-28"), "2026-12-24", "over Christmas and a weekend");
  assert.equal(previousSession("2026-12-26"), "2026-12-24");
});

test("the last finished session changes at the close", () => {
  assert.equal(lastFinishedSession(winter("2026-12-28", "15:59")), "2026-12-24");
  assert.equal(lastFinishedSession(winter("2026-12-28", "16:00")), "2026-12-28");
  assert.equal(lastFinishedSession(winter("2026-12-26", "11:00")), "2026-12-24");
  assert.equal(lastFinishedSession(winter("2026-12-28", "16:30"), 60), "2026-12-24", "waits an hour for the final bar");
  assert.equal(lastFinishedSession(winter("2026-12-28", "17:00"), 60), "2026-12-28");
});
