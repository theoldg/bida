#!/usr/bin/env node
/**
 * `pnpm verify keyboard` — the act docked under a list of names (`.whodock`)
 * survives the keyboard, and the confirm key walks the fields. Headless browsers
 * have no keyboard, so one is faked where the app reads it: iOS's shrunken
 * `visualViewport`, or Android's page shrunk whole.
 */
import { onePhone, newGroup, PATIENCE, settle }
  from "../lib/harness.mjs";

const { base, close, browser, ctx, page, report, finish } = await onePhone();

const KB = 336;

const field = () => page.getByLabel(/^Add (someone|your name)$/);

/**
 * Only a list that outgrows the screen tests anything: three names fit above the
 * keyboard whatever the scroll does.
 */
const CROWD = ["Ana", "Bo", "Cy", "Dee", "Eli", "Fay", "Gus", "Hal", "Ivy", "Jo"];

/** The caret first — which is what makes a gap a keyboard at all. */
async function openKeyboard() {
  await field().focus();
  await page.evaluate((kb) => {
    const view = window.visualViewport;
    Object.defineProperty(view, "height", {
      configurable: true, get: () => window.innerHeight - kb,
    });
    view.dispatchEvent(new Event("resize"));
  }, KB);
  // Wait for `--kb`, then for the scroll to stop: a fixed pause measures before
  // the app has answered.
  await page.waitForFunction(
    () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kb")) > 0,
    null, { timeout: PATIENCE },
  );
  await scrollSettled();
}

const scrollSettled = () => page.waitForFunction(() => new Promise((ok) => {
  const scroll = document.querySelector(".scroll, .dialog");
  if (!scroll) return ok(true);
  const at = scroll.scrollTop;
  requestAnimationFrame(() => requestAnimationFrame(() => ok(scroll.scrollTop === at)));
}), null, { timeout: PATIENCE });

async function shrinkForKeyboard() {
  await field().focus();
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width, height: height - KB });
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-kb"), null, { timeout: PATIENCE });
  await scrollSettled();
  return async () => {
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-kb"), null, { timeout: PATIENCE });
  };
}

