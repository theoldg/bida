import { describe, expect, it } from "vitest";
import { checkEntry, dockLine, REFUSAL_ORDER, type Refusable } from "./entry-check";
import { blankDraft, type EntryDraft } from "./draft";
import { copy } from "./copy";

/**
 * The arithmetic behind one grey button, as plain questions — a rate
 * defaulting to "1", a transfer to someone who left, an Items tab over a
 * split no receipt produced — rather than a disabled attribute on a mounted
 * form.
 */

const THEO = "m-theo", MARIE = "m-marie", GONE = "m-gone";
const MEMBERS = [THEO, MARIE];
const NAMES: Record<string, string> = { [THEO]: "Theo", [MARIE]: "Marie", [GONE]: "Bruno" };

function check(draft: EntryDraft, liveMembers = MEMBERS) {
  return checkEntry({
    draft,
    base: "EUR",
    liveMembers,
    nameOf: (id) => NAMES[id] ?? copy.unknown,
  });
}

/** A saveable expense, which each test then breaks in exactly one way. */
function expense(over: Partial<EntryDraft> = {}): EntryDraft {
  return {
    ...blankDraft("expense", THEO, "EUR", MEMBERS),
    amountText: "40.00",
    description: "Dinner",
    ...over,
  };
}

describe("checkEntry", () => {
  it("names Paid by and blooms it when the amount moves under typed payers", () => {
    const c = check(expense({ payers: { [THEO]: 3000, [MARIE]: 2000 } }));
    expect(c.ready).toBe(false);
    expect(c.payersOff).toBe(true);
    expect(c.blocker).toBe(copy.form.offBy("Paid by", copy.payers.over("€10.00")));
    expect(check(expense({ payers: { [THEO]: 3000, [MARIE]: 1000 } })).payersOff).toBe(false);
  });

  it("lets the rest take up an amount that moved, until the typed figures pass it", () => {
    const paid = { payers: { [MARIE]: 3000 }, payersRest: THEO };
    expect(check(expense({ ...paid, amountText: "50.00" })).ready).toBe(true);
    expect(check(expense({ ...paid, amountText: "30.00" })).ready).toBe(true);
    expect(check(expense({ ...paid, amountText: "20.00" })).blocker)
      .toBe(copy.form.offBy("Paid by", copy.payers.over("€10.00")));
  });

  it("lights Save on an ordinary expense in the group's own currency", () => {
    const c = check(expense());
    expect(c.ready).toBe(true);
    expect(c.blocker).toBeNull();
    expect(c.amountMinor).toBe(4000);
    expect(c.baseMinor).toBe(4000);
    expect(c.foreign).toBe(false);
  });

  it("holds Save on an expense with no words on it", () => {
    // A transfer's words are a note; an expense without a name is a row nobody
    // can identify a week later.
    const c = check(expense({ description: "  " }));
    expect(c.ready).toBe(false);
    expect(c.titleMissing).toBe(true);
    expect(c.amountMissing).toBe(false);
    const t = check({ ...expense({ description: "" }), kind: "transfer" });
    expect(t.ready).toBe(true);
    expect(t.titleMissing).toBe(false);
  });

  it("holds Save on an amount of nothing", () => {
    expect(check(expense({ amountText: "" })).amountMissing).toBe(true);
    expect(check(expense({ amountText: "0" })).amountMissing).toBe(true);
    expect(check(expense({ amountText: "" })).ready).toBe(false);
    expect(check(expense({ amountText: "0" })).ready).toBe(false);
    expect(check(expense()).amountMissing).toBe(false);
  });

  describe("a foreign entry with no rate of its own yet", () => {
    it("holds Save, and says so by pointing until a Save is refused", () => {
      const c = check(expense({ currency: "MAD" }));
      expect(c.ready).toBe(false);
      // The form's rate badge blooms on the refused Save; nothing is written
      // under the fields, because the number is not set on this screen.
      expect(c.blocker).toBeNull();
      // Not silently 1:1 — that is how a 500 MAD dinner was banked as €500.
      expect(c.rate).toBeUndefined();
      expect(c.baseMinor).toBe(0);
    });

    it("converts at the entry's own rate once it has one", () => {
      const c = check(expense({ currency: "MAD", amountText: "500.00", rate: "0.0921", rateCurrency: "MAD" }));
      expect(c.ready).toBe(true);
      expect(c.foreign).toBe(true);
      expect(c.baseMinor).toBe(4605); // 50000 × 0.0921
    });

    it("ignores a rate that isn't one, one held for another currency, and one left in the base", () => {
      expect(check(expense({ currency: "MAD", rate: "abc", rateCurrency: "MAD" })).rate).toBeUndefined();
      // Switched from PLN to MAD: until the feed answers, PLN's rate is no rate.
      expect(check(expense({ currency: "MAD", rate: "0.23", rateCurrency: "PLN" })).rate).toBeUndefined();
      expect(check(expense({ rate: "0.5" })).baseMinor).toBe(4000);
    });

    it("treats a conversion out of safe-integer range as no base amount", () => {
      // Each of these is in range on its own; the product is not. This runs in
      // a render body, so the alternative to `rateOk` is a white screen.
      const c = check(expense({ currency: "MAD", amountText: "999999999999", rate: "999999999", rateCurrency: "MAD" }));
      expect(c.rateOk).toBe(false);
      expect(c.ready).toBe(false);
      expect(c.baseMinor).toBe(0);
    });
  });

  describe("somebody named on the entry has left", () => {
    it("holds Save and names them, when they are the payer", () => {
      const c = check(expense({ paidBy: GONE }));
      expect(c.ready).toBe(false);
      expect(c.blocker).toBe(copy.form.goneMember("Bruno"));
    });

    it("holds Save when they are only in the split", () => {
      const c = check(expense({ splits: { equal: { mode: "equal", members: [THEO, GONE] } } }));
      expect(c.ready).toBe(false);
      expect(c.blocker).toBe(copy.form.goneMember("Bruno"));
    });

    it("holds Save on a transfer to them — the settle-up row that offered it", () => {
      // The balances screen still lists a departed member's balance and offers to
      // square it off. Following that row must not open a saveable transfer.
      const c = check({
        ...blankDraft("transfer", THEO, "EUR", MEMBERS),
        amountText: "30.00", fromMember: THEO, toMember: GONE,
      });
      expect(c.ready).toBe(false);
      expect(c.blocker).toBe(copy.form.goneMember("Bruno"));
    });
  });

  it("holds a transfer whose two sides are one person", () => {
    const c = check({
      ...blankDraft("transfer", THEO, "EUR", MEMBERS),
      amountText: "30.00", fromMember: THEO, toMember: THEO,
    });
    expect(c.ready).toBe(false);
  });

  describe("Receipt mode", () => {
    const items = [{ label: "Steak", amount: "30.00" }, { label: "Coffee", amount: "10.00" }];

    it("holds Save on the tab with no bill behind it", () => {
      const c = check(expense({ splitTab: "receipt" }));
      expect(c.ready).toBe(false);
      // Nothing beside Save: the refusal is the scan control blooming, so this
      // says only that a step is outstanding — never which sentence to print.
      expect(c.blocker).toBeNull();
      expect(c.receiptMissing).toBe(true);
    });

    it("holds Save on a scanned bill nobody has assigned", () => {
      // The tab is a claim that the split was read off a receipt. Without this
      // a scan whose grid was never filled in went out evenly, saying it
      // hadn't.
      const c = check(expense({ splitTab: "receipt", receiptItems: items }));
      expect(c.ready).toBe(false);
      expect(c.receiptMissing).toBe(true);
    });

    it("holds Save on a split bill given an item nobody has", () => {
      // Bill items keeps who had each line it already had; the one typed in
      // comes back with nobody, which no split can stand on.
      const c = check(expense({
        splitTab: "receipt",
        receiptItems: [...items, { label: "Wine", amount: "20.00" }],
        receiptInvolved: [THEO, MARIE],
        receiptAssignments: [[THEO], [MARIE], []],
      }));
      expect(c.receiptSplit).toBeNull();
      expect(c.ready).toBe(false);
      expect(c.receiptMissing).toBe(true);
    });

    it("derives the amount and the split once the grid is filled in", () => {
      const c = check(expense({
        amountText: "1.00", // ignored: the bill is what the entry is worth
        splitTab: "receipt",
        receiptItems: items,
        receiptInvolved: [THEO, MARIE],
        receiptAssignments: [[THEO], [MARIE]],
      }));
      expect(c.ready).toBe(true);
      expect(c.receiptTotal).toBe(4000);
      expect(c.receiptLocksAmount).toBe(true);
      expect(c.amountMinor).toBe(4000);
      // Theo had the €30 steak, Marie the €10 coffee.
      expect(c.effectiveSplit).toEqual({ mode: "receipt", weights: { [THEO]: 3000, [MARIE]: 1000 } });
    });

    it("reads its split off the bill, not off the tab it was opened over", () => {
      // The As parts tab still holds 3:1 in the draft (`draft.test.ts`); what
      // this expense is worth to each comes from the receipt alone.
      const draft = expense({
        splits: { shares: { mode: "shares", weights: { [THEO]: 3, [MARIE]: 1 } } },
        splitTab: "receipt",
        receiptItems: items,
        receiptInvolved: [THEO, MARIE],
        receiptAssignments: [[THEO], [MARIE]],
      });
      const c = check(draft);
      expect(c.receiptSplit).toEqual({ mode: "receipt", weights: { [THEO]: 3000, [MARIE]: 1000 } });
      expect(c.effectiveSplit).toEqual(c.receiptSplit);
      expect(draft.splits.shares).toEqual({ mode: "shares", weights: { [THEO]: 3, [MARIE]: 1 } });
    });

    it("never locks the amount field on a bill worth nothing", () => {
      // Disabled *and* empty is a screen with nothing to type in and a Save
      // that will never light.
      const c = check(expense({ splitTab: "receipt", receiptItems: [{ label: "x", amount: "0" }] }));
      expect(c.receiptLocksAmount).toBe(false);
    });

    // The split under an unfilled Items tab is neither shown nor saved, so it
    // can't be why Save is refused: nobody could find the name it complains of.
    it("doesn't blame the split waiting under it for somebody who has left", () => {
      const under = expense({ splitTab: "receipt", splits: { equal: { mode: "equal", members: [THEO, GONE] } } });
      expect(check(under).blocker).toBeNull();
      expect(check({ ...under, splitTab: "equal" }).blocker).toContain("Bruno");
    });

    it("is not a thing an income has", () => {
      const c = check(expense({ kind: "income", splitTab: "receipt", receiptItems: items }));
      expect(c.canScan).toBe(false);
      expect(c.blocker).toBeNull();
      expect(c.receiptMissing).toBe(false);
      expect(c.ready).toBe(true);
    });
  });

  it("checks co-payers against the amount in the entry's own currency", () => {
    // 40.00 typed, 25.00 accounted for: the number people check against a
    // receipt is the one they typed, not its converted twin.
    const c = check(expense({ payers: { [THEO]: 2000, [MARIE]: 500 } }));
    expect(c.ready).toBe(false);
    expect(c.blocker).not.toBeNull();
    expect(check(expense({ payers: { [THEO]: 3000, [MARIE]: 1000 } })).ready).toBe(true);
  });

  it("checks an as-amounts split against the amount in the entry's own currency", () => {
    const amounts = (a: Record<string, number>) => expense({
      currency: "MAD", rate: "0.0921", rateCurrency: "MAD", amountText: "500.00", splitTab: "exact",
      splits: { exact: { mode: "exact", amounts: a } },
    });
    expect(check(amounts({ [THEO]: 30000, [MARIE]: 20000 })).ready).toBe(true);
    // The same money converted to euros is not what was typed.
    expect(check(amounts({ [THEO]: 2763, [MARIE]: 1842 })).ready).toBe(false);
  });

  describe("a split that doesn't add up", () => {
    const exact = (a: Record<string, number>, splitTab: EntryDraft["splitTab"] = "exact") => {
      const d = expense({ splitTab });
      return { ...d, splits: { ...d.splits, exact: { mode: "exact" as const, amounts: a } } };
    };

    it("says what is wrong, in the entry's own currency", () => {
      const c = check(exact({ [THEO]: 2500 }));
      expect(c.ready).toBe(false);
      expect(c.splitProblem).toContain("15.00");
      expect(check(exact({ [THEO]: 2500, [MARIE]: 1500 })).splitProblem).toBeNull();
    });

    it("says nobody is in it", () => {
      const c = check(expense({ splits: { equal: { mode: "equal", members: [] } } }));
      expect(c.ready).toBe(false);
      expect(c.splitProblem).toBe(copy.split.nobody);
    });

    it("follows the tab now showing, not one left behind", () => {
      expect(check(exact({ [THEO]: 2500 }, "equal")).splitProblem).toBeNull();
    });

    it("leaves a Receipt tab with no split yet to its own bloom", () => {
      const c = check(expense({ splitTab: "receipt" }));
      expect(c.receiptMissing).toBe(true);
      expect(c.splitProblem).toBeNull();
    });
  });
});

