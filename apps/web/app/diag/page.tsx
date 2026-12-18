"use client";
// Doc: docs/diag.md

import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";
import { Body, Screen, Scroll, TopBar } from "@/components/chrome";
import { ConfirmDialog } from "@/components/dialog";
import { embedded } from "@/components/embedded";
import { Icon } from "@/components/icons";
import { writeClipboardText } from "@/lib/clipboard";
import { copy, lang } from "@/lib/copy";
import { db } from "@/lib/db/dexie";
import { pullNotes, type PullNote } from "@/lib/db/stash";
import { format, handoff, loadedAt, otherPages, slowSummary, timeline, watchSlow } from "@/lib/diag";
import { embeddedApp } from "@/lib/embedded";
import { carriedHere } from "@/lib/install";
import { useFold } from "@/lib/fold";
import { route } from "@/lib/group-link";
import { useFlash } from "@/lib/hooks";
import { ownKey } from "@/lib/scan/key";
import { readingsReport } from "@/lib/scan/log";
import { sendReport } from "@/lib/send-report";
import { chosenLook } from "@/lib/look";
import { stasMode } from "@/lib/scan/stas";
import { VERSION } from "@/lib/version";

/**
 * What this phone has been doing, as text you can send (lib/diag.ts records). On
 * a timer rather than live: a live read would be another line in the log.
 */
export default function DiagPage() {
  // The timelines need no database, so they draw at once; the head waits on it.
  const [head, setHead] = useState<string>();
  const [logs, setLogs] = useState<string[]>([]);
  const report = head === undefined ? undefined : `${[head, ...logs].join("\n\n")}\n`;
  const [copied, setCopied] = useFlash();
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState<string>();
  const [failed, setFailed] = useFlash();
  useEffect(() => {
    let alive = true;
    const build = async () => {
      setLogs(timelines());
      const text = await collect();
      if (alive) setHead(text);
    };
    void build();
    const timer = setInterval(build, 2000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  return (
    <Screen>
      <Body>
        <TopBar title={copy.diag.title} back={route.groups()} />
        <Scroll>
          <WhatIsThis />
          {/* Stuck to the top, not a `Foot`: `env(safe-area-inset-bottom)` reads
              0 on Android often enough to cut a foot button in half. */}
          <div className="diag-act">
            <div className="diag-btns">
              <button type="button" className="btn btn-p" disabled={!report}
                onClick={() => {
                  writeClipboardText(report ?? "").then(
                    () => setCopied(true),
                    // The report is already on screen to select.
                    () => setCopied(false),
                  );
                }}>
                {copied ? copy.diag.copied : copy.diag.copyAll}
              </button>
              {/* Keeps its code once sent, at full ink: it is what the person reads out. */}
              <button type="button" className="btn btn-s" disabled={!report}
                onClick={() => { if (!sent) setAsking(true); }}>
                {sent ? copy.diag.send.sent(sent) : failed ? copy.diag.send.failed : copy.diag.send.act}
              </button>
            </div>
            <Link className="setlink diag-link" href={route.diagSecret()}>
              {copy.diag.secret.title}
              <Icon name="chev" size={15} />
            </Link>
          </div>
          {/* A <pre> a section, so a tick redraws only what changed: laying out
              every kept line again each tick was this screen's whole cost. */}
          <div className="diag-report">
            {[head ?? copy.diag.reading, ...logs].map((text, i) => (
              <pre key={i} className="diag" style={{ "--lines": text.split("\n").length } as CSSProperties}>
                {text}
              </pre>
            ))}
          </div>
        </Scroll>
      </Body>
      {asking ? (
        <ConfirmDialog title={copy.diag.send.title} confirm={copy.diag.send.confirm}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            // The report as it stands at the tap, not as the timer rewrites it.
            const code = await sendReport(report ?? "").catch(() => undefined);
            setAsking(false);
            if (code) setSent(code);
            else setFailed(true);
          }}>
          {copy.diag.send.body}
        </ConfirmDialog>
      ) : null}
    </Screen>
  );
}

/**
 * Above the sticky bar, so it scrolls away once the report is being read; folded,
 * in the balances' idiom, because whoever pastes reports already knows.
 */
function WhatIsThis() {
  const { open, toggle, ref: fold } = useFold<HTMLDivElement>();
  const { ask, lead, tail } = copy.diag.what;
  return (
    <div ref={fold} className="installfold diag-what">
      <button type="button" aria-expanded={open} onClick={toggle}>
        <Icon name="chev" size={10} className={`kvchev${open ? " on" : ""}`} />
        {ask}
      </button>
      {open ? <p>{lead}<strong>{copy.diag.copyAll}</strong>{tail}</p> : null}
    </div>
  );
}

/**
 * **This screen must never wait on the database** — it is opened because the
 * database isn't answering. One window for the whole report, not one per
 * question: their waits would add up.
 */
const PATIENCE_MS = 2000;

function patience(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, PATIENCE_MS); });
}