async function closeKeyboard() {
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    delete window.visualViewport.height;
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(
    () => !(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kb")) > 0),
    null, { timeout: PATIENCE },
  );
  await scrollSettled();
}

/** What the row keeps between itself and the act: flush reads as cut off. */
const AIR = 8;

async function clears(label, actSelector) {
  const seen = await page.evaluate((selector) => {
    const input = document.querySelector(".addname");
    const act = document.querySelector(selector);
    // The row's whole box, against the act under it: a field in view whose box
    // and plus are cut off by the dock still reads as clipped. The dock's own
    // edge is the colour of the page, so the act is what the row is seen against.
    const row = input?.closest(".addrow");
    if (!input || !act) return { missing: !input ? "add row" : selector };
    const kb = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--kb"));
    // The foot of what is visible, not the shell's foot less `--kb`, which would
    // check the app against its own arithmetic.
    const view = window.visualViewport;
    const keys = view.offsetTop + view.height;
    return {
      kb, up: document.documentElement.hasAttribute("data-kb"),
      act: Math.round(keys - act.getBoundingClientRect().bottom),
      field: Math.round(keys - input.getBoundingClientRect().bottom),
      row: row
        ? Math.round(act.getBoundingClientRect().top - row.getBoundingClientRect().bottom) : 0,
    };
  }, actSelector);
  // `data-kb`, not `--kb`: Android pays none.
  const ok = !seen.missing && seen.up && seen.act >= 0 && seen.field >= 0 && seen.row >= AIR;
  report(ok, label, seen.missing
    ? `no ${seen.missing} on this screen`
    : `keys ${seen.up ? "up" : "NOT SEEN"}, ${seen.kb}px paid, act ${seen.act}px above them, field ${seen.field}px, row ${seen.row}px clear`);
}

/**
 * On a list short enough to fit, the act sits right under the add row, so any
 * room the keys give the scroller pushes it down under the thumb.
 */
async function stays(label, actSelector, raise) {
  const top = () => page.evaluate((selector) =>
    Math.round(document.querySelector(selector).getBoundingClientRect().top), actSelector);
  const before = await top();
  const lower = await raise();
  const after = await top();
  report(after === before, label, `act at ${before}px, ${after}px with the keys up`);
  await lower();
}

// ---- a short list, both ways the keys arrive ----------------------------
// Tall enough that the list fits above the keys too: one that doesn't is
// squeezed, and lifts the act whatever the scroller pays.
const phone = page.viewportSize();
await page.setViewportSize({ width: phone.width, height: phone.height + KB });
await page.goto(`${base}/quick`);
await page.waitForSelector(".addname");
// A name filed before the split's credential has loaded is dropped, and with
// no rows the list proves nothing: file each until its row is there.
for (const [i, who] of CROWD.slice(0, 2).entries()) {
  const end = Date.now() + PATIENCE;
  for (;;) {
    await field().fill(who);
    await page.keyboard.press("Enter");
    const filed = await page.waitForFunction(
      (n) => document.querySelectorAll(".rows .rtitle").length === n, i + 1, { timeout: 500 },
    ).then(() => true, () => false);
    if (filed) break;
    if (Date.now() > end) throw new Error(`${who} was never filed on /quick`);
  }
}
await page.evaluate(() => document.activeElement?.blur?.());
await stays("a short list — the act stays put as the keys rise", ".btn-pair",
  async () => { await openKeyboard(); return closeKeyboard; });
await stays("a short list — and on Android, where the page shrinks", ".btn-pair", shrinkForKeyboard);
await page.setViewportSize(phone);

// ---- creating a group ---------------------------------------------------
await page.goto(`${base}/new`);
await page.locator('[data-field="g-name"]').fill("Trip");
for (const who of CROWD) {
  await field().fill(who);
  await page.keyboard.press("Enter");
}
await openKeyboard();
await clears("/new — Create is above the keys", "button.btn-lg");

// A box is the taller of the row's two states.
await field().fill("Di");
await settle(page, 150);
await openKeyboard();
await clears("/new — and with a name still in the row", "button.btn-lg");
await closeKeyboard();
const unshrink = await shrinkForKeyboard();
await clears("/new — on Android, where the page shrinks for the keys", "button.btn-lg");
await unshrink();

// A refusal over a name the list holds glides the row and its line into view
// before blooming them, from wherever the list was left.
await field().fill("ana");
await page.evaluate(() => {
  document.activeElement?.blur?.();
  document.querySelector(".scroll").scrollTop = 0;
});
await page.getByRole("button", { name: "Create" }).click();
await page.waitForSelector(".addwarn[class*='flash-']", { timeout: PATIENCE });
const shown = await page.evaluate(() => {
  const row = document.querySelector(".addrow").getBoundingClientRect();
  const line = document.querySelector(".addwarn").getBoundingClientRect();
  const box = document.querySelector(".scroll").getBoundingClientRect();
  return { row: Math.round(row.top - box.top), line: Math.round(box.bottom - line.bottom) };
});
report(shown.row >= 0 && shown.line >= -1, "/new — a refused name is brought into view, line and all, as it blooms",
  `row ${shown.row}px under the top, line ${shown.line}px over the foot`);
await page.waitForFunction(() => !document.querySelector("[class*='flash-']"), null, { timeout: PATIENCE });

// ---- which one are you ---------------------------------------------------
await field().fill("");
await closeKeyboard();
await page.getByRole("button", { name: "Create" }).click();
await page.waitForSelector(".rows button.row");
await openKeyboard();
await clears("which one are you — Continue is above the keys", ".pad .btn");

// ---- the quick split ----------------------------------------------------
await page.goto(`${base}/quick`);
await page.waitForSelector(".addname");
for (const who of CROWD) {
  await field().fill(who);
  await page.keyboard.press("Enter");
}
await openKeyboard();
await clears("quick split — the scan pair is above the keys", ".btn-pair");

// ---- the people menu ----------------------------------------------------
const [me, ...others] = CROWD;
const groupId = await newGroup(page, base, { name: "Trip", me, members: others });
await page.goto(`${base}/g/members?id=${groupId}`);
await page.waitForSelector(".pad .btn");
await openKeyboard();
await clears("people — changing who you are is above the keys", ".pad .btn");

// ---- the confirm key ----------------------------------------------------
const caret = () => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return "nothing";
  return el.dataset.field || el.getAttribute("aria-label") || el.tagName.toLowerCase();
});