describe("dockLine", () => {
  const none = Object.fromEntries(REFUSAL_ORDER.map((k) => [k, false])) as Record<Refusable, boolean>;
  const all = Object.fromEntries(REFUSAL_ORDER.map((k) => [k, true])) as Record<Refusable, boolean>;

  it("says nothing when nothing is wrong, refused or not", () => {
    expect(dockLine(none, false)).toBeNull();
    expect(dockLine(none, true)).toBeNull();
  });

  it("says a missing field or step only after a refused Save", () => {
    for (const k of ["rate", "receipt", "amount", "title"] as const) {
      expect(dockLine({ ...none, [k]: true }, false)).toBeNull();
      expect(dockLine({ ...none, [k]: true }, true)).toBe(k);
    }
  });

  it("says the payers and the split unasked", () => {
    expect(dockLine({ ...none, blocker: true }, false)).toBe("blocker");
    expect(dockLine({ ...none, split: true }, false)).toBe("split");
  });

  it("says one thing, least obvious first", () => {
    // Fixing each in turn walks the order: a rate nothing on the form shows
    // before the empty fields that show themselves.
    const left = { ...all };
    for (const k of REFUSAL_ORDER) {
      expect(dockLine(left, true)).toBe(k);
      left[k] = false;
    }
    expect(dockLine(left, true)).toBeNull();
  });

  it("puts the standing sentences first while nothing has been refused", () => {
    expect(dockLine(all, false)).toBe("blocker");
    expect(dockLine({ ...all, blocker: false }, false)).toBe("split");
  });
});
