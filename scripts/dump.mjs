#!/usr/bin/env node
/**
 * One bida group off the server, opened with its invite link, printed as JSON
 * or CSV — docs/import-export.md#off-the-server-by-script.
 *
 * **A single file on purpose**: Node 20 or later and nothing else, so it can
 * be copied out of the repo and run anywhere. That makes it a second reading
 * of the log beside `packages/core`, so it reads only what the log *states* and
 * works nothing out: it prints each entry's split as written, never a balance.
 * Who owes whom is rounding (`core/split.ts`, a seeded cent rotation), and a
 * copy of that here would disagree with the app by a cent sooner or later.
 * The app's own Export data is the CSV with balances in it.
 *
 *   node scripts/dump.mjs '<invite link>' [--csv] [--out <file>]
 *   node scripts/dump.mjs <groupId> <secret> [--host https://bida.bid]
 *
 * The comments below are the data formats, top to bottom: the link, the keys
 * it derives, the API page, the sealed envelope, the op inside it, the fold,
 * and the entities the fold builds. Each names the core file that owns it; if
 * the two disagree, core is right and this file is stale.
 */
import { writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const { subtle } = globalThis.crypto;
const utf8 = new TextEncoder();

/* ---- the link ------------------------------------------------------------
 *
 *   https://bida.bid/join#<groupId>.<secret>
 *
 * groupId: 12 base36 characters, the group's address on the server.
 * secret:  16 base36 characters (~83 bits), in the URL *fragment*, which a
 *          browser never sends: it never reaches any server. Whoever holds it
 *          holds the group (ADR-0003). `apps/web/lib/group-link.ts`.
 *
 * A dev link names the dev Worker's host, which holds its own groups, so the
 * link's own origin is where the log is pulled from.
 */
function target({ positional, host }) {
  const [first, second] = positional;
  if (!first) fail(USAGE);
  let groupId, secret, origin;
  if (second) {
    [groupId, secret] = [first, second];
  } else {
    const fragment = first.includes("#") ? first.slice(first.indexOf("#") + 1) : first;
    [groupId, secret] = fragment.split(".");
    try { origin = new URL(first).origin; } catch { /* a bare fragment */ }
  }
  const token = /^[A-Za-z0-9_-]+$/;
  if (!token.test(groupId ?? "") || !token.test(secret ?? "")) fail(`not a group link, nor an id and secret\n${USAGE}`);
  const base = host ?? (origin && origin !== "null" ? origin : "https://bida.bid");
  return { groupId, secret, host: base.replace(/\/$/, "") };
}

/* ---- the keys ------------------------------------------------------------
 *
 * One HKDF-SHA256 over the secret, salted `bida/v1/<groupId>`, gives two
 * unrelated 256-bit values (ADR-0036, `core/seal.ts`):
 *
 *   info "auth"    → token, lower-case hex, sent as `Authorization: Bearer`.
 *                    The server keeps only sha256(token).
 *   info "content" → AES-GCM-256 key for every op body. Never sent anywhere.
 */
async function hkdf(secret, groupId, info) {
  const ikm = await subtle.importKey("raw", utf8.encode(secret), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: utf8.encode(`bida/v1/${groupId}`), info: utf8.encode(info) },
    ikm, 256,
  ));
}

async function groupKeys(secret, groupId) {
  const [auth, content] = await Promise.all([hkdf(secret, groupId, "auth"), hkdf(secret, groupId, "content")]);
  return {
    token: [...auth].map((b) => b.toString(16).padStart(2, "0")).join(""),
    key: await subtle.importKey("raw", content, { name: "AES-GCM" }, false, ["decrypt"]),
  };
}

/* ---- the API page --------------------------------------------------------
 *
 *   GET /api/groups/<groupId>/ops?since=<seq>     Authorization: Bearer <token>
 *   ← { ops: SealedOp[], latestSeq, more, head }
 *
 * A page is ~500 ops after `since`; ask again from `latestSeq` while `more`.
 * `seq` is arrival order at the server and nothing else — never an ordering.
 * 403 wrong secret · 404 never pushed · 410 deleted. docs/sync.md#the-protocol.
 */
