/**
 * Shared plumbing for the browser checks, so a new check inherits every gotcha
 * already paid for. Never run `playwright install` in the agent environment:
 * chromium is already on disk. GitHub installs its own.
 */
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";

import { ROOT } from "./together.mjs";

export { ROOT };
export const OUT = join(ROOT, "apps/web/out");
/** The agent environment's fixed path, else playwright-core's own default (a laptop's cache). */
const EXECUTABLE = (() => {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (existsSync("/opt/pw-browsers/chromium")) return "/opt/pw-browsers/chromium";
  return undefined;
})();

/* ---- the build ---------------------------------------------------------- */

const SOURCES = ["apps/web", "packages/core", "pnpm-lock.yaml"];
const SKIP = new Set(["node_modules", ".next", "out", ".git"]);

function newestMtime(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    if (SKIP.has(entry)) continue;
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

/** When `out/` was built; 0 for never. */
export const builtAt = () => statSync(join(OUT, "index.html"), { throwIfNoEntry: false })?.mtimeMs ?? 0;

export const sourceMovedSince = (at) => Math.max(...SOURCES.map((s) => newestMtime(join(ROOT, s)))) >= at;

/**
 * Skips the build when nothing changed. No typecheck in it: `pnpm check` runs
 * the same one. `quiet` prints the build only if it fails.
 */
export function ensureBuild({ quiet = false } = {}) {
  const built = builtAt();
  if (!sourceMovedSince(built)) return;
  console.log(built ? "sources changed since the last build — rebuilding" : "no build yet — building");
  const { status, stdout, stderr } = spawnSync("pnpm", ["--filter", "@bida/web", "build"], {
    cwd: ROOT, stdio: quiet ? "pipe" : "inherit", encoding: "utf8",
    env: { ...process.env, BIDA_TYPECHECKED_BESIDE: "1" },
  });
  if (status === 0) return;
  if (quiet) console.error(`${stdout ?? ""}${stderr ?? ""}`);
  process.exit(status ?? 1);
}

/* ---- the server --------------------------------------------------------- */

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".txt": "text/plain", ".mjs": "text/javascript", ".wasm": "application/wasm",
};

const isFile = (p) => existsSync(p) && statSync(p).isFile();

/**
 * The real static export, not `next dev`, whose quirks differ from what ships.
 * `intercept(path, res)` returning true means handled.
 */
export async function serveExport({ intercept } = {}) {
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    if (await intercept?.(path, res)) return;
    if (path.endsWith("/")) path += "index.html";
    let file = join(OUT, path);
    // `/g` is both out/g.html and out/g/; reading the directory is an EISDIR crash.
    if (!isFile(file) && isFile(`${file}.html`)) file = `${file}.html`;
    if (!isFile(file)) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("not found"); }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  });
  await new Promise((ok) => server.listen(0, ok));
  return { base: `http://localhost:${server.address().port}`, close: () => server.close() };
}

const API = join(ROOT, "apps/api");
/** Not `npx`, which spends a third of a second finding it. */
const WRANGLER = join(API, "node_modules/.bin/wrangler");

/**
 * An empty, migrated D1 at `persist`, copied from one kept per set of
 * migrations and wrangler: migrating is a whole wrangler start of its own.
 */
function freshD1(persist) {
  rmSync(persist, { recursive: true, force: true });
  const hash = createHash("sha256").update(readFileSync(join(API, "node_modules/wrangler/package.json")));
  for (const file of readdirSync(join(API, "migrations")).sort()) {
    hash.update(file).update(readFileSync(join(API, "migrations", file)));
  }
  const kept = join(ROOT, "node_modules/.cache/bida-d1", hash.digest("hex").slice(0, 16));
  if (!existsSync(kept)) {
    const making = `${kept}.${process.pid}`;
    const { status, stderr } = spawnSync(WRANGLER, [
      "d1", "migrations", "apply", "hajsik", "--local", "--persist-to", making,
    ], { cwd: API, encoding: "utf8" });
    if (status !== 0) throw new Error(`d1 migrations failed:\n${stderr ?? ""}`);
    // Whole or not there: two checks may be making it at once.
    try { renameSync(making, kept); } catch { rmSync(making, { recursive: true, force: true }); }
  }
  mkdirSync(persist, { recursive: true });
  cpSync(kept, persist, { recursive: true });
}

/**
 * As production serves it, on a throwaway D1: only for two phones syncing
 * through the real API. The D1 must be migrated at the same `--persist-to`, or
 * the Worker silently gets a table-less DB. `assets` serves another folder
 * than `out/`.
 */
