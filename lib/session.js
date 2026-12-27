// When New York is trading. CNBC's own market flag cannot be used for this: it says
// "regular market" for many quotes at night and on holidays.
//
// Holidays and 1 pm closes are the exchange's published dates for 2026 to 2028
// (https://www.nyse.com/markets/hours-calendars). Add 2029 when it is announced.

const HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19",
  "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
]);
const EARLY_CLOSES = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);

const OPEN = 9 * 60 + 30;
const closeOf = (date) => (EARLY_CLOSES.has(date) ? 13 : 16) * 60;

const NEW_YORK = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

// The date in New York and the minutes since midnight there.
export function nyClock(now = Date.now()) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export function isTradingDay(date) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !HOLIDAYS.has(date);
}

export function isUsMarketOpen(now = Date.now()) {
  const { date, minutes } = nyClock(now);
  return isTradingDay(date) && minutes >= OPEN && minutes < closeOf(date);
}

// How much of today's session has passed, from 0 to 1. Null before the open on a
// trading day. Otherwise 1, because the volume on show is a complete session's.
export function sessionShare(now = Date.now()) {
  const { date, minutes } = nyClock(now);
  if (!isTradingDay(date)) return 1;
  if (minutes < OPEN) return null;
  return Math.min(1, (minutes - OPEN) / (closeOf(date) - OPEN));
}

// The trading day before `date`.
export function previousSession(date) {
  const d = new Date(`${date}T00:00:00Z`);
  let day;
  do {
    d.setUTCDate(d.getUTCDate() - 1);
    day = d.toISOString().slice(0, 10);
  } while (!isTradingDay(day));
  return day;
}

// The newest session that ended at least `delay` minutes ago.
export function lastFinishedSession(now = Date.now(), delay = 0) {
  const { date, minutes } = nyClock(now);
  return isTradingDay(date) && minutes >= closeOf(date) + delay ? date : previousSession(date);
}
