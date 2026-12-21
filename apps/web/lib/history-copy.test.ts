import { beforeEach, describe as suite, expect, it } from "vitest";
import { activityFeed, type Member, type Revision } from "@bida/core";
import { db } from "./db/dexie";
import { opsForGroup } from "./db/fold";
import {
  addExpense, addMember, createGroup, deleteExpense, deleteSettlement, editExpense,
  editSettlement, healGroup, recordSettlement, removeMember, restoreEntry, setPaymentInfo,
} from "./db/commands";
import { appendOps } from "./db/commands/append";

/** A registry row's op, as builds from before rates were the entry's wrote them. */
async function oldRateOp(groupId: string, actor: string, kind: "create" | "update" | "delete", rate?: string) {
  await appendOps(groupId, actor, [{
    entity: "rate", entityId: "MAD", kind,
    patch: kind === "delete" ? {} : { rate, source: "typed", asOf: 0, ...(kind === "create" ? { deletedAt: null } : {}) },
  }]);
}
import { describe, type Detail } from "./history-copy";
import type { Row } from "./history-rows";

/**
 * The history screen renders every revision the log holds, so `describe` has to
 * be total over anything the command layer can write. It is called inside a
 * render, where one throw takes the whole app down — these tests exist because
 * it did.
 */

async function wipe() {
  const d = db();
  await Promise.all([
    d.ops.clear(), d.groups.clear(), d.members.clear(), d.expenses.clear(),
    d.settlements.clear(), d.attachments.clear(), d.device.clear(),
    d.groupKeys.clear(), d.identities.clear(), d.rates.clear(),
  ]);
}

/** Every revision of a group, described exactly as the screens describe them. */
async function described(
  groupId: string,
): Promise<{
  rev: Revision;
  said: string;
  diff?: { was?: string; now: string };
  rows?: Row[];
  shares?: string[];
  also?: Detail[];
}[]> {
  const members = await db().members.where("groupId").equals(groupId).toArray();
  const byId = new Map<string, Member>(members.map((m) => [m.id, m]));
  const group = await db().groups.get(groupId);
  return activityFeed(await opsForGroup(groupId)).map((rev) => {
    const d = describe(rev, byId.get(rev.op.actor)?.name ?? "Someone", byId, group!.baseCurrency);
    return { rev, said: d.what, diff: d.diff, rows: d.rows, shares: d.shares, also: d.also };
  });
}

async function expenseIn(base: string, currency: string) {
  const { groupId, memberId: theo } = await createGroup({
    name: "Siurek", baseCurrency: base, myName: "Theo",
  });
  const expenseId = await addExpense(groupId, theo, {
    description: "Beers",
    occurredAt: Date.now(),
    amountMinor: 10_000,
    currency,
    rateToBase: "1",
    paidBy: theo,
    split: { mode: "equal", members: [theo] },
  });
  return { groupId, theo, expenseId };
}

/** Theo and Marie, splitting one expense evenly — the shape a split edit needs. */
async function sharedExpense() {
  const { groupId, memberId: theo } = await createGroup({
    name: "Siurek", baseCurrency: "EUR", myName: "Theo",
  });
  const marie = await addMember(groupId, theo, "Marie");
  const expenseId = await addExpense(groupId, theo, {
    description: "Beers",
    occurredAt: Date.now(),
    amountMinor: 10_000,
    currency: "EUR",
    rateToBase: "1",
    paidBy: theo,
    split: { mode: "equal", members: [theo, marie] },
  });
  return { groupId, theo, marie, expenseId };
}