export async function serveWorker({ state, assets } = {}) {
  const persist = state ?? join(ROOT, ".drive/d1");
  freshD1(persist);

  const port = await freePort();
  // Signalling the wrapper alone leaves multi-gigabyte `workerd`s behind;
  // `detached` makes it a group leader, so one signal takes the family.
  const child = spawn(WRANGLER, [
    "dev", "--port", String(port), "--persist-to", persist, ...(assets ? ["--assets", assets] : []),
  ], { cwd: API, stdio: ["ignore", "pipe", "pipe"], detached: true });

  const close = () => {
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
  };
  process.once("exit", close);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { close(); process.exit(1); });

  const base = `http://localhost:${port}`;
  const log = [];
  const ready = new Promise((ok, fail) => {
    const watch = (chunk) => {
      const text = String(chunk);
      log.push(text);
      if (text.includes("Ready on")) ok();
    };
    child.stdout.on("data", watch);
    child.stderr.on("data", watch);
    child.on("exit", (code) => fail(new Error(`wrangler exited (${code}):\n${log.join("")}`)));
    setTimeout(() => fail(new Error(`wrangler never became ready:\n${log.join("")}`)), 90_000);
  });
  try { await ready; } catch (e) { close(); throw e; }
  return { base, close };
}

function freePort() {
  return new Promise((ok) => {
    const probe = createServer();
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });
}

/* ---- the browser -------------------------------------------------------- */

/**
 * A ceiling, never a schedule: `pnpm verify` runs several chromiums at once.
 * A wait that gates an assertion waits for the condition, not a duration —
 * `waitForTimeout` only to assert something did *not* happen.
 */
export const PATIENCE = 30_000;

/**
 * `bfcache` turns back on the page cache Playwright switches off, for a Back
 * that restores a page rather than loading it — as Safari's always can.
 */
export const launch = ({ bfcache = false } = {}) => chromium.launch({
  ...(EXECUTABLE ? { executablePath: EXECUTABLE } : {}),
  ...(bfcache ? { ignoreDefaultArgs: ["--disable-back-forward-cache"] } : {}),
});

/** Nothing can emulate `display-mode`, so the query itself is answered. */
export async function asInstalledApp(page) {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    // The theme's prefers-color-scheme still gets a real answer.
    window.matchMedia = (query) => (query.includes("display-mode")
      ? {
        matches: query.includes("standalone"), media: query, onchange: null,
        addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
        addListener() {}, removeListener() {},
      }
      : real(query));
  });
}

/**
 * What the photographs are taken on — a Pixel 9a (1080×2424 at 2.625), a
 * little wider than the checks' 390, so a picture shows a common phone rather
 * than the narrowest one designed for.
 */
export const PIXEL_9A = { viewport: { width: 412, height: 923 }, deviceScaleFactor: 2.625 };

/** 390×844, touch: what every screen is designed against. A navigation gets twice `PATIENCE`. */
export async function newPhone(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...opts,
  });
  ctx.setDefaultTimeout(PATIENCE);
  ctx.setDefaultNavigationTimeout(PATIENCE * 2);
  return ctx;
}

/* ---- reporting ---------------------------------------------------------- */

/** The slowest check takes ~90s; `close` and `bringToFront` have no timeout of their own. */
const HUNG_MS = 5 * 60_000;

/**
 * Owns the exit code, and a watchdog that fails a hung check naming its last
 * report. A check that reported nothing fails too: it asserted nothing.
 */
export function reporter(page) {
  let failures = 0;
  let reports = 0;
  let last = "(nothing reported yet)";
  const report = (ok, label, detail) => {
    reports++;
    if (!ok) failures++;
    last = label;
    console.log(`${ok ? "  ok  " : "FAIL  "}${label}${detail ? `\n        ${detail}` : ""}`);
  };
  setTimeout(() => {
    console.log(`FAIL  hung: no verdict after ${HUNG_MS / 60_000} minutes\n        last reported: ${last}`);
    process.exit(1);
  }, HUNG_MS).unref();
  page?.on("pageerror", (e) => report(false, "uncaught page error", e.message));
  return {
    report,
    finish() {
      if (!reports) report(false, "nothing reported", "a check that asserts nothing proves nothing");
      console.log(failures ? `\n${failures} failed` : "\nall checks passed");
      process.exit(failures ? 1 : 0);
    },
  };
}

/** How most checks start. `browser` is there for a second phone. */
export async function onePhone() {
  ensureBuild();
  const { base, close } = await serveExport();
  const browser = await launch();
  const ctx = await newPhone(browser);
  const page = await ctx.newPage();
  return { base, close, browser, ctx, page, ...reporter(page) };
}

