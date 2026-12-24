// Doc: docs/entry.md#who-paid
import { primaryPayer, settlePayers, type Id } from "@bida/core";
import { draftAmountMinor, type EntryDraft } from "./draft";

/**
 * The rows of `/g/payers`: each is typed, on the rest or out, and at most one
 * is on the rest. Amounts are minor units, always positive
 * (docs/data-model.md#money).
 */
export interface PayerRows {
  /** Only figures somebody typed; never a zero. */
  typed: Record<Id, number>;
  rest: Id | null;
}

export type PayerRow = "typed" | "rest" | "out";

type PayerDraft = Pick<EntryDraft, "payers" | "payersRest" | "paidBy">;

/** One payer is that person on the rest of an entry nobody typed into. */
export function payerRows(draft: PayerDraft): PayerRows {
  return draft.payers === null
    ? { typed: {}, rest: draft.paidBy }
    : { typed: draft.payers, rest: draft.payersRest };
}

export function rowOf(rows: PayerRows, id: Id): PayerRow {
  return rows.rest === id ? "rest" : (rows.typed[id] ?? 0) > 0 ? "typed" : "out";
}

/** Typing makes any row typed; a figure cleared takes the rest if nobody holds it. */
export function typePayer(rows: PayerRows, id: Id, minor: number): PayerRows {
  const was = rowOf(rows, id);
  if (minor > 0) return { typed: { ...rows.typed, [id]: minor }, rest: was === "rest" ? null : rows.rest };
  return was === "typed" ? { typed: without(rows.typed, id), rest: rows.rest ?? id } : rows;
}

/**
 * A tap on a name: out if they were in, on the rest if nobody is, else "edit".
 * Never moves the rest off somebody: that would knock out the payer the screen
 * opened with on the way to adding a second.
 */
export function tapPayer(rows: PayerRows, id: Id): PayerRows | "edit" {
  switch (rowOf(rows, id)) {
    case "typed": return { typed: without(rows.typed, id), rest: rows.rest };
    case "rest": return { typed: rows.typed, rest: null };
    case "out": return rows.rest === null ? { typed: rows.typed, rest: id } : "edit";
  }
}

function without(typed: Record<Id, number>, id: Id): Record<Id, number> {
  const { [id]: _, ...others } = typed;
  return others;
}

/** What the draft holds for these rows. Nobody typed is one payer, `payers: null`. */
export function rowsToDraft(rows: PayerRows, amountMinor: number, paidBy: Id): PayerDraft {
  if (rows.rest !== null && Object.keys(rows.typed).length === 0) {
    return { payers: null, payersRest: null, paidBy: rows.rest };
  }
  return {
    payers: rows.typed, payersRest: rows.rest,
    paidBy: primaryPayer(settlePayers(amountMinor, rows.typed, rows.rest), paidBy),
  };
}

/**
 * Leaving the screen: one person holding it all is one payer, whoever else was
 * on a rest of nothing. Kept as a table, a later change of amount would be
 * checked against figures nobody can see.
 */
export function collapsed(draft: PayerDraft, amountMinor: number): PayerDraft {
  const figures = payerFigures(draft, amountMinor);
  const paying = Object.keys(figures ?? {}).filter((id) => (figures?.[id] ?? 0) > 0);
  return paying.length === 1
    ? { payers: null, payersRest: null, paidBy: paying[0]! }
    : { payers: draft.payers, payersRest: draft.payersRest, paidBy: draft.paidBy };
}

/** Every payer's figure against this amount, the rest's included; null for one payer. */
export function payerFigures(draft: PayerDraft, amountMinor: number): Record<Id, number> | null {
  return draft.payers && settlePayers(amountMinor, draft.payers, draft.payersRest);
}

export function draftPayerFigures(draft: EntryDraft): Record<Id, number> | null {
  return payerFigures(draft, draftAmountMinor(draft));
}