await page.goto(`${base}/new`);
await page.locator('[data-field="g-name"]').focus();
await page.keyboard.press("Enter");
report(await caret() === "Add someone",
  "/new — the confirm key takes the caret from the name to the add row",
  `caret on ${await caret()}`);

await page.goto(`${base}/g/entry/edit?id=${groupId}`);
await page.locator("input.amount").focus();
await page.keyboard.press("Enter");
report(await caret() === "what", "the entry form — the amount hands the caret to the note",
  `caret on ${await caret()}`);

await page.getByRole("button", { name: "Amounts", exact: true }).click();
await settle(page, 120);
await page.locator('[data-field="what"]').focus();
await page.keyboard.press("Enter");
report(await caret() === "nothing",
  "the entry form — the note folds the keyboard rather than entering the column",
  `caret on ${await caret()}`);

await page.locator("input.splitin").first().focus();
const walked = [await caret()];
for (let i = 1; i < CROWD.length; i++) {
  await page.keyboard.press("Enter");
  walked.push(await caret());
}
report(new Set(walked).size === CROWD.length && walked.every((id) => id.startsWith("sp-")),
  "one press per person walks the whole column",
  `${walked.length} rows, ${new Set(walked).size} of them distinct`);

// The last folds the keyboard, never wrapping round to the top.
await page.keyboard.press("Enter");
report(await caret() === "nothing", "the last row folds the keyboard",
  `caret on ${await caret()}, was ${walked[walked.length - 1]}`);

await page.getByRole("button", { name: "Parts", exact: true }).click();
await settle(page, 120);
await page.locator("input.partsin").first().focus();
const parted = [await caret()];
for (let i = 1; i < CROWD.length; i++) {
  await page.keyboard.press("Enter");
  parted.push(await caret());
}
await page.keyboard.press("Enter");
report(new Set(parted).size === CROWD.length
  && parted.every((id) => id.startsWith("sp-"))
  && await caret() === "nothing",
  "as parts — one press per person, and the last of them folds the keyboard",
  `${new Set(parted).size} distinct rows, ended on ${await caret()}`);

await page.locator("input.amount").fill("60");
await page.locator("#paidby").click();
await page.getByRole("option", { name: "Multiple people" }).click();
await page.waitForURL(/\/g\/payers/);
await page.locator("input.splitin").first().focus();
const payers = [await caret()];
for (let i = 1; i < CROWD.length; i++) {
  await page.keyboard.press("Enter");
  payers.push(await caret());
}
await page.keyboard.press("Enter");
report(new Set(payers).size === CROWD.length
  && payers.every((id) => id.startsWith("payer-"))
  && await caret() === "nothing",
  "payers — one press per person, and the last of them folds the keyboard",
  `${new Set(payers).size} distinct rows, ended on ${await caret()}`);

// The add row is the exception: its Enter files the name and hands the caret
// straight back.
await page.goto(`${base}/new`);
await page.locator('[data-field="g-name"]').fill("Trip");
await page.getByLabel("Add someone").fill("Ana");
await page.keyboard.press("Enter");
report(await caret() === "Add someone" && await page.locator(".rows .rtitle").count() === 1,
  "/new — the add row still files the name and keeps the caret",
  `caret on ${await caret()}`);

// ---- leaving the add row files it ---------------------------------------
// Pressed with no keyboard up, a button blurs the field on its way down, so
// each press below is also the race the row has to wait out.
const titles = () => page.locator(".rows .row:not(.addrow) .rtitle").allTextContents();
const until = async (want) => {
  await page.waitForFunction((n) =>
    document.querySelectorAll(".rows .row:not(.addrow) .rtitle").length === n, want,
  { timeout: PATIENCE }).catch(() => {});
  return titles();
};
await page.getByLabel("Add someone").fill("Bo");
await page.locator('[data-field="g-name"]').click();
report((await until(2)).join() === "Ana,Bo", "/new — leaving the add row files the name",
  `rows: ${await titles()}`);

