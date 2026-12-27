// Keyboard and screen reader support for what app.js draws. It works on the
// finished page, so the code that draws each list does not need to know about it.

const app = document.querySelector(".app");
const main = document.querySelector("main");
const panel = document.querySelector("#modal");

/* ---------- names ---------- */
// In a narrow window the menu shows only numbers. Keep its names.
for (const link of document.querySelectorAll(".nav-item")) link.setAttribute("aria-label", link.querySelector(".nav-label").textContent);
// An icon adds nothing to the name of the button it sits in.
for (const icon of document.querySelectorAll("svg:not([aria-label])")) icon.setAttribute("aria-hidden", "true");

/* ---------- opening a stock ---------- */
// Cards and table rows open a stock when they are clicked. Give each one a place
// for Tab to stop: the card itself, or the symbol in the row.
function addTabStops() {
  for (const box of main.querySelectorAll(".idx-card, .opp-card, tr")) {
    const stop = box.matches("tr") ? box.querySelector(".sym") : box;
    if (!stop || !(box.onclick || box.querySelector("td")?.onclick)) continue;
    stop.tabIndex = 0;
    stop.setAttribute("role", "button");
  }
}

document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) {
    e.preventDefault(); // Space would scroll the page
    e.target.click();
  }
});

/* ---------- keeping the focus ---------- */
// Every refresh draws the lists again, which removes the item that has the focus.
// Remember it, and give the focus to the same item in the new list, or to the one
// that took its place.
const FOCUSABLE = "a[href], button, [role=button]";
const nameOf = (e) => e.getAttribute("aria-label") ?? e.getAttribute("href") ?? (e.querySelector(".opp-sym, .idx-name") ?? e).textContent;
let last = null;

document.addEventListener("focusin", ({ target }) => {
  if (panel.contains(target)) return;
  const list = target.closest("[id]") ?? main;
  last = { target, list, name: nameOf(target), position: [...list.querySelectorAll(FOCUSABLE)].indexOf(target) };
});
// Forget it when the user moves away. A refresh sends the same event, but once it
// is over the item is no longer in the page.
document.addEventListener("focusout", ({ target }) => queueMicrotask(() => {
  if (last?.target === target && target.isConnected && target !== document.activeElement && panel.hidden) last = null;
}));

function returnFocus() {
  // On a touch screen, giving the search box the focus would bring up the keyboard.
  if (!last || (last.target.matches("input") && matchMedia("(pointer: coarse)").matches)) return;
  const items = last.target.isConnected ? [last.target] : [...last.list.querySelectorAll(FOCUSABLE)];
  const inPlace = items[Math.min(last.position, items.length - 1)];
  const isSame = (e) => nameOf(e) === last.name;
  const item = inPlace && isSame(inPlace) ? inPlace : items.find(isSame) ?? inPlace;
  item?.focus({ preventScroll: true });
}

new MutationObserver(() => {
  addTabStops();
  if (panel.hidden && document.activeElement === document.body) returnFocus();
}).observe(main, { childList: true, subtree: true });
addTabStops();

/* ---------- the stock panel ---------- */
// While it is open the page behind it cannot be reached. Closing it returns the
// focus to whatever opened it.
new MutationObserver(() => {
  app.inert = !panel.hidden;
  if (panel.hidden) returnFocus();
  else document.querySelector("#modal-close").focus();
}).observe(panel, { attributeFilter: ["hidden"] });

/* ---------- the connection ---------- */
// The status line changes with every refresh, too often to read out. Announce
// only that the connection was lost, or that it is back.
const dot = document.querySelector("#conn-dot");
const announcement = document.querySelector("#conn-status");
new MutationObserver(() => {
  const lost = dot.matches(".error");
  const text = lost ? "Connection lost. Trying again." : "Connected again.";
  if (announcement.textContent !== text && (lost || announcement.textContent)) announcement.textContent = text;
}).observe(dot, { attributeFilter: ["class"] });
