// Alert rendering for Trump posts and presidential actions.
// Transport lives in lib/telegram.js.

import { send, esc, truncate, configured } from "../telegram.js";
import { explain, explainLaunch, elapsed } from "./explain.js";

export { configured };

const BAND = {
  high: { icon: "🔴", label: "HIGH IMPACT" },
  medium: { icon: "🟠", label: "MEDIUM" },
  low: { icon: "⚪", label: "LOW" },
};

const DATE = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long", timeZone: "UTC" });
const LATE_MS = 3.6e6;

/**
 * The first line. Runs can be hours apart, so every alert says how old the post
 * is, and one that is over an hour old says that before anything else. The
 * Federal Register gives a date and no time, so those items show the date.
 */
function headline(icon, label, post, session, now) {
  if (post.dateOnly) return `${icon} <b>${label}</b> · published ${DATE.format(post.ts)}`;
  const age = `posted ${elapsed(post.ts, now)} ago`;
  return now - post.ts > LATE_MS
    ? `${icon} <b>Late: ${age}</b> · ${label} · ${esc(session)}`
    : `${icon} <b>${label}</b> · ${esc(session)} · ${age}`;
}

/**
 * Front-loads the verdict: on a lock screen you should see age, band, score and
 * market session before the notification is truncated.
 */
export function formatAlert({ post, scored, session, now = Date.now() }) {
  const b = BAND[scored.band] || BAND.low;
  const lines = [];

  lines.push(headline(b.icon, `${b.label} · ${scored.score}`, post, session, now));
  lines.push("");
  lines.push(`<i>${esc(post.sourceLabel)}</i>`);
  lines.push(`<blockquote>${esc(truncate(post.text.replace(/\s+/g, " "), 420))}</blockquote>`);

  // The "so what", before the ticker soup — this is the line that has to survive
  // being read on a lock screen.
  lines.push(`<b>What it means:</b> ${esc(explain(post, scored))}`);
  lines.push("");

  if (scored.named.length) lines.push(`<b>Named:</b> ${scored.named.join(" ")}`);
  if (scored.bullish.length) lines.push(`📈 <b>Helps:</b> ${scored.bullish.join(" ")}`);
  if (scored.bearish.length) lines.push(`📉 <b>Hurts:</b> ${scored.bearish.join(" ")}`);
  if (scored.mixed?.length) lines.push(`⚖️ <b>Mixed:</b> ${scored.mixed.join(" ")}`);

  const mech = scored.mechanisms.map((m) => m.label).join(" + ");
  const about = scored.exposed ? ` for ${scored.exposed}` : "";
  if (mech) lines.push(`<b>Mechanism:</b> ${esc(mech)} · ${esc(scored.direction)}${esc(about)}`);

  lines.push("");
  lines.push(`<i>${esc(scored.why.slice(0, 4).join(" · "))}</i>`);
  if (post.url) lines.push(`<a href="${esc(post.url)}">source</a>`);

  return lines.join("\n");
}

/**
 * Token-launch alert. Deliberately distinct from the policy alerts: it leads
 * with the contract address, and it states the measured delay up front so the
 * message can never be mistaken for a tradeable edge.
 */
export function formatLaunchAlert({ post, launch, session, market, now = Date.now() }) {
  const lines = [];
  const conf = launch.confidence === "high" ? "CONTRACT ADDRESS POSTED" : "POSSIBLE TOKEN LAUNCH";

  lines.push(headline("🚨", conf, post, session, now));
  lines.push(`<i>${esc(post.sourceLabel)}</i>`);
  lines.push(`<blockquote>${esc(truncate(post.text.replace(/\s+/g, " "), 400))}</blockquote>`);
  lines.push(`<b>What it means:</b> ${esc(explainLaunch(post, launch, now))}`);
  lines.push("");

  for (const a of launch.addresses.slice(0, 3)) {
    lines.push(`<b>${esc(a.chain)}:</b> <code>${esc(a.address)}</code>`);
  }
  if (launch.cashtags.length) lines.push(`<b>Ticker:</b> ${launch.cashtags.map((c) => `$${esc(c)}`).join(" ")}`);
  if (launch.platforms.length) lines.push(`<b>Platform:</b> ${esc(launch.platforms.join(", "))}`);

  if (market?.live) {
    lines.push(
      `<b>Market:</b> live on ${esc(market.network)} · ` +
      `$${market.priceUsd ?? "?"} · liq $${Math.round(market.liquidityUsd || 0).toLocaleString()}`
    );
  } else if (launch.addresses.length) {
    lines.push(`<b>Market:</b> no pool found yet`);
  }

  lines.push("");
  lines.push(`<i>${esc(launch.reasons.join(" · "))}</i>`);
  lines.push(`<i>⚠️ This is an awareness alert, not an edge, and not advice.</i>`);
  if (post.url) lines.push(`<a href="${esc(post.url)}">source</a>`);

  return lines.join("\n");
}

// Launches always make a sound: they are the one category where minutes matter.
export const sendLaunchAlert = (alert) => send(formatLaunchAlert(alert), { silent: false });

export const sendAlert = (alert) =>
  send(formatAlert(alert), { silent: alert.scored.band !== "high" });
