#!/usr/bin/env node
// Doc: docs/checks-moving.md#pnpm-verify-notify--a-tapped-notification-moves-the-open-app
import { onePhone, newGroup, PATIENCE } from "../lib/harness.mjs";

const { base, close, browser, ctx, page, report, finish } = await onePhone();

const g = await newGroup(page, base, { name: "Trip", me: "Ana", members: ["Bo"] });
// `sw.js` never claims a first visit: the second load is the controlled one.
await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
await page.goto(`${base}/g?id=${g}`);
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: PATIENCE });
await page.waitForSelector("text=Nothing here yet", { timeout: PATIENCE });

// What a tap does, asked of the worker itself: no browser lets a test click a
// notification. A mark on `window` survives a route and dies with a load.
await page.evaluate(() => { window.__sameDocument = true; });
const worker = ctx.serviceWorkers().find((w) => w.url().endsWith("/sw.js"))
  ?? await ctx.waitForEvent("serviceworker", { timeout: PATIENCE });
const target = `/g/history?id=${g}`;
const routed = await worker.evaluate(async (url) => {
  const [client] = await self.clients.matchAll({ type: "window" });
  return client ? routedIn(client, url) : false;
}, target);
await page.waitForURL((url) => url.pathname + url.search === target, { timeout: PATIENCE }).catch(() => {});
const at = new URL(page.url());

report(routed, "the open app answers the tap's message");
report(at.pathname + at.search === target, "and goes where the notification points", at.pathname + at.search);
report(await page.evaluate(() => window.__sameDocument === true), "without loading the page again");

await browser.close();
close();
finish();