async function pull({ groupId, secret, host }) {
  const keys = await groupKeys(secret, groupId);
  const ops = [];
  let unreadable = 0, why = "";
  for (let since = 0; ;) {
    const res = await fetch(`${host}/api/groups/${encodeURIComponent(groupId)}/ops?since=${since}`, {
      headers: { Authorization: `Bearer ${keys.token}` },
    });
    if (res.status === 403) fail("the server refused that secret: not this group's link");
    if (res.status === 404) fail(`no such group on ${host}`);
    if (res.status === 410) fail("this group was deleted");
    if (!res.ok) fail(`${host} answered ${res.status}`);
    const page = await res.json();
    for (const sealed of page.ops) {
      try {
        ops.push(await openOp(keys.key, sealed));
      } catch (err) {
        // As the app does: a row it cannot read costs that op, not the group.
        unreadable++;
        why ||= err.message;
      }
    }
    if (!page.more || page.latestSeq <= since) break;
    since = page.latestSeq;
  }
  if (unreadable) console.error(`dump: ${unreadable} op(s) did not open and were left out (${why})`);
  return ops;
}

/* ---- the sealed envelope -------------------------------------------------
 *
 *   SealedOp = { id: uuid, groupId, sealed: base64, seq }
 *
 * `sealed`, decoded:  [version: 1 byte][iv: 12 bytes][AES-GCM ciphertext + tag]
 *   version 1  the body is JSON
 *   version 2  the body is JSON, raw-deflated (RFC 1951) before sealing
 * The additional data is `<id>\n<groupId>`, so a body can't be moved onto
 * another op or group. `core/seal.ts`.
 */
async function openOp(key, { id, groupId, sealed, seq }) {
  const packed = Buffer.from(sealed, "base64");
  const version = packed[0];
  if (packed.length <= 13 || (version !== 1 && version !== 2)) throw new Error(`unknown seal version ${version}`);
  let plain;
  try {
    plain = new Uint8Array(await subtle.decrypt(
      { name: "AES-GCM", iv: packed.subarray(1, 13), additionalData: utf8.encode(`${id}\n${groupId}`) },
      key, packed.subarray(13),
    ));
  } catch {
    throw new Error("did not decrypt: wrong key, or tampered with");
  }
  const json = version === 2 ? inflateRawSync(plain, { maxOutputLength: 4_000_000 }) : plain;
  const body = JSON.parse(new TextDecoder().decode(json));
  if (!body || typeof body !== "object" || typeof body.hlc !== "string") throw new Error("not an op");
  return { ...body, id, groupId, seq };
}

/* ---- the op inside it ----------------------------------------------------
 *
 *   Op = {
 *     id, groupId,                  from the envelope
 *     entity:   "group" | "member" | "expense" | "settlement"
 *             | "attachment" | "identity" | "rate",
 *     entityId,                     a rate's is its currency code
 *     kind:     "create" | "update" | "delete" | "restore",
 *     patch:    {…},                an expense or settlement: the whole entity;
 *                                   anything else: the fields that changed
 *     hlc:      "<15-digit ms>-<5-digit counter>-<device id>",
 *     actor:    memberId,
 *     note:     null,
 *     createdAt: ms,                the writer's wall clock, display only
 *   }
 *
 * `core/ops.ts`, docs/sync.md#the-operation. A settlement is a transfer; the
 * log kept the old name.
 */

/* ---- the fold ------------------------------------------------------------
 *
 * State is the ops sorted by `hlc` (plain string order, then op id), applied
 * in turn (`core/fold.ts`):
 *
 *   create, update, restore   copy each patch field onto the entity — last
 *                             write wins — except `id`/`groupId` (never) and
 *                             `createdAt` (only while unset)
 *   delete                    set `deletedAt` to the op's createdAt; the row stays
 *   group delete              sets `archivedAt` instead
 *
 * Any subset in any order folds to *some* state. Core also relabels an old
 * scanned bill's `shares` split as `receipt` on the way in; the numbers are
 * the same, so this leaves it be.
 */