/* ---- the phone's own store ---------------------------------------------- */

/** For what no screen shows. Named from before the rename (apps/web/lib/db/dexie.ts). */
const DB = "hajsik";

export const readStore = (page, store) => page.evaluate(([db, name]) => new Promise((ok, fail) => {
  const open = indexedDB.open(db);
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const rows = open.result.transaction(name).objectStore(name).getAll();
    rows.onsuccess = () => ok(rows.result);
    rows.onerror = () => fail(rows.error);
  };
}), [DB, store]);

export const readDevice = (page) => page.evaluate((db) => new Promise((ok, fail) => {
  const open = indexedDB.open(db);
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const row = open.result.transaction("device").objectStore("device").get("device");
    row.onsuccess = () => ok(row.result ?? null);
    row.onerror = () => fail(row.error);
  };
}), DB);

/** Writes the record whole: read, change, put. */
export const putDevice = (page, row) => page.evaluate(([db, next]) => new Promise((ok, fail) => {
  const open = indexedDB.open(db);
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const put = open.result.transaction("device", "readwrite").objectStore("device").put(next);
    put.onsuccess = () => ok();
    put.onerror = () => fail(put.error);
  };
}), [DB, row]);

/** `test` runs here, in node. */
export async function untilDevice(page, test, timeout = PATIENCE) {
  const end = Date.now() + timeout;
  for (;;) {
    // A navigation mid-read destroys the context; that is a retry, not a failure.
    if (test(await readDevice(page).catch(() => null))) return;
    if (Date.now() > end) throw new Error("the device record never reached the state waited for");
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

/* ---- driving the app ---------------------------------------------------- */

/**
 * `ms` on the page's own clock, then two frames: node's clock runs on while the
 * page is starved, so a pause covering an app timer can end before it fires.
 * Not across a navigation, which destroys the context this waits in.
 */
export const settle = (page, ms = 0) => page.evaluate((n) => new Promise((ok) => {
  setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => ok())), n);
}), ms).catch(() => {});

/** By row, not role name: an option's accessible name carries its note too. */
export async function pick(page, opener, row) {
  await page.locator(opener).click();
  await page.waitForSelector(".dlist");
  await page.locator(".drow-pick").filter({ hasText: row }).first().click();
  await settle(page, 120);
}

/** Through the real UI, so a check fails loudly when a screen it isn't looking at breaks. */
export async function newGroup(page, base, { name, me, members = [], onForm }) {
  await page.goto(`${base}/new`);
  await page.locator('[data-field="g-name"]').fill(name);
  for (const member of [me, ...members]) {
    await page.getByLabel("Add someone").fill(member);
    await page.keyboard.press("Enter");
  }
  await onForm?.();
  await page.getByRole("button", { name: "Create" }).click();
  await page.locator("button.row").filter({ hasText: me }).first().click();
  await page.getByRole("button", { name: `Continue as ${me}` }).click();
  await page.waitForURL(/\/g\?id=/);
  return new URL(page.url()).searchParams.get("id");
}

/**
 * `/demo`, answered as a visitor answers it: a fresh demo asks which of the
 * four you are, a phone that already said lands on the ledger.
 */
export async function openDemo(page, base, me = "Luke") {
  await page.goto(`${base}/demo`);
  // Not the URL alone: `/demo` hands over to the ledger, whose gate then
  // replaces it with the question — so wait for a screen that has decided.
  await page.waitForFunction(() => (location.pathname === "/g/claim" && document.querySelector("button.row"))
    || (location.pathname === "/g" && document.querySelector(".rows .row:not(.skelrow)")), null, { timeout: PATIENCE });
  if (new URL(page.url()).pathname === "/g/claim") {
    await page.locator("button.row").filter({ hasText: me }).first().click();
    await page.getByRole("button", { name: `Continue as ${me}` }).click();
    await page.waitForURL(/\/g\?id=/, { timeout: PATIENCE });
  }
}

/** A phone that has opened a group is put back into it, so the list is one Back away. */
export async function openGroupsList(page, base) {
  await page.goto(`${base}/`);
  // The resume is a `replace` a tick after load; `/` draws the skeleton until it decides.
  await page.waitForFunction(
    () => window.location.pathname !== "/" || !document.querySelector(".skelrow"),
    null, { timeout: PATIENCE },
  );
  if (new URL(page.url()).pathname !== "/") {
    await page.locator(".iconbtn[aria-label='Back']").first().click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: PATIENCE });
  }
}