await page.getByLabel("Add someone").fill("bo");
await page.locator('[data-field="g-name"]').click();
await settle(page, 200);
report((await titles()).length === 2 && await page.getByLabel("Add someone").inputValue() === "bo"
  && await page.locator(".addwarn").count() === 1,
  "/new — a name the list holds stays in the row, warned", `rows: ${await titles()}`);

await page.getByLabel("Add someone").fill("Cy");
await page.getByRole("button", { name: "Create" }).click();
await page.waitForSelector(".rows button.row", { timeout: PATIENCE });
report((await page.locator(".rows button.row .rtitle").allTextContents()).join() === "Ana,Bo,Cy",
  "/new — Create files the name typed and goes on", `picker: ${await titles()}`);

const go = page.locator(".whodock .btn");
const ticked = () => page.locator('.rows button.row[aria-pressed="true"] .rtitle').allTextContents();
// A render behind the keystroke, on a loaded runner: wait for the label to
// move before reading it, or the check reads the screen before the typing.
const labelled = (want) => page.waitForFunction((w) =>
  document.querySelector(".whodock .btn")?.textContent === w, want, { timeout: PATIENCE }).catch(() => {});
await page.getByLabel("Add your name").fill("Dee");
await labelled("Continue as Dee");
const typedLabel = await go.textContent();
const typedTick = await ticked();
await page.getByLabel("Add your name").fill("ana");
await labelled("Continue as Ana");
report(typedLabel === "Continue as Dee" && typedTick.length === 0
  && await go.textContent() === "Continue as Ana" && (await ticked()).join() === "Ana",
  "which one are you — the button reads the row as it is typed, and a name on the list is that row",
  `"${typedLabel}" ticking [${typedTick}], then "${await go.textContent()}" ticking [${await ticked()}]`);

await page.getByLabel("Add your name").fill("Dee");
await go.click();
await page.waitForURL(/\/g\?id=/, { timeout: PATIENCE });
const made = new URL(page.url()).searchParams.get("id");
// Walked in, not loaded: the way back from a loaded screen is a page load, and
// a page load drops a write still in flight, which the app's own Back never is.
const people = async () => {
  await page.getByRole("button", { name: /^Group menu/ }).click();
  await page.getByRole("menuitem", { name: "People" }).click();
  await page.waitForURL(/\/g\/members/, { timeout: PATIENCE });
  await page.waitForSelector(".rows .row .rtitle");
};
await people();
const mine = await page.locator(".rows .row:not(.addrow):not(:has(.rdrop)) .rtitle").allTextContents();
report((await titles()).join() === "Ana,Bo,Cy,Dee" && mine.join() === "Dee",
  "which one are you — Continue files the name typed and goes on as them",
  `members: ${await titles()}, you: ${mine}`);

await page.getByLabel("Add someone").fill("Eli");
await page.locator(".topbar .iconbtn").first().click();
await page.waitForURL(/\/g\?id=/, { timeout: PATIENCE });
await people();
report((await until(5)).includes("Eli"), "people — the way back files the name typed",
  `members: ${await titles()}`);

// A tap on a button leaves the field focused on a phone, and the quick split's
// Type door leaves the screen under it, so no blur ever files the name: the
// row files it for any button pressed with its caret in. Clicked from the
// page, so nothing blurs here either, and the door itself files nothing.
await page.goto(`${base}/quick`);
await page.waitForSelector(".addname");
// A name filed before the credential loads is dropped: wait for one to land.
for (const end = Date.now() + PATIENCE; ;) {
  await page.getByLabel("Add someone").fill("Eve");
  await page.keyboard.press("Enter");
  if ((await until(1)).length === 1) break;
  if (Date.now() > end) throw new Error("Eve was never filed on /quick");
}
await page.getByLabel("Add someone").fill("Fay");
await page.evaluate(() => [...document.querySelectorAll(".btn-pair button")]
  .find((b) => b.textContent === "Type")?.click());
await page.waitForURL(/\/quick\/bill/, { timeout: PATIENCE });
await page.goBack();
await page.waitForSelector(".addname");
report((await until(2)).join() === "Eve,Fay" && await page.getByLabel("Add someone").inputValue() === "",
  "quick split — Type files the name typed and goes on", `rows: ${await titles()}`);

await browser.close();
close();
finish();