suite("describe", () => {
  beforeEach(wipe);

  // Guards against "Theo changed who's involved" over an identical pair of
  // names.
  it("writes nothing at all when the same people are picked again", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    const before = (await described(groupId)).length;
    // What toggling somebody out and straight back in posts: the same two
    // people, the other way round.
    await editExpense(groupId, theo, expenseId, { split: { mode: "equal", members: [marie, theo] } });

    expect((await described(groupId)).length).toBe(before);
  });

  it("says whose share moved when the people did not", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "shares", weights: { [theo]: 2, [marie]: 1 } },
    });

    const [latest] = await described(groupId);
    // The new mode is said: it's why the money moved.
    expect(latest!.said).toBe("Theo split it as parts");
    // Money, not the mode's own numbers: what each now owes is the news.
    expect(latest!.rows).toEqual([
      { name: "Marie", was: "50.00", now: "33.33" },
      { name: "Theo", was: "50.00", now: "66.67" },
    ]);
  });

  it("keeps naming the people when they are the thing that changed", async () => {
    const { groupId, theo, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: { mode: "equal", members: [theo] } });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who’s involved");
    expect(latest!.rows).toEqual([
      { name: "Marie", mark: "−", was: "50.00" },
      { name: "Theo", was: "50.00", now: "100.00" },
    ]);
  });

  it("names the shares too when the people and the shares both moved", async () => {
    // Parts to evenly while somebody joins: Theo's share halved, and a line
    // naming only the people never said so. Money answers both at once.
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "shares", weights: { [theo]: 2, [marie]: 1 } },
    });
    const cy = await addMember(groupId, theo, "Cy");
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "equal", members: [theo, marie, cy] },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who’s involved");
    // Marie's third is a third either side, so she has no row; Evenly's spare
    // cent is nobody's news.
    expect(latest!.rows).toEqual([
      { name: "Cy", mark: "+", now: "33.33" },
      { name: "Theo", was: "66.67", now: "33.33" },
    ]);
  });

  it("keeps one line for an even split somebody joined", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    const cy = await addMember(groupId, theo, "Cy");
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "equal", members: [theo, marie, cy] },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who’s involved");
  });

  it("says who paid a new entry, and what each owes, naming one or two people", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const marie = await addMember(groupId, theo, "Marie");
    await addExpense(groupId, theo, {
      description: "Beers",
      occurredAt: Date.now(),
      amountMinor: 3_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "shares", weights: { [theo]: 2, [marie]: 1 } },
    });

    await addExpense(groupId, theo, {
      description: "Gum",
      occurredAt: Date.now(),
      amountMinor: 300,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "equal", members: [marie] },
    });
    // Two on one figure are named, not "each".
    await addExpense(groupId, theo, {
      description: "Taxi",
      occurredAt: Date.now(),
      amountMinor: 2_001,
      currency: "EUR",
      rateToBase: "1",
      paidBy: marie,
      split: { mode: "equal", members: [theo, marie] },
    });

    const [taxi, gum, beers] = await described(groupId);
    expect(beers!.diff!.now).toBe("€30.00 · paid by Theo");
    expect(beers!.shares).toEqual(["Theo 20.00", "Marie 10.00"]);
    expect(beers!.also).toBeUndefined();
    expect(gum!.shares).toEqual(["for Marie"]);
    expect(taxi!.diff!.now).toBe("€20.01 · paid by Marie");
    expect(taxi!.shares).toEqual(["Marie, Theo 10.00"]);
  });

  it("reads both lines of a split in one order, so the pair can be compared", async () => {
    // A member id is a hash of the name (ADR-0034) and `splitParticipants`
    // sorts by id, so the stored order has nothing to do with the read one:
    // the two lines came out shuffled against each other — "Cy, Ana, Bruno"
    // over "Ana, Bruno" — leaving the reader to find the name that had gone.
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const ana = await addMember(groupId, theo, "Ana");
    const bruno = await addMember(groupId, theo, "Bruno");
    const cy = await addMember(groupId, theo, "Cy");
    const everyone = [theo, ana, bruno, cy];
    const expenseId = await addExpense(groupId, theo, {
      description: "Beers",
      occurredAt: Date.now(),
      amountMinor: 10_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "equal", members: everyone },
    });
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "equal", members: [theo, ana, bruno] },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who’s involved");
    // The one who left, then everybody else's new share in one row — named
    // against the group as it was, which Cy was still in.
    expect(latest!.rows).toEqual([
      { name: "Cy", mark: "−", was: "25.00" },
      { name: "Everyone else", was: "25.00", now: "33.33" },
    ]);
  });

  // A group of eight splitting evenly is "Everyone", not eight names, and
  // that is about the group as it stood: Zoe joining later doesn't make last
  // week's dinner "Everyone but Zoe".
  it("says everyone, about the group as it was", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const ana = await addMember(groupId, theo, "Ana");
    const bruno = await addMember(groupId, theo, "Bruno");
    const cy = await addMember(groupId, theo, "Cy");
    await addExpense(groupId, theo, {
      description: "Dinner",
      occurredAt: Date.now(),
      amountMinor: 10_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: ana,
      payers: { [ana]: 6_000, [bruno]: 4_000 },
      split: { mode: "equal", members: [theo, ana, bruno, cy] },
    });
    await addMember(groupId, theo, "Zoe");
    await addExpense(groupId, theo, {
      description: "Taxi",
      occurredAt: Date.now(),
      amountMinor: 9_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "equal", members: [theo, ana, bruno, cy] },
    });

    const [taxi, , dinner] = await described(groupId);
    // A sum, biggest first, each person kept whole where the line wraps.
    expect(dinner!.diff!.now).toBe("€100.00 · paid by Ana\u00a060.00 + Bruno\u00a040.00");
    expect(dinner!.shares).toEqual(["for everyone · 25.00 each"]);
    expect(taxi!.shares).toEqual(["for everyone but Zoe · 22.50 each"]);
  });

  it("puts a new entry's shares a figure at a time, the crowd last as everyone else", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const ana = await addMember(groupId, theo, "Ana");
    const bruno = await addMember(groupId, theo, "Bruno");
    const cy = await addMember(groupId, theo, "Cy");
    const dee = await addMember(groupId, theo, "Dee");
    await addExpense(groupId, theo, {
      description: "Dinner",
      occurredAt: Date.now(),
      amountMinor: 10_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "shares", weights: { [ana]: 7, [bruno]: 7, [cy]: 2, [dee]: 2, [theo]: 2 } },
    });
    await addExpense(groupId, theo, {
      description: "Refund",
      kind: "income",
      occurredAt: Date.now(),
      amountMinor: 3_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: ana,
      split: { mode: "equal", members: [theo, ana, bruno] },
    });

    const [refund, dinner] = await described(groupId);
    expect(dinner!.shares).toEqual(["Ana, Bruno 35.00", "everyone else 10.00"]);
    expect(refund!.diff!.now).toBe("€30.00 · received by Ana");
    expect(refund!.shares).toEqual(["for Ana, Bruno, Theo · 10.00 each"]);
  });

  it("reads the payers in that same order", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const ana = await addMember(groupId, theo, "Ana");
    const expenseId = await addExpense(groupId, theo, {
      description: "Beers",
      occurredAt: Date.now(),
      amountMinor: 10_000,
      currency: "EUR",
      rateToBase: "1",
      paidBy: theo,
      split: { mode: "equal", members: [theo, ana] },
    });
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 6_000, [ana]: 4_000 } });

    const [latest] = await described(groupId);
    expect(latest!.rows).toEqual([
      { name: "Ana", mark: "+", now: "40.00" },
      { name: "Theo", was: "100.00", now: "60.00" },
    ]);
  });

  it("stays quiet about a mode swapped for one that means the same", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    // One part each is evenly, written differently — so the edit that carries
    // it is the amount change and nothing else.
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "shares", weights: { [theo]: 1, [marie]: 1 } },
      amountMinor: 12_500,
    });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).toContain("split");
    expect(latest!.said).toBe("Theo changed the amount");
  });

  // An entry is saved whole, so one revision routinely carries several changed
  // fields. Ranking them and printing the winner is how a permanent record came
  // to say the amount was €120 under an edit that had just put it back to €90 —
  // so where more than one moved, none of them gets the sentence.
  it("lists every field the same save changed, ranking none of them", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    const sam = await addMember(groupId, theo, "Sam");
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "equal", members: [theo, marie, sam] },
      amountMinor: 12_000,
      description: "Beers and chips",
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo edited this expense");
    expect(latest!.diff).toBeUndefined();
    // Every share moved with the amount, so the rows are Sam joining and one
    // row for the two whose share went from half of €100 to a third of €120.
    const [involved, ...rest] = latest!.also!;
    expect(involved).toEqual({
      label: "Who’s involved",
      rows: [
        { name: "Sam", mark: "+", now: "40.00" },
        { name: "Marie, Theo", was: "50.00", now: "40.00" },
      ],
    });
    expect(rest).toEqual([
      { label: "Amount", was: "€100.00", now: "€120.00", figure: true },
      { label: "Description", was: "Beers", now: "Beers and chips" },
    ]);
  });

  // The case history exists for: whose save put the figure back, and to what.
  it("never lets a reverted amount go unmentioned", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, marie, expenseId, { amountMinor: 12_000 });
    // What Marie's phone posts when it saves an entry it had not seen Theo's
    // amount for: the whole entity as she has it, reverting the figure.
    await editExpense(groupId, theo, expenseId, {
      amountMinor: 10_000,
      split: { mode: "equal", members: [theo] },
    });

    const [latest] = await described(groupId);
    expect(latest!.also).toContainEqual({ label: "Amount", was: "€120.00", now: "€100.00", figure: true });
  });

  it("leaves a revision that changed one field with its own sentence", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { description: "Beers and chips" });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed the description");
    expect(latest!.diff).toEqual({ was: "Beers", now: "Beers and chips" });
    expect(latest!.also).toBeUndefined();
  });

  // A crossing is the sentence a person reads that edit by — but only while it
  // is the whole of what the save did.
  it("puts a crossing into an income on a line with everything else it moved", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { kind: "income", amountMinor: 12_500 });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo edited this income");
    expect(latest!.also).toEqual([
      { label: "Kind", was: "Expense", now: "Income" },
      { label: "Amount", was: "€100.00", now: "€125.00", figure: true },
    ]);
  });

  it("prices an exact split in real money", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "exact", amounts: { [theo]: 7_000, [marie]: 3_000 } },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo split it as amounts");
    expect(latest!.rows).toEqual([
      { name: "Marie", was: "50.00", now: "30.00" },
      { name: "Theo", was: "50.00", now: "70.00" },
    ]);
  });

  it("names a currency change that left the figure alone", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    // The same number of minor units at a rate of 1: the amount fields are all
    // unchanged, so the revision carries `currency` and where its rate came from.
    await editExpense(groupId, theo, expenseId, { currency: "PLN", rateToBase: "1", rateSource: "typed" });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).toEqual(["currency", "rateSource"]);
    expect(latest!.said).toBe("Theo changed the currency");
  });

  it("gives a new currency's rate as it is now, and none back in the group's", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "PLN");
    await editExpense(groupId, theo, expenseId, { currency: "USD", rateToBase: "0.92", amountMinor: 2_500 });
    let [latest] = await described(groupId);
    expect(latest!.also!.find((a) => a.label === "Rate")).toEqual({ label: "Rate", now: "0.92", figure: true });

    await editExpense(groupId, theo, expenseId, { currency: "EUR", rateToBase: "1" });
    [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).toContain("rateToBase");
    expect(latest!.also!.map((a) => a.label)).not.toContain("Rate");
  });

  it("names a rate change that left the figure alone", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "PLN");
    // 100.00 PLN at 1.000 and at 1.0000 are the same 10000 minor units.
    await editExpense(groupId, theo, expenseId, { rateToBase: "1.0000" });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).toEqual(["rateToBase"]);
    expect(latest!.said).toBe("Theo changed the rate");
  });

  it("still calls a moved figure an amount change", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { amountMinor: 12_500 });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed the amount");
  });

  it("keeps the bookkeeping of `kind` out of the sentence", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    // The form always sends a kind; an expense is the absence of one on the
    // log, so this edit changed the amount and nothing else.
    await editExpense(groupId, theo, expenseId, { kind: "expense", amountMinor: 12_500 });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).not.toContain("kind");
    expect(latest!.said).toBe("Theo changed the amount");
  });

  it("still names a real crossing between the two", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { kind: "income" });
    expect((await described(groupId))[0]!.said).toBe("Theo turned this into an income");
    await editExpense(groupId, theo, expenseId, { kind: "expense" });
    expect((await described(groupId))[0]!.said).toBe("Theo turned this back into an expense");
  });

  // `paidBy` stays on the largest contributor, so adding a co-payer moves
  // `payers` alone — which must still produce a sentence.
  it("names a co-payer added beside the person who was already paying", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      payers: { [theo]: 6_000, [marie]: 4_000 },
    });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).toEqual(["payers"]);
    expect(latest!.said).toBe("Theo changed who paid");
    // What each of them put in, not just that there are two.
    expect(latest!.rows).toEqual([
      { name: "Marie", mark: "+", now: "40.00" },
      { name: "Theo", was: "100.00", now: "60.00" },
    ]);
  });

  it("keeps the payers on a line of their own when the save moved more", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      payers: { [theo]: 6_000, [marie]: 4_000 },
      description: "Beers and chips",
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo edited this expense");
    const payers = latest!.also!.find((a) => a.label === "Who paid");
    expect(payers!.rows).toContainEqual({ name: "Marie", mark: "+", now: "40.00" });
    expect(latest!.also).toContainEqual(
      { label: "Description", was: "Beers", now: "Beers and chips" });
  });

  it("says whose contribution moved when the payers themselves did not", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 6_000, [marie]: 4_000 } });
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 7_000, [marie]: 3_000 } });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed how much each put in");
    expect(latest!.rows).toEqual([
      { name: "Marie", was: "40.00", now: "30.00" },
      { name: "Theo", was: "60.00", now: "70.00" },
    ]);
  });

  it("says nothing about a payer map collapsed back to the one payer it meant", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 6_000, [marie]: 4_000 } });
    const before = (await described(groupId)).length;
    // Everything on Theo again: one contributor is stored as no `payers` at
    // all, so this is the single payer it already named.
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 10_000, [marie]: 0 } });

    const [latest] = await described(groupId);
    expect((await described(groupId)).length).toBe(before + 1);
    expect(latest!.said).toBe("Theo changed who paid");
    expect(latest!.rows).toEqual([
      { name: "Marie", mark: "−", was: "40.00" },
      { name: "Theo", was: "60.00", now: "100.00" },
    ]);
  });

  // An income is received, not paid — and the log only knows it is one by
  // reading the entity, since `kind` moved on some earlier revision.
  it("asks the payer question the other way round for an income", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { kind: "income" });
    await editExpense(groupId, theo, expenseId, { payers: { [theo]: 6_000, [marie]: 4_000 } });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who received it");
    expect(latest!.rev.changes.map((c) => c.field)).not.toContain("kind");
  });

  it("keeps calling an income an income long after the crossing", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { kind: "income" });
    await editExpense(groupId, theo, expenseId, {
      amountMinor: 12_500, description: "Deposit back",
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo edited this income");
  });

  // A figure in the entry's own currency printed with the group's symbol is a
  // wrong number on a permanent record.
  it("prices each figure in the currency it is actually in", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "PLN");
    // Twice the zloty at half the rate: the base figure never moves, so the
    // only amount on this revision is the one in the entry's own currency.
    await editExpense(groupId, theo, expenseId, { amountMinor: 20_000, rateToBase: "0.5" });

    const [latest] = await described(groupId);
    expect(latest!.rev.changes.map((c) => c.field)).not.toContain("baseAmountMinor");
    const amount = latest!.also!.find((a) => a.label === "Amount");
    expect(amount!.now).not.toContain("€");
    expect(amount!.now).toContain("200");
  });

  it("says a receipt arrived, and how much of one", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [
        { label: "Salad", amount: "4.00" },
        { label: "Beer", amount: "6.00" },
      ],
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo added a receipt");
    expect(latest!.diff).toEqual({ now: "2 items" });
  });

  // "6 items → 7 items" over a re-read bill says nothing about which.
  it("lists what a changed bill changed, line by line", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [
        { label: "Salad", amount: "4.00" },
        { label: "Beer", amount: "6.00", quantity: 2 },
        { label: "Soup", amount: "3.00" },
      ],
    });
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [
        { label: "Beer", amount: "9.00", quantity: 3 },
        { label: "Salad", amount: "4.00" },
        { label: "Bread", amount: "1.50" },
      ],
      receiptTip: "2.00",
      receiptCharges: [{ label: "Coperto", amount: "1.50" }],
      receiptDiscounts: [{ label: "Happy hour", amount: "1.00" }],
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed the receipt");
    // The salad moved down the bill and nowhere else: no row.
    expect(latest!.rows).toEqual([
      { name: "Beer", was: "2× 6.00", now: "3× 9.00", item: true },
      { name: "Bread", mark: "+", now: "1.50", item: true },
      { name: "Soup", mark: "−", was: "3.00", item: true },
      { name: "Happy hour", mark: "+", now: "−1.00", item: true },
      { name: "Coperto", mark: "+", now: "1.50", item: true },
      { name: "Tip", mark: "+", now: "2.00", item: true },
    ]);
  });

  // `receiptExtras` reads it so, and a bill saved over writes it so.
  it("reads an older bill's tax as its first charge", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    const receiptItems = [{ label: "Salad", amount: "4.00" }];
    await editExpense(groupId, theo, expenseId, { receiptItems, receiptTax: "1.30" });
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [...receiptItems, { label: "Bread", amount: "1.50" }],
      receiptTax: null,
      receiptCharges: [{ label: "", amount: "1.30" }, { label: "Coperto", amount: "2.00" }],
    });

    const [latest] = await described(groupId);
    expect(latest!.rows).toEqual([
      { name: "Bread", mark: "+", now: "1.50", item: true },
      { name: "Coperto", mark: "+", now: "2.00", item: true },
    ]);
  });

  it("calls a retyped bill that read back the same a retyped bill", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    const receiptItems = [{ label: "Salad", amount: "4.00" }];
    await editExpense(groupId, theo, expenseId, { receiptItems, receiptText: "salad 4" });
    await editExpense(groupId, theo, expenseId, { receiptItems, receiptText: "1 salad 4.00" });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo retyped the bill");
    expect(latest!.rows).toBeUndefined();
  });

  // "Changed who had what" alone sends everybody to the entry to find out
  // whether it was their beer.
  it("says which lines changed hands, and what that did to the shares", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [{ label: "Salad", amount: "40.00" }, { label: "Beer", amount: "60.00" }],
      receiptInvolved: [theo, marie],
      receiptAssignments: [[theo], [theo, marie]],
      split: { mode: "receipt", weights: { [theo]: 7000, [marie]: 3000 } },
    });
    await editExpense(groupId, theo, expenseId, {
      receiptAssignments: [[marie], [theo, marie]],
      split: { mode: "receipt", weights: { [theo]: 3000, [marie]: 7000 } },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who had what");
    expect(latest!.rows).toEqual([
      { name: "Salad: Theo → Marie", item: true },
      { name: "Marie +40.00 · Theo −40.00" },
    ]);
  });

  // The grid's first filling: the split goes from evenly to by items, and
  // every line was nobody's — "Salad: nobody → Theo" was the failure.
  it("calls a grid filled for the first time a split by items", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    const receiptItems = [{ label: "Salad", amount: "40.00" }, { label: "Beer", amount: "60.00" }];
    await editExpense(groupId, theo, expenseId, { receiptItems });
    await editExpense(groupId, theo, expenseId, {
      receiptInvolved: [theo, marie],
      receiptAssignments: [[theo], [theo, marie]],
      split: { mode: "receipt", weights: { [theo]: 7000, [marie]: 3000 } },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo split it by items");
    expect(latest!.rows).toEqual([
      { name: "Salad: Theo", item: true },
      { name: "Beer: Marie, Theo", item: true },
      { name: "At the table: Marie, Theo", item: true },
      { name: "Theo +20.00 · Marie −20.00" },
    ]);
  });

  // Reassigning a line to somebody else can leave the shares exactly where
  // they were, and then the grid is the only thing that moved.
  it("names a who-had-what grid that moved nothing else", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [{ label: "Salad", amount: "50.00" }, { label: "Beer", amount: "50.00" }],
      receiptAssignments: [[theo], [marie]],
      split: { mode: "receipt", weights: { [theo]: 5000, [marie]: 5000 } },
    });
    await editExpense(groupId, theo, expenseId, { receiptAssignments: [[marie], [theo]] });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who had what");
  });

  // The translate toggle is saved with the bill, so it is somebody's edit.
  it("names the bill being read in English, and back", async () => {
    const { groupId, theo, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { receiptEnglish: true });
    const [on] = await described(groupId);
    expect(on!.said).toBe("Theo showed the bill in English");
    await editExpense(groupId, theo, expenseId, { receiptEnglish: null });
    const [off] = await described(groupId);
    expect(off!.said).toBe("Theo showed the bill as printed");
  });

  // Splitting "Salad ×2" into portions is a change of shape, not of the bill:
  // "6 items → 7 items" for a fold and unfold is the failure.
  it("reads a line split into portions as the same receipt", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [{ label: "Soup", amount: "3.00" }, { label: "Salad", amount: "9.00", quantity: 2 }],
      receiptInvolved: [theo, marie],
      receiptAssignments: [[theo], [theo, marie]],
    });
    const split = [
      { label: "Soup", amount: "3.00" },
      { label: "Salad", amount: "4.50", quantity: null, portionOf: 2 },
      { label: "Salad", amount: "4.50", quantity: null, portionOf: 2 },
    ];
    await editExpense(groupId, theo, expenseId, {
      receiptItems: split, receiptAssignments: [[theo], [theo, marie], [marie, theo]],
    });
    const [same] = await described(groupId);
    expect(same!.said).not.toContain("receipt");
    expect(same!.said).not.toContain("who had what");

    // The portions then going to different people is a change of who had what.
    await editExpense(groupId, theo, expenseId, { receiptAssignments: [[theo], [theo], [marie]] });
    const [moved] = await described(groupId);
    expect(moved!.said).toBe("Theo changed who had what");
  });

  // A receipt's weights are minor units, not parts a person chose, so the
  // sentence names the mode and the bill ("×3943 parts" is the failure).
  it("names the mode and the bill, and never counts the weights as parts", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [{ label: "Salad", amount: "40.00" }, { label: "Beer", amount: "60.00" }],
      receiptInvolved: [theo, marie],
      receiptAssignments: [[marie], [theo]],
      split: { mode: "receipt", weights: { [theo]: 6000, [marie]: 4000 } },
    });

    const [latest] = await described(groupId);
    // Only what a person reads: the raw weights are in the op, as they should
    // be, and the question is what the log makes of them.
    const printed = JSON.stringify([latest!.said, latest!.diff, latest!.also]);
    expect(printed).not.toContain("part");
    expect(printed).not.toContain("6000");
    // The split moved, and this is what moved it — the grid, not a number
    // somebody typed into As parts. The mode is how the money divides ("By
    // items"); the bill it was read off is its own line ("Receipt").
    expect(printed).toContain("Split by items");
    expect(printed).toContain("Receipt");
  });

  it("names the mode as Items when leaving the tab is all the save did", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      receiptItems: [{ label: "Salad", amount: "50.00" }, { label: "Beer", amount: "50.00" }],
      receiptInvolved: [theo, marie],
      receiptAssignments: [[theo], [marie]],
      split: { mode: "receipt", weights: { [theo]: 5000, [marie]: 5000 } },
    });
    // Back to Evenly: the same money, split the same way, written differently.
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "equal", members: [theo, marie] },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed how the split is written");
    expect(latest!.diff).toEqual({ was: "Items", now: "Evenly" });
  });

  // The mode is a last resort, not a field: it is dropped beside a real change
  // (the test above), and said where it is the whole of the save.
  it("names the mode when rewriting the split is all the save did", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, {
      split: { mode: "shares", weights: { [theo]: 1, [marie]: 1 } },
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed how the split is written");
    expect(latest!.diff).toEqual({ was: "Evenly", now: "Parts" });
  });

  it("says a deleted entry was restored, and a transfer too", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    const transferId = await recordSettlement(groupId, theo, {
      fromMember: marie, toMember: theo, amountMinor: 500, currency: "EUR", rateToBase: "1", occurredAt: 1,
    });
    await deleteExpense(groupId, theo, expenseId);
    await deleteSettlement(groupId, theo, transferId);
    await restoreEntry(groupId, theo, "expense", expenseId);
    await restoreEntry(groupId, theo, "settlement", transferId);
    const said = (await described(groupId)).map((d) => d.said);
    expect(said).toContain("Theo deleted this expense");
    expect(said).toContain("Theo restored this expense");
    expect(said).toContain("Theo restored a transfer");
  });

  it("puts both sides of a transfer on the line when they swap", async () => {
    const { groupId, theo, marie } = await sharedExpense();
    const settlementId = await recordSettlement(groupId, theo, {
      fromMember: theo, toMember: marie, amountMinor: 3_000,
      currency: "EUR", rateToBase: "1", occurredAt: 2,
    });
    await editSettlement(groupId, theo, settlementId, {
      fromMember: marie, toMember: theo,
    });

    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who it was between");
    expect(latest!.diff).toEqual({ was: "Theo → Marie", now: "Marie → Theo" });
  });

  it("names the member a membership revision is about, not the actor", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const marie = await addMember(groupId, theo, "Marie");
    await addMember(groupId, theo, "Sam");
    await removeMember(groupId, theo, marie);

    const said = (await described(groupId)).map((d) => d.said);
    expect(said).toContain("Theo joined the group");
    expect(said.filter((s) => s === "Theo joined the group")).toHaveLength(1);
    expect(said).toContain("Theo added Marie");
    expect(said).toContain("Theo added Sam");
    expect(said).toContain("Theo removed Marie");
  });

  // Nobody pressed anything for this line, so it names the reason rather than
  // the phone: a removal the log had already contradicted, undone.
  it("says why a member the group had removed is back", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const marie = await addMember(groupId, theo, "Marie");
    // The merge two offline phones produce: a transfer to Marie, and Marie
    // removed.
    await recordSettlement(groupId, theo, {
      fromMember: marie, toMember: theo, amountMinor: 3000,
      currency: "EUR", rateToBase: "1", occurredAt: 2,
    });
    await removeMember(groupId, theo, marie);

    await healGroup(groupId);

    expect((await described(groupId))[0]!.said)
      .toBe("Marie was removed, but an entry still names them: added back");
  });

  it("lets somebody who joins on their own phone say so themselves", async () => {
    const { groupId } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    // The claim screen adds you before this phone speaks for anybody.
    await addMember(groupId, undefined, "Marie");

    expect((await described(groupId))[0]!.said).toBe("Marie joined the group");
  });

  // A rate's revisions land in the feed like any other, and its entity id is
  // the currency, so the sentence names it without a lookup (and never reads
  // as "renamed the group").
  it("names the currency an old registry revision is about", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    const members = new Map<string, Member>(
      (await db().members.where("groupId").equals(groupId).toArray()).map((m) => [m.id, m]));
    const feed = async () => activityFeed(await opsForGroup(groupId))
      .filter((rev) => rev.entity === "rate")
      .map((rev) => describe(rev, "Theo", members, "EUR"));

    await oldRateOp(groupId, theo, "create", "0.0921");
    const [set] = await feed();
    expect(set!.what).toBe("Theo set the MAD rate");
    expect(set!.diff).toEqual({ now: "1 MAD = 0.0921 EUR" });

    await oldRateOp(groupId, theo, "update", "0.095");
    const [changed] = await feed();
    expect(changed!.what).toBe("Theo changed the MAD rate");
    expect(changed!.diff).toEqual({ was: "1 MAD = 0.0921 EUR", now: "1 MAD = 0.095 EUR" });

    await oldRateOp(groupId, theo, "delete");
    expect((await feed())[0]!.what).toBe("Theo removed the MAD rate");
  });

  it("says the healer wrote the old rate onto an entry, and nothing else", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    await oldRateOp(groupId, theo, "create", "0.1");
    await appendOps(groupId, theo, [{
      entity: "expense", entityId: "e-old", kind: "create",
      patch: {
        createdAt: 1, description: "Nomad", occurredAt: 1, amountMinor: 62_000, currency: "MAD",
        rateToBase: "0.0921", baseAmountMinor: 5710, paidBy: theo, split: { mode: "equal", members: [theo] },
      },
    }]);
    expect(await healGroup(groupId)).toBe(1);
    const members = new Map<string, Member>(
      (await db().members.where("groupId").equals(groupId).toArray()).map((m) => [m.id, m]));
    const [healed] = activityFeed(await opsForGroup(groupId))
      .filter((rev) => rev.entity === "expense")
      .map((rev) => describe(rev, "Theo", members, "EUR"));
    expect(healed!.what).toBe("The group’s MAD rate was written onto this entry, as each now keeps its own");

    // A person's save after it is an ordinary edit, though it carries the same source.
    await editExpense(groupId, theo, "e-old", { description: "Nomad, dinner" });
    const [edited] = activityFeed(await opsForGroup(groupId))
      .filter((rev) => rev.entity === "expense")
      .map((rev) => describe(rev, "Theo", members, "EUR"));
    expect(edited!.what).not.toContain("written onto");
  });

  it("describes every revision a whole group's life can produce", async () => {
    const { groupId, theo, expenseId } = await expenseIn("EUR", "EUR");
    await editExpense(groupId, theo, expenseId, { currency: "PLN", rateToBase: "1" });
    await editExpense(groupId, theo, expenseId, { rateToBase: "4.30" });
    await editExpense(groupId, theo, expenseId, { description: "Beers and chips" });
    await oldRateOp(groupId, theo, "create", "0.0921");
    await oldRateOp(groupId, theo, "delete");

    const all = await described(groupId);
    expect(all.length).toBeGreaterThan(4);
    for (const { said } of all) expect(said).not.toBe("");
  });
});