async function within<T>(promise: Promise<T>, otherwise: T, until: Promise<void>): Promise<T> {
  try {
    return await Promise.race([promise, until.then(() => otherwise)]);
  } catch {
    return otherwise;
  }
}

/** A `shell` taller than `visible` has its last strip off the phone. */
function screenLine(): string {
  const view = window.visualViewport;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)";
  document.body.append(probe);
  const { paddingTop, paddingBottom } = getComputedStyle(probe);
  probe.remove();
  const shell = document.querySelector(".app")?.getBoundingClientRect().height;
  return `${window.innerWidth}×${window.innerHeight} layout`
    + (view ? `, ${Math.round(view.height)}+${Math.round(view.offsetTop)} visible @${view.scale}` : "")
    + `, ${shell === undefined ? "no" : Math.round(shell)} shell`
    + `, safe ${parseInt(paddingTop, 10)}/${parseInt(paddingBottom, 10)}`
    + `, kb ${getComputedStyle(document.documentElement).getPropertyValue("--kb").trim()}`;
}

/** Probed separately, in parallel: one wedged store must not hide the rest. */
async function stores(until: Promise<void>): Promise<string> {
  const d = db();
  const held = (await Promise.all(d.tables.map(async (table) =>
    (await within(table.count().then(() => true), false, until)) ? undefined : table.name,
  ))).filter((name): name is string => name !== undefined);
  return held.length === 0
    ? `all ${d.tables.length} answer`
    : `${held.join(", ")} NOT READING — held by a write somewhere on this origin`;
}

/**
 * More than one copy, another frozen, is the likeliest reason every read hangs.
 */
function copies(): Promise<string> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return Promise.resolve("no worker to ask");
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }: MessageEvent<{
      build: string;
      clients: { self: boolean; path: string; visibility: string; focused: boolean; lifecycle?: string }[];
    }>) => {
      resolve(`${data.clients.length} (worker ${data.build.slice(0, 8)})` + data.clients.map((c) =>
        `\n              ${c.self ? "this" : "OTHER"} ${c.path} ${c.visibility}`
        + `${c.focused ? " focused" : ""}${c.lifecycle ? ` ${c.lifecycle}` : ""}`).join(""));
    };
    worker.postMessage({ type: "clients" }, [channel.port2]);
  });
}

/**
 * Counts first: 14s of `rebuild` means one thing over 200 ops, another over
 * 20,000.
 */
