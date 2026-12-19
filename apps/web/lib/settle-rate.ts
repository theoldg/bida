// Doc: docs/data-model.md#balances-and-settle-up
import { isValidRate, type EntryRateSource, type Rate } from "@bida/core";

/**
 * What Balances settles in, kept on this phone per group: the currency last
 * picked and a rate for each currency picked there. Its own thing — no
 * entry's rate, never synced — and only the figure a recorded transfer is
 * prefilled with. localStorage, so the screen draws the right currency on its
 * first render; erased with the group (lib/db/commands/groups.ts).
 */
const KEY = "bida.settle";

export interface KeptRate {
  rate: Rate;
  source: EntryRateSource;
  /** The local day it was fetched or typed, "YYYY-MM-DD". */
  day: string;
}

export interface SettleIn {
  currency: string;
  rates: Record<string, KeptRate>;
}

type All = Record<string, SettleIn>;

function readAll(): All {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as All : {};
  } catch {
    return {};
  }
}

function writeAll(all: All): void {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode: picked again next visit */ }
}

/** What this phone settles the group in, the group's own currency if nothing was picked. */
export function settleIn(groupId: string, base: string): SettleIn {
  const kept = readAll()[groupId];
  if (!kept || typeof kept.currency !== "string" || !kept.rates || typeof kept.rates !== "object") {
    return { currency: base, rates: {} };
  }
  const rates = Object.fromEntries(Object.entries(kept.rates)
    .filter(([, r]) => r && isValidRate(r.rate) && typeof r.day === "string"));
  const currency = kept.currency === base || rates[kept.currency] ? kept.currency : base;
  return { currency, rates };
}

export function keepSettleIn(groupId: string, value: SettleIn): void {
  const all = readAll();
  all[groupId] = value;
  writeAll(all);
}

export function forgetSettleIn(groupId: string): void {
  const all = readAll();
  if (!(groupId in all)) return;
  delete all[groupId];
  writeAll(all);
}

/**
 * Whether to ask the feed again: never for a typed rate, which stands until
 * it is edited; for any other, once it is from an earlier day than `today` —
 * the feed publishes daily, so asking within a day returns the same number.
 */
export function wantsFresh(kept: KeptRate | undefined, today: string): boolean {
  if (!kept) return true;
  if (kept.source === "typed") return false;
  return kept.day < today;
}
