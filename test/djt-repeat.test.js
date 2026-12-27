import test from "node:test";
import assert from "node:assert/strict";
import { repeats, repeatCheck } from "../lib/djt/repeat.js";

const STEEL =
  "I have instructed my Secretary of Commerce to add an additional 25% Tariff on all STEEL and ALUMINUM " +
  "coming into the United States from Canada, starting on August 1. Thank you for your attention to this matter!";

test("a repost says nothing new", () => {
  assert.ok(repeats(STEEL, STEEL));
  // The archive welds the handle or the link to the first word of the post.
  assert.ok(repeats(`RT @realDonaldTrump${STEEL}`, STEEL));
  assert.ok(repeats(`RT: https://truthsocial.com/users/realDonaldTrump/statuses/117683175541431490${STEEL}`, STEEL));
  assert.ok(repeats(STEEL, `RT @realDonaldTrump${STEEL}`));
});

test("the Federal Register printing a White House document is a repeat", () => {
  const title = "Presidential Determination Pursuant to Section 303 of the Defense Production Act of 1950, as Amended, on Domestic Petroleum Production";
  const full = `${title}. MEMORANDUM FOR THE SECRETARY OF WAR SUBJECT: Presidential Determination. By the authority vested in me as President`;
  assert.ok(repeats(title, full));
  assert.ok(!repeats(full, title), "the long version adds something the title did not say");
});

test("a new rate, date, country or good is news, however similar the wording", () => {
  assert.ok(!repeats(STEEL.replace("25%", "50%"), STEEL));
  assert.ok(!repeats(STEEL.replace("August", "October"), STEEL));
  assert.ok(!repeats(STEEL.replace("Canada", "Mexico"), STEEL));
  assert.ok(!repeats(STEEL.replace("STEEL", "COPPER"), STEEL));
  assert.ok(!repeats(`${STEEL} The ad cost $75,000,000.`, `${STEEL} The ad cost $75,000.`));
});

test("a short post is not a repeat just because its words turn up in a longer one", () => {
  assert.ok(!repeats("The Tariff on Canada", STEEL));
  assert.ok(!repeats("Tariffs on Canada are off!", `${STEEL} We are being ripped off, and Tariffs are the answer.`));
  assert.ok(repeats("INTEREST RATES ARE FAR TOO HIGH!", "Interest rates are far too high"));
});

test("a repeat is only skipped within a week of the alert", () => {
  const DAY = 864e5;
  const isRepeat = repeatCheck([{ ts: 0, text: STEEL }]);
  assert.ok(isRepeat({ ts: 6 * DAY, text: STEEL }));
  assert.ok(!isRepeat({ ts: 8 * DAY, text: STEEL }), "after a week it is worth saying again");
  assert.ok(isRepeat({ ts: 9 * DAY, text: STEEL }), "the second alert counts from then on");
});

test("a repost of a long post is a repeat, although the log keeps only the start of it", () => {
  const long = `${STEEL} ${"Our Farmers and Workers have been treated very badly, for many decades. ".repeat(12)}The Republic of Ruritania pays 5%.`;
  const logged = [{ ts: 0, text: long.slice(0, 600) }];
  assert.ok(repeatCheck(logged)({ ts: 1, text: `RT @realDonaldTrump${long}` }));
});

test("empty text repeats nothing", () => {
  assert.ok(!repeats("", STEEL));
  assert.ok(!repeats("https://truthsocial.com/x", ""));
});