function fold(ops) {
  const state = { group: undefined, member: {}, expense: {}, settlement: {}, attachment: {}, identity: {}, rate: {} };
  const sorted = [...ops].sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : a.id < b.id ? -1 : 1));
  for (const op of sorted) {
    const isGroup = op.entity === "group";
    const bucket = isGroup ? null : state[op.entity];
    if (!isGroup && !bucket) continue;
    const target = isGroup
      ? (state.group ??= { id: op.entityId, createdAt: op.createdAt })
      : (bucket[op.entityId] ??= { id: op.entityId, groupId: op.groupId });
    if (op.kind === "delete") target[isGroup ? "archivedAt" : "deletedAt"] = op.createdAt;
    else {
      for (const [field, value] of Object.entries(op.patch ?? {})) {
        if (field === "id" || field === "groupId") continue;
        if (field === "createdAt" && target.createdAt != null) continue;
        target[field] = value;
      }
    }
  }
  return state;
}

/* ---- the entities --------------------------------------------------------
 *
 * Money is always an integer of minor units, always positive; its currency
 * says where the point goes (2 places, but the codes below). `core/types.ts`,
 * docs/data-model.md.
 *
 *   Group      { id, name, baseCurrency, createdAt, archivedAt?, importedFrom? }
 *   Member     { id, name, colorSeed, deletedAt? }      a member is their name
 *   Expense    { id, kind?: "expense" | "income",       absent is "expense"
 *                description, categoryId?, occurredAt, dateOnly?, createdAt,
 *                amountMinor, currency,                 as typed
 *                rateToBase: decimal string,            "1" in the base currency
 *                baseAmountMinor,                       amount × rate, as saved
 *                paidBy: memberId,                      the payer, or the largest one
 *                payers?: { memberId: minor },          in `currency`, sums to amount
 *                payersRest?: memberId,                 whose figure was the rest, not typed
 *                split: SplitSpec,
 *                receiptItems?, receiptCharges?, …,     a scanned bill: who had what
 *                attachmentIds?, deletedAt? }
 *   Settlement { id, fromMember, toMember, amountMinor, currency, rateToBase,
 *                baseAmountMinor, occurredAt, dateOnly?, note?, deletedAt? }
 *
 *   SplitSpec  { mode: "equal",   members: [memberId] }
 *            | { mode: "exact",   amounts: { memberId: minor }, rest?: [memberId] }
 *            | { mode: "shares",  weights: { memberId: number } }
 *            | { mode: "receipt", weights: { memberId: number } }   read off a bill
 *            | { mode: "days", unit: "night", from: "YYYY-MM-DD", count,
 *                stays: { memberId: "1101…" } }                    one char a night
 *
 * An income runs the other way: whoever is `paidBy` took the money in, and
 * the split says whose it is. `dateOnly` means the time in `occurredAt` is
 * noise. Attachments (a kept bill photo, sealed in R2), identities (which
 * device is which member) and rates (a retired registry) are left out.
 */
const EXPONENT = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
  RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3, CLF: 4, UYW: 4,
};

/** Minor units as a plain decimal string, never through a float: 5710 EUR → "57.10". */
function money(minor, currency) {
  const exp = EXPONENT[currency] ?? 2;
  const digits = String(Math.abs(Math.trunc(minor))).padStart(exp + 1, "0");
  const whole = digits.slice(0, digits.length - exp);
  return `${minor < 0 ? "-" : ""}${whole}${exp ? `.${digits.slice(-exp)}` : ""}`;
}

