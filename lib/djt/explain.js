// Plain-English "so what" for a scored item.
//
// The alert already shows a score, tickers and a component breakdown, but that
// asks the reader to do the interpretation at the exact moment they are least
// able to — on a lock screen, half asleep. This turns the structured output of
// the scorer into two sentences: what happened, and who it lands on.
//
// Deterministic and key-free, built only from what the scorer already derived.
// Nothing here predicts a price. It describes the MECHANISM's direction of
// pressure on exposed companies, which is a statement about cause and effect,
// not a forecast — and when the wording does not support even that, it says so
// rather than inventing a direction.

import { MECHANISMS } from "./impact.js";

const SOURCE_VERB = {
  truth_social: "Trump posted",
  whitehouse: "The White House published",
  federal_register: "A Federal Register filing records",
};

// "Tariffs / Trade" → "tariff", for use mid-sentence.
const MECH_NOUN = {
  tariffs: "a tariff measure",
  trade_deal: "a trade deal",
  fed: "a comment on the Fed or interest rates",
  export_controls: "an export-control measure",
  sanctions: "a sanctions measure",
  oil_price: "a comment on oil prices",
  energy: "a comment on energy or oil supply",
  crypto: "a crypto-policy statement",
  pharma: "a comment on drug prices",
  defense: "a defence measure",
  antitrust: "an antitrust or regulatory action",
  immigration: "an immigration or labour measure",
  fiscal: "a comment on tax",
  spending: "a stimulus or spending measure",
  budget: "a comment on a shutdown or the debt ceiling",
};

const FIRMNESS = {
  15: "stated as a firm commitment",
  8: "stated with mixed commitment",
  6: "stated without a clear commitment",
  2: "floated rather than committed to",
};

// A percentage goes in the summary only when the text ties it to the tariff or
// tax itself. The first one in a post is as likely to be inflation, a poll or a
// market share.
const PERCENT = "(\\d+(?:\\.\\d+)?\\s?%)";
const KIND = "(?:additional|reciprocal|global|worldwide|universal|baseline|minimum|secondary|new|import)";
const rateOf = (levy) => ({
  before: new RegExp(`${PERCENT}\\s+(?:${KIND}\\s+){0,2}${levy}\\b`, "i"),
  after: new RegExp(`\\b${levy}((?:\\s+[^\\s.!?]+){0,5}?)\\s+(of|at|to|by)\\s+${PERCENT}`, "gi"),
});
const RATE = {
  tariffs: rateOf("(?:tariffs?|duty|duties|levy|levies)"),
  fiscal: rateOf("tax(?:es)?"),
};

function measureRate(text, mechanism) {
  if (!RATE[mechanism]) return null;
  const { before, after } = RATE[mechanism];
  const first = text.match(before);
  if (first) return first[1];
  for (const { 0: whole, 1: between, 2: word, 3: rate, index } of text.matchAll(after)) {
    if (/\b(?:deficit|cut|since|up)\b/i.test(between)) continue;
    // "Raise the tariff by 10%" is the measure. "Tariffs helped exports by 10%" is not.
    const lead = text.slice(Math.max(0, index - 30), index) + whole;
    if (/by/i.test(word) && !/\b(?:rais|increas)/i.test(lead)) continue;
    return rate;
  }
  return null;
}

const list = (xs, max = 4) => {
  const a = xs.slice(0, max);
  const more = xs.length - a.length;
  const joined = a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}` : a[0];
  return more > 0 ? `${joined} (+${more} more)` : joined;
};

/**
 * @returns {string} two sentences, or one when there is genuinely nothing to add.
 */
export function explain(post, scored) {
  const mech = scored.mechanisms?.[0];
  const subject = scored.subjects?.[0];
  const bullish = scored.bullish || [];
  const bearish = scored.bearish || [];
  const named = scored.named || [];
  const lever = MECHANISMS.find((m) => m.key === mech?.key);
  // Something that is imposed or lifted, as opposed to a rate or price that moves.
  const isMeasure = Boolean(lever?.sign && !lever.level);

  // --- Sentence 1: what this actually is ------------------------------------
  const verb = SOURCE_VERB[post.source] || "An official source published";
  const rate = measureRate(post.text, mech?.key);

  const what = mech ? MECH_NOUN[mech.key] || "a market-relevant measure" : "a market-relevant statement";
  const about = subject && (isMeasure || !mech) ? ` on ${subject}` : "";
  const size = rate ? ` at ${rate}` : "";
  // For a published instrument the phrasing is about force of law, not intent.
  const isInstrument = post.source === "whitehouse" || post.source === "federal_register";
  const firm = isInstrument ? "already in force as published" : FIRMNESS[scored.components?.modality] || "";

  const first = `${verb} ${what}${about}${size}${firm ? `, ${firm}` : ""}.`;

  // --- Sentence 2: who it lands on, and which way ---------------------------
  let second;
  if (bullish.length && bearish.length) {
    second = `On the stated mechanism that is a tailwind for ${list(bullish)} and a headwind for ${list(bearish)}.`;
  } else if (bullish.length) {
    second = `That points favourably at ${list(bullish)}.`;
  } else if (bearish.length) {
    second = `That points unfavourably at ${list(bearish)}.`;
  } else if (named.length) {
    second = `It names ${list(named)} directly, but the wording does not imply a clear direction for them.`;
  } else if (scored.direction === "unclear") {
    second = isMeasure
      ? `The wording does not make clear whether the measure is being applied or lifted, which would flip both sides, so nobody is listed as helped or hurt.`
      : `The wording does not say which way it goes, so nobody is listed as helped or hurt.`;
  } else if (scored.exposed) {
    second = `That points ${scored.direction === "bullish" ? "favourably" : "unfavourably"} at ${scored.exposed}.`;
  } else if (mech) {
    second = `No specific companies or goods are named, so this is sector-level context rather than a single-name signal.`;
  } else {
    second = `No market mechanism or company is named.`;
  }

  return `${first} ${second}`;
}

/** How long ago, measured: "12 min" or "9.0 h". */
export function elapsed(ts, now = Date.now()) {
  const minutes = Math.max(0, now - ts) / 60_000;
  return minutes < 60 ? `${Math.floor(minutes)} min` : `${(minutes / 60).toFixed(1)} h`;
}

/** Same idea for a token-launch alert, where the "so what" is different. */
export function explainLaunch(post, launch, now = Date.now()) {
  const ticker = launch.cashtags?.[0] ? `$${launch.cashtags[0]}` : "a token";
  const hasAddress = launch.addresses?.length > 0;

  const first = hasAddress
    ? `This post contains a live contract address for ${ticker}, which is how a token launch is announced.`
    : `This post reads as a token-launch announcement for ${ticker}, but carries no contract address to verify.`;

  const second =
    `Launches like this repriced violently within minutes historically, and this alert is ${elapsed(post.ts, now)} behind the post, ` +
    `so treat it as notice that it happened, not as a chance to be early.`;

  return `${first} ${second}`;
}