suite("describe, payment info", () => {
  beforeEach(wipe);

  it("says added, changed and removed, with what it was and is", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Siurek", baseCurrency: "EUR", myName: "Theo",
    });
    await setPaymentInfo(groupId, theo, "IBAN PL00\nor Revolut @theo");
    await setPaymentInfo(groupId, theo, "Revolut @theo");
    await setPaymentInfo(groupId, theo, "  ");
    const [removed, changed, added] = await described(groupId);
    expect(added).toMatchObject({ said: "Theo added their payment info", diff: { now: "IBAN PL00\nor Revolut @theo" } });
    expect(changed).toMatchObject({
      said: "Theo changed their payment info",
      diff: { was: "IBAN PL00\nor Revolut @theo", now: "Revolut @theo" },
    });
    expect(removed).toMatchObject({ said: "Theo removed their payment info", diff: { was: "Revolut @theo" } });
  });
});

suite("describe, a split by days", () => {
  beforeEach(wipe);

  const stay = (from: string, stays: Record<string, string>) =>
    ({ mode: "days" as const, unit: "night" as const, from, count: Object.values(stays)[0]!.length, stays });

  it("says when a new stay is before what each owes", async () => {
    const { groupId, theo, marie } = await sharedExpense();
    await addExpense(groupId, theo, {
      description: "Cabin", occurredAt: Date.now(), amountMinor: 30_000, currency: "EUR", rateToBase: "1",
      paidBy: theo, split: stay("2026-05-14", { [theo]: "111", [marie]: "100" }),
    });
    const [latest] = await described(groupId);
    expect(latest!.shares![0]).toBe("3 days, Thu 14 May – Sun 17 May");
  });

  it("says becoming a stay with its dates", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11", [marie]: "01" }) });
    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo split it by days");
    expect(latest!.rows![0]).toEqual({ name: "Dates", now: "2 days, Thu 14 May – Sat 16 May", item: true });
  });

  it("says whose days moved, the dates, and what that did to whom", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11", [marie]: "01" }) });
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11", [marie]: "11" }) });
    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who stayed when");
    expect(latest!.rows).toEqual([
      { name: "Marie", was: "1 day", now: "2 days" },
      { name: "Marie +25.00 · Theo −25.00" },
    ]);
  });

  it("says a stay moved whole as its dates, and nobody else", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11", [marie]: "11" }) });
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-15", { [theo]: "11", [marie]: "11" }) });
    const [latest] = await described(groupId);
    expect(latest!.said).toBe("Theo changed who stayed when");
    expect(latest!.rows).toEqual([
      { name: "Dates", was: "Thu 14 May – Sat 16 May", now: "Fri 15 May – Sun 17 May", item: true },
    ]);
  });

  it("says the days of somebody who kept their count but moved them", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "111", [marie]: "100" }) });
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "111", [marie]: "001" }) });
    const [latest] = await described(groupId);
    expect(latest!.rows).toEqual([{ name: "Marie", was: "Thu 14 May – Fri 15 May", now: "Sat 16 May – Sun 17 May" }]);
  });

  it("marks somebody who came or went with their days", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11" }) });
    await editExpense(groupId, theo, expenseId, { split: stay("2026-05-14", { [theo]: "11", [marie]: "01" }) });
    const [latest] = await described(groupId);
    expect(latest!.rows![0]).toEqual({ name: "Marie", mark: "+", now: "1 day" });
  });

  it("reads an older stay by days as nights, and survives a broken one", async () => {
    const { groupId, theo, marie, expenseId } = await sharedExpense();
    await editExpense(groupId, theo, expenseId, { split: { ...stay("2026-05-14", { [theo]: "11", [marie]: "01" }), unit: "day" } });
    await editExpense(groupId, theo, expenseId, { split: { ...stay("2026-05-14", { [theo]: "11" }), count: -3 } });
    const all = await described(groupId);
    expect(all[1]!.rows![0]).toEqual({ name: "Dates", now: "2 days, Thu 14 May – Sat 16 May", item: true });
    for (const { said } of all) expect(said).not.toBe("");
  });
});