async function collect(): Promise<string> {
  const d = db();
  const lines: string[] = [];
  const say = (k: string, v: string | number) => lines.push(`${`${k}:`.padEnd(14)}${v}`);

  say("version", VERSION);
  say("recorded", new Date(loadedAt()).toISOString());
  say("now", new Date().toISOString());
  say("up", `${((Date.now() - loadedAt()) / 1000).toFixed(0)}s`);

  // **Every question that can block is started here**, so they share one window.
  const until = patience();
  const storeLine = stores(until);
  const countsLine = within(
    (async () => {
      const [ops, pending, groups, members, expenses, settlements, rates, identities, keys] =
        await Promise.all([
          d.ops.count(), d.ops.where("pending").equals(1).count(), d.groups.count(),
          d.members.count(), d.expenses.count(), d.settlements.count(),
          d.rates.count(), d.identities.count(), d.groupKeys.count(),
        ]);
      return { ops, pending, groups, members, expenses, settlements, rates, identities, keys };
    })(),
    undefined,
    until,
  );
  // Skipped rather than failed on, so without this the ledger has holes and says
  // nothing.
  const unreadLine = within(
    (async () => (await d.groupKeys.toArray())
      .flatMap((key) => (key.unreadable ? [{ groupId: key.groupId, ...key.unreadable }] : [])))(),
    [],
    until,
  );
  const storageLine = within(
    (async () => {
      const persisted = await navigator.storage?.persisted?.();
      const { usage, quota } = (await navigator.storage?.estimate?.()) ?? {};
      return `${persisted ? "persisted" : "EVICTABLE"}`
        + (usage && quota
          ? `, ${Math.round(usage / 1024)}kB of ${Math.round(quota / 1048576)}MB`
          : "");
    })(),
    "no answer",
    until,
  );
  // Which key — never the key itself, in a report pasted into chats.
  const scanKeyLine = within(
    (async () => (await ownKey()) ? "own" : "shared")(),
    "no answer",
    until,
  );
  const copiesLine = within(copies(), "no answer from the worker", until);
  // The worker writes to no timeline: this is the only proof a push pulled
  // anything.
  const pullsLine = within<PullNote[] | undefined>(pullNotes(), undefined, until);

  const counts = await countsLine;
  if (counts) {
    say("ops", `${counts.ops} (${counts.pending} unsynced)`);
    say("rows", `${counts.groups} groups, ${counts.members} members, `
      + `${counts.expenses} expenses, ${counts.settlements} transfers, `
      + `${counts.rates} rates, ${counts.identities} identities, ${counts.keys} group keys`);
  } else {
    say("ops", `NO ANSWER in ${PATIENCE_MS}ms — the database is not reading`);
  }
  say("db", `v${d.verno}, ${d.isOpen() ? "open" : "CLOSED"}`);
  // localStorage's copy of the keys: what a wiped database comes back from.
  const carried = carriedHere();
  say("carry", `${carried.length} groups, ${carried.filter((g) => g.me).length} named`);

  for (const row of await unreadLine) {
    say("unreadable", `${row.count} op(s) in ${row.groupId} from seq ${row.fromSeq} — `
      + "this build cannot open them; update the app");
  }

  say("storage", await storageLine);
  say("stas", stasMode() ? "on" : "off");
  say("lang", lang);
  say("look", chosenLook());
  say("scan key", await scanKeyLine);
  say("display", matchMedia("(display-mode: standalone)").matches ? "installed" : "browser");
  // What the in-app detector read and made of it — no engine to hand runs the
  // host apps, so a phone's report is the only way to see a miss.
  say("in-app", embedded() ? `yes, ${embeddedApp(navigator.userAgent) ?? "unnamed"}` : "no");
  say("agent", navigator.userAgent);
  say("referrer", document.referrer || "none");
  say("screen", screenLine());
  // A /diag opened cold has read nothing, so nothing armed the recorder.
  watchSlow();
  say("slow", slowSummary());
  say("online", String(navigator.onLine));
  say("worker", navigator.serviceWorker?.controller ? "controlling" : "none");
  say("stores", await storeLine);
  say("copies", await copiesLine);
  const pulls = await pullsLine;
  if (!pulls) say("pull ahead", "no answer");
  else if (pulls.length === 0) say("pull ahead", "none recorded");
  for (const note of [...(pulls ?? [])].reverse()) {
    say("pull ahead", `${new Date(note.at).toISOString()} ${note.group} ${note.outcome}`);
  }

  // What the model read, figure by figure: a refused scan reproduces only on
  // the phone that shot it.
  const scans = readingsReport();
  lines.push("", "scans, newest first:", ...(scans.length ? scans : ["none recorded"]));

  // Up here: a pasted report gets cut short, and this is the block people get
  // asked for.
  const presses = [...otherPages().flatMap((page) => page.events), ...timeline()]
    .filter((e) => e.what === "menu.trace" || e.what === "dialog.trace")
    .slice(-6)
    .reverse()
    .map((e) => `${(e.at / 1000).toFixed(2)}s  ${e.what.replace(".trace", "")}  ${e.info ?? ""}`);
  if (presses.length) lines.push("", "menus and dialogs, newest first:", ...presses);
  return lines.join("\n");
}

/**
 * What follows the head. A phone pastes the top and stops, so the order is what
 * the first screenful needs. Secrets masked throughout.
 */
function timelines(): string[] {
  const rows = timeline();
  return [
    `---- this page (${rows.length} events) ----\n\n${format(rows)}`,
    ...otherPages().map((page) =>
      `---- page ${new Date(page.at).toISOString()} ${page.url} (${page.events.length} events) ----\n\n`
      + format(page.events)),
    `---- home screen ----\n\n${handoff()}`,
  ];
}