/** The local day, as the app shows it. */
function day(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ---- the output ---------------------------------------------------------- */

const alive = (record) => Object.values(record).filter((row) => !row.deletedAt);

/** Each live entry, oldest first, with names where the log holds member ids. */
function entries(state) {
  const name = (id) => state.member[id]?.name ?? id;
  const named = (record, value = (v) => v) =>
    Object.fromEntries(Object.entries(record ?? {}).map(([id, v]) => [name(id), value(v)]));
  const base = state.group.baseCurrency;
  const priced = (e) => ({
    amount: money(e.amountMinor, e.currency),
    currency: e.currency,
    ...(e.currency === base ? {} : { rateToBase: e.rateToBase, baseAmount: money(e.baseAmountMinor, base) }),
  });
  const when = (e) => ({ date: day(e.occurredAt), ...(e.dateOnly ? {} : { at: new Date(e.occurredAt).toISOString() }) });
  const split = (e) => {
    const s = e.split ?? {};
    switch (s.mode) {
      case "equal": return { mode: "equal", members: (s.members ?? []).map(name) };
      case "exact": return { mode: "exact", amounts: named(s.amounts, (v) => money(v, e.currency)) };
      case "shares": case "receipt": return { mode: s.mode, weights: named(s.weights) };
      case "days": return { mode: "days", from: s.from, nights: s.count, stays: named(s.stays) };
      default: return s;
    }
  };
  const rows = [
    ...alive(state.expense).map((e) => ({
      e,
      row: {
        id: e.id,
        kind: e.kind === "income" ? "income" : "expense",
        ...when(e),
        description: e.description,
        ...(e.categoryId ? { category: e.categoryId } : {}),
        ...priced(e),
        paidBy: e.payers ? named(e.payers, (v) => money(v, e.currency)) : name(e.paidBy),
        split: split(e),
      },
    })),
    ...alive(state.settlement).map((s) => ({
      e: s,
      row: {
        id: s.id,
        kind: "transfer",
        ...when(s),
        ...(s.note ? { description: s.note } : {}),
        ...priced(s),
        from: name(s.fromMember),
        to: name(s.toMember),
      },
    })),
  ];
  const order = (a, b) => a.e.occurredAt - b.e.occurredAt || (a.e.createdAt ?? 0) - (b.e.createdAt ?? 0);
  return rows.sort(order).map((r) => r.row);
}

function asJson(state) {
  const g = state.group;
  return {
    group: {
      id: g.id,
      name: g.name,
      currency: g.baseCurrency,
      created: new Date(g.createdAt).toISOString(),
      ...(g.archivedAt ? { archived: new Date(g.archivedAt).toISOString() } : {}),
      ...(g.importedFrom ? { importedFrom: g.importedFrom } : {}),
    },
    members: Object.values(state.member)
      .map((m) => ({ id: m.id, name: m.name, ...(m.deletedAt ? { removed: true } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    entries: entries(state),
  };
}

/** One row per entry; a split or several payers as `name=value` joined by `; `. */
function asCsv(state) {
  const pairs = (record) => Object.entries(record).map(([k, v]) => `${k}=${v}`).join("; ");
  const splitText = (s) =>
    s.mode === "equal" ? s.members.join("; ")
      : s.mode === "exact" ? pairs(s.amounts)
        : s.mode === "days" ? `from ${s.from}, ${s.nights} nights: ${pairs(s.stays)}`
          : pairs(s.weights ?? {});
  const header = ["date", "kind", "description", "category", "amount", "currency", "rate_to_base",
    "base_amount", "paid_by", "to", "split_mode", "split"];
  const rows = entries(state).map((e) => [
    e.date, e.kind, e.description ?? "", e.category ?? "", e.amount, e.currency,
    e.rateToBase ?? "1", e.baseAmount ?? e.amount,
    e.kind === "transfer" ? e.from : typeof e.paidBy === "string" ? e.paidBy : pairs(e.paidBy),
    e.kind === "transfer" ? e.to : "",
    e.split?.mode ?? "", e.split ? splitText(e.split) : "",
  ]);
  // RFC 4180: quoted when it holds a comma, quote or newline, quotes doubled.
  const cell = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [header, ...rows].map((r) => r.map((v) => cell(String(v))).join(",")).join("\n") + "\n";
}

/* ---- the command --------------------------------------------------------- */

const USAGE = "usage: node scripts/dump.mjs '<invite link>' | <groupId> <secret>  [--csv] [--out <file>] [--host <url>]";

function fail(message) {
  console.error(`dump: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { csv: false, out: undefined, host: undefined, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--csv") opts.csv = true;
    else if (a === "--json") opts.csv = false;
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--host") opts.host = argv[++i];
    else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
    else if (a.startsWith("--")) fail(`unknown flag ${a}\n${USAGE}`);
    else opts.positional.push(a);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const state = fold(await pull(target(opts)));
if (!state.group) fail("the log holds no group");
const text = opts.csv ? asCsv(state) : `${JSON.stringify(asJson(state), null, 2)}\n`;
if (opts.out) writeFileSync(opts.out, text);
else process.stdout.write(text);
