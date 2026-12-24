import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveGroupCrypto, foldOps, openOp, sealOp, type Op, type SealedOp } from "@bida/core";
import { db } from "./dexie";
import { formatHlc, createHlcState } from "@bida/core";
import { addExpense, addMember, createGroup, forgetGroup, markEditsSeen, saveGroupKey } from "./commands";
import { getDevice, updateDevice } from "./device";
import {
  IDLE_MS, SWEEP_MS, TICK_MS, byRecency, flushOnHide, groupOnScreen, planTick, pullWholeGroup, scheduleSync,
  startSyncLoop, syncAll, applyStash,
  PUSH_CHUNK, pullProgress, syncGroup, watchPullProgress, type PullProgress,
} from "./sync";
import { VERSION } from "../version";
import * as fold from "./fold";
import { stubPage } from "./page.test-helper";

/**
 * The sync engine: ship unsynced ops out, absorb what comes back, never lose
 * or duplicate. The wire format (docs/sync.md) runs against a mocked fetch;
 * the real round trip is apps/api's.
 *
 * The mock is as ignorant as the real server: sealed ops in, sealed ops out
 * (ADR-0036). `serverOps` is a peer's phone sealing what this one must open.
 */

/** What a peer pushed, as the server would hand it back: sealed, never plain. */
async function serverOps(groupId: string, ops: readonly Op[]): Promise<SealedOp[]> {
  const key = await db().groupKeys.get(groupId);
  const crypto = await deriveGroupCrypto(key!.secret, groupId);
  return Promise.all(ops.map((op) => sealOp(crypto, op)));
}

async function wipe() {
  const d = db();
  await Promise.all([
    d.ops.clear(), d.groups.clear(), d.members.clear(), d.expenses.clear(),
    d.settlements.clear(), d.attachments.clear(), d.device.clear(), d.groupKeys.clear(),
  ]);
}

describe("syncGroup", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  it("sends a long queue in rounds, not as one request", async () => {
    const { groupId } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    const me = (await db().members.where("groupId").equals(groupId).toArray())[0]!;
    // A fortnight offline: two full rounds and a partial one. Tied to the
    // chunk, not a figure: 210 inserts outlasted vitest's 5s on a busy runner.
    for (let i = 0; i < 2 * PUSH_CHUNK + 10; i++) {
      await addExpense(groupId, me.id, {
        description: `tagine ${i}`, occurredAt: 1, amountMinor: 1200, currency: "EUR",
        rateToBase: "1", paidBy: me.id,
        split: { mode: "equal", members: [me.id] },
      });
    }
    const queued = await db().ops.where("groupId").equals(groupId).toArray();
    expect(queued.length).toBeGreaterThan(PUSH_CHUNK);

    const rounds: { ops: number; since: number }[] = [];
    const sent: string[] = [];
    let seq = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      rounds.push({ ops: body.ops.length, since: body.since });
      sent.push(...body.ops.map((op) => op.id));
      const assigned = Object.fromEntries(body.ops.map((op) => [op.id, ++seq]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: seq }));
    }));

    const outcome = await syncGroup(groupId);

    expect(outcome?.pushed).toBe(queued.length);
    expect(rounds.length).toBe(Math.ceil(queued.length / PUSH_CHUNK));
    expect(Math.max(...rounds.map((r) => r.ops))).toBeLessThanOrEqual(PUSH_CHUNK);
    // Each round carries the cursor the one before it earned, so the second
    // request is not answered with everything the first already stored.
    expect(rounds[1]!.since).toBe(rounds[0]!.ops);
    // In the order they were written, so the group's own `create` is in the
    // first round, not wherever its random id sorts.
    const hlcOf = new Map(queued.map((op) => [op.id, op.hlc]));
    const order = sent.map((id) => hlcOf.get(id)!);
    expect(order).toEqual([...order].sort());
    const create = queued.find((op) => op.entity === "group" && op.kind === "create")!;
    expect(sent.indexOf(create.id)).toBeLessThan(PUSH_CHUNK);
    // And the whole queue is through: nothing was dropped between rounds.
    const left = await db().ops.where("groupId").equals(groupId)
      .and((op) => op.pending === 1).toArray();
    expect(left).toHaveLength(0);
  });

  it("gives up on a request that never answers, so the next run is not held behind it", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    // Stands in for the clock: the test says when patience runs out.
    const patience = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(patience.signal);
    // Parked: a connection the app went to the background on, answering nothing.
    const parkedFetch = vi.fn((_url: string, init: RequestInit) => new Promise((_ok, fail) => {
      init.signal?.addEventListener("abort", () => fail(init.signal!.reason));
    }));
    vi.stubGlobal("fetch", parkedFetch);

    const parked = syncGroup(groupId);
    await vi.waitFor(() => expect(parkedFetch).toHaveBeenCalled());
    patience.abort(new DOMException("timed out", "TimeoutError"));
    await expect(parked).rejects.toThrow("timed out");
    timeout.mockRestore();

    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }))));
    await expect(syncGroup(groupId)).resolves.toBeDefined();
  });

  it("lands the rest of a pull that carries an op it cannot open", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });

    const peer = (seq: number, description: string) => ({
      id: `op-${seq}`, groupId, entity: "expense" as const, entityId: `e-${seq}`,
      kind: "create" as const,
      patch: {
        description, occurredAt: 1, amountMinor: 1000, currency: "EUR", rateToBase: "1",
        baseAmountMinor: 1000, paidBy: theo, split: { mode: "equal", members: [theo] },
      },
      hlc: formatHlc(createHlcState("peer", Date.now(), seq)),
      actor: theo, note: null, createdAt: Date.now(), seq,
    });
    const sealed = await serverOps(groupId, [peer(1, "Riad"), peer(3, "Tagine")]);
    // Between them, a row this build has no way to read — the shape the seal's
    // version byte takes the day it moves.
    const ops = [sealed[0]!, { id: "op-2", groupId, sealed: "AAAAAAAA", seq: 2 }, sealed[1]!];
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops, latestSeq: 3 })),
    ));

    const outcome = await syncGroup(groupId);

    expect(outcome?.pulled).toBe(2);
    const stored = await db().ops.where("groupId").equals(groupId).toArray();
    expect(stored.map((op) => op.id)).toEqual(expect.arrayContaining(["op-1", "op-3"]));
    expect(stored.find((op) => op.id === "op-2")).toBeUndefined();
    // Skipped, so the cursor moved past it — and written down, because the one
    // way back to it is winding `lastSeq` to `fromSeq - 1`.
    const key = await db().groupKeys.get(groupId);
    expect(key?.lastSeq).toBe(3);
    expect(key?.unreadable?.count).toBe(1);
    expect(key?.unreadable?.fromSeq).toBe(2);
    // And the group is usable: both readable expenses folded.
    expect(await db().expenses.where("groupId").equals(groupId).count()).toBe(2);
  });

  it("skips a stamp no clock could write instead of failing every sync after it", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const expense = (seq: number, hlc: string) => ({
      id: `op-${seq}`, groupId, entity: "expense" as const, entityId: `e-${seq}`,
      kind: "create" as const,
      patch: {
        description: `e${seq}`, occurredAt: 1, amountMinor: 1000, currency: "EUR",
        rateToBase: "1", baseAmountMinor: 1000, paidBy: theo,
        split: { mode: "equal", members: [theo] },
      },
      hlc, actor: theo, note: null, createdAt: Date.now(), seq,
    });
    // The middle one overflows the counter inside the commit unless handled —
    // a rollback that would repeat on every retry, for every phone.
    const ops = await serverOps(groupId, [
      expense(1, formatHlc(createHlcState("peer", Date.now(), 0))),
      expense(2, "999999999999999-99999-evil"),
      expense(3, formatHlc(createHlcState("peer", Date.now(), 1))),
    ]);
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops, latestSeq: 3 })),
    ));

    const outcome = await syncGroup(groupId);

    expect(outcome?.pulled).toBe(2);
    expect((await db().groupKeys.get(groupId))?.unreadable).toMatchObject({ count: 1, fromSeq: 2 });
    // And the clock was not dragged to the end of time by it.
    expect((await getDevice()).hlcPhysical).toBeLessThan(10 ** 14);
  });

  it("holds back a stamp more than a day ahead, and takes it once the wall catches up", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const start = Date.now();
    const twoDaysAhead = start + 2 * 24 * 3600_000;
    const ops = await serverOps(groupId, [{
      id: "op-1", groupId, entity: "expense", entityId: "e-1", kind: "create",
      patch: {
        description: "Riad", occurredAt: 1, amountMinor: 1000, currency: "EUR",
        rateToBase: "1", baseAmountMinor: 1000, paidBy: theo,
        split: { mode: "equal", members: [theo] },
      },
      hlc: formatHlc(createHlcState("fast", twoDaysAhead, 0)),
      actor: theo, note: null, createdAt: start, seq: 1,
    }]);
    const asked: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      asked.push(body.since);
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, 2 + i]));
      const latestSeq = 1 + body.ops.length;
      return new Response(JSON.stringify({ assigned, ops: body.since < 1 ? ops : [], latestSeq }));
    }));

    await syncGroup(groupId);
    // Not folded, and not adopted: this phone's clock is still its own.
    expect(await db().expenses.get("e-1")).toBeUndefined();
    expect((await getDevice()).hlcPhysical).toBeLessThan(start + 24 * 3600_000);
    const held = (await db().groupKeys.get(groupId))?.unreadable;
    expect(held).toMatchObject({ count: 1, fromSeq: 1, retryAt: twoDaysAhead - 24 * 3600_000 });

    // Before then, the cursor stays where it is.
    await syncGroup(groupId);
    expect(asked.at(-1)).toBeGreaterThanOrEqual(1);

    // Three days on, it is a day behind the wall: wound back for, and taken.
    vi.useFakeTimers({ toFake: ["Date"], now: start + 3 * 24 * 3600_000 });
    try {
      await syncGroup(groupId);
    } finally {
      vi.useRealTimers();
    }
    expect(asked.at(-1)).toBe(0);
    expect(await db().expenses.get("e-1")).toBeDefined();
    expect((await db().groupKeys.get(groupId))?.unreadable).toBeUndefined();
  });

  it("winds back to what it skipped, once, on a build that did not skip it", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({
      groupId, secret: "shh", lastSeq: 9,
      unreadable: { count: 1, fromSeq: 4, at: 1, build: "0.9.0" },
    });
    const late = await serverOps(groupId, [{
      id: "op-4", groupId, entity: "expense", entityId: "e-4", kind: "create",
      patch: {
        description: "Riad", occurredAt: 1, amountMinor: 1000, currency: "EUR",
        rateToBase: "1", baseAmountMinor: 1000, paidBy: theo,
        split: { mode: "equal", members: [theo] },
      },
      hlc: formatHlc(createHlcState("peer", Date.now(), 0)),
      actor: theo, note: null, createdAt: Date.now(), seq: 4,
    }]);
    const asked: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      asked.push(body.since);
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, 10 + i]));
      // Only the first ask reaches back far enough to get the op again.
      const ops = body.since < 4 ? late : [];
      return new Response(JSON.stringify({ assigned, ops, latestSeq: 9 + body.ops.length }));
    }));

    await syncGroup(groupId);
    // This build reads it: the expense lands, and the record of it goes.
    expect(asked[0]).toBe(3);
    expect(await db().expenses.get("e-4")).toBeDefined();
    const key = await db().groupKeys.get(groupId);
    expect(key?.unreadable).toBeUndefined();
    expect(key?.lastSeq).toBeGreaterThanOrEqual(9);

    // Nothing left to wind back to, so the next run asks from the cursor.
    await syncGroup(groupId);
    expect(asked.at(-1)).toBe(key?.lastSeq);
  });

  /** A server holding `log`, a page of 500 seqs at a time; request `drop` fails. */
  function paged(log: readonly SealedOp[], head: number, drop?: number): number[] {
    const asked: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const { ops: up, since } = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      asked.push(since);
      if (asked.length === drop) throw new TypeError("network");
      const end = Math.max(since, Math.min(since + 500, head));
      return new Response(JSON.stringify({
        assigned: Object.fromEntries(up.map((op) => [op.id, head])),
        ops: log.filter((op) => op.seq! > since && op.seq! <= end),
        latestSeq: end, more: end < head, head,
      }));
    }));
    return asked;
  }

  const riad = (groupId: string, me: string, seq: number): Op => ({
    id: `op-${seq}`, groupId, entity: "expense", entityId: `e-${seq}`, kind: "create",
    patch: {
      description: "Riad", occurredAt: 1, amountMinor: 1000, currency: "EUR", rateToBase: "1",
      baseAmountMinor: 1000, paidBy: me, split: { mode: "equal", members: [me] },
    },
    hlc: formatHlc(createHlcState("peer", Date.now(), seq)),
    actor: me, note: null, createdAt: Date.now(), seq,
  });

  it("goes back for the rest of a rewind the connection dropped half way through", async () => {
    const { groupId, memberId: me } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await db().groupKeys.put({
      groupId, secret: "shh", lastSeq: 1000,
      unreadable: { count: 2, fromSeq: 4, at: 1, build: "0.9.0" },
    });
    const asked = paged(await serverOps(groupId, [riad(groupId, me, 4), riad(groupId, me, 900)]), 1000, 2);

    await expect(syncGroup(groupId)).rejects.toThrow("network");
    // The first page is in; what lies past it is still owed.
    expect((await db().groupKeys.get(groupId))?.unreadable).toMatchObject({ fromSeq: 504, build: "0.9.0" });

    await syncGroup(groupId);
    expect(asked).toEqual([3, 503, 503]);
    expect(await db().expenses.get("e-4")).toBeDefined();
    expect(await db().expenses.get("e-900")).toBeDefined();
    const key = await db().groupKeys.get(groupId);
    expect(key?.unreadable).toBeUndefined();
    expect(key?.lastSeq).toBe(1000);
  });

  it("keeps an op a rewind still cannot read, from any of its pages", async () => {
    const { groupId, memberId: me } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await db().groupKeys.put({
      groupId, secret: "shh", lastSeq: 1000,
      unreadable: { count: 2, fromSeq: 4, at: 1, build: "0.9.0" },
    });
    const log = [{ id: "op-4", groupId, sealed: "AAAAAAAA", seq: 4 },
      ...await serverOps(groupId, [riad(groupId, me, 900)])];
    const asked = paged(log, 1000);

    await syncGroup(groupId);
    expect(await db().expenses.get("e-900")).toBeDefined();
    expect((await db().groupKeys.get(groupId))?.unreadable).toMatchObject({ count: 1, fromSeq: 4, build: VERSION });
    await syncGroup(groupId);
    expect(asked).toEqual([3, 503, 1000]);
  });

  describe("an app killed between storing a pull and folding it", () => {
    /** Pulls e-4 and dies before the tables show it. */
    async function killed(): Promise<string> {
      const { groupId, memberId: me } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
      await saveGroupKey(groupId, "shh");
      paged(await serverOps(groupId, [riad(groupId, me, 4)]), 5);
      const spy = vi.spyOn(fold, "rebuild").mockRejectedValueOnce(new Error("killed"));
      await expect(syncGroup(groupId)).rejects.toThrow("killed");
      spy.mockRestore();
      expect(await db().ops.get("op-4")).toBeDefined();
      expect(await db().expenses.get("e-4")).toBeUndefined();
      return groupId;
    }

    it("shows it on the next sync, though that one pulls nothing", async () => {
      const groupId = await killed();
      expect((await syncGroup(groupId))?.pulled).toBe(0);
      expect(await db().expenses.get("e-4")).toBeDefined();
      expect((await db().groupKeys.get(groupId))?.unfolded).toBe(false);
    });

    it("shows it as the group opens, with no network", async () => {
      const groupId = await killed();
      vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
      await applyStash(groupId);
      expect(await db().expenses.get("e-4")).toBeDefined();
    });

    it("shows what a build before the mark left behind", async () => {
      const groupId = await killed();
      await db().groupKeys.update(groupId, { unfolded: undefined });
      await syncGroup(groupId);
      expect(await db().expenses.get("e-4")).toBeDefined();
    });
  });

  it("does not wind back again on the build that did the skipping", async () => {
    const { groupId } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({
      groupId, secret: "shh", lastSeq: 9,
      unreadable: { count: 1, fromSeq: 4, at: 1, build: VERSION },
    });
    const asked: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      asked.push(body.since);
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, 10 + i]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: 9 + body.ops.length }));
    }));

    await syncGroup(groupId);

    expect(asked[0]).toBe(9);
    expect((await db().groupKeys.get(groupId))?.unreadable?.fromSeq).toBe(4);
  });

  it("does nothing when this device holds no secret for the group", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await syncGroup("some-unknown-group");

    expect(result).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("holds a commit whose answer lands while the app is hidden until it is seen", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });

    // The phone goes to the background between asking and hearing back.
    const { page, parked, show } = stubPage();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      page.visibilityState = "hidden";
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, i + 1]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: body.ops.length }));
    }));

    let finished = false;
    const run = syncGroup(groupId).then(() => { finished = true; });
    await parked;
    expect(finished).toBe(false);
    const held = await db().ops.where("groupId").equals(groupId).toArray();
    expect(held.every((op) => op.pending === 1)).toBe(true);
    // And nothing new starts behind it while hidden.
    const fetches = (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await syncAll();
    expect((fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(fetches);

    show();
    await run;
    const after = await db().ops.where("groupId").equals(groupId).toArray();
    expect(after.every((op) => op.pending === 0)).toBe(true);
  });

  it("holds a deleted group's erasure until the app is seen", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });

    // The 410 comes off the same slow network, after the phone went to the back.
    const { page, parked, show } = stubPage();
    vi.stubGlobal("fetch", vi.fn(async () => {
      page.visibilityState = "hidden";
      return new Response("gone", { status: 410 });
    }));

    let finished = false;
    const run = syncGroup(groupId).then(() => { finished = true; });
    await parked;
    expect(finished).toBe(false);
    expect(await db().groups.get(groupId)).toBeDefined();
    expect(await db().groupKeys.get(groupId)).toBeDefined();

    show();
    await run;
    expect(await db().groups.get(groupId)).toBeUndefined();
    expect((await getDevice()).deletedGroups).toContain(groupId);
  });

  it("holds a failure's record until the app is seen", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });

    const { page, parked, show } = stubPage();
    vi.stubGlobal("fetch", vi.fn(async () => {
      page.visibilityState = "hidden";
      return new Response("down", { status: 503 });
    }));

    let settled = false;
    const run = syncGroup(groupId).catch(() => {}).then(() => { settled = true; });
    await parked;
    expect(settled).toBe(false);
    expect((await db().groupKeys.get(groupId))?.failure).toBeUndefined();

    show();
    await run;
    expect((await db().groupKeys.get(groupId))?.failure).toMatchObject({ count: 1, status: 503 });
  });

  it("pushes pending ops and marks them synced with the server's assigned seq", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const pendingBefore = await db().ops.where("groupId").equals(groupId).toArray();
    expect(pendingBefore.every((op) => op.pending === 1)).toBe(true);

    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[]; since: number };
      expect(body.since).toBe(0);
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, i + 1]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: body.ops.length }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncGroup(groupId);

    expect(outcome).toEqual({ pushed: pendingBefore.length, pulled: 0 });
    const after = await db().ops.where("groupId").equals(groupId).toArray();
    expect(after.every((op) => op.pending === 0)).toBe(true);
    expect(after.every((op) => typeof op.seq === "number")).toBe(true);
    expect((await db().groupKeys.get(groupId))?.lastSeq).toBe(pendingBefore.length);
  });

  /**
   * The decision in docs/invariants.md: a phone whose member was removed puts
   * them back, unconditionally, signing as the person being restored. Forgetting
   * the group is the exit — the sync loop skips a forgotten group, so the
   * argument ends rather than running forever.
   */
  it("puts this phone's own member back when the merge removed them", async () => {
    const { groupId, memberId: marie } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Marie",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });

    // Somebody else's phone removed her, later on the clock than anything here.
    const removal = {
      id: "op-removal", groupId, entity: "member" as const, entityId: marie,
      kind: "update" as const, patch: { deletedAt: Date.now() },
      hlc: formatHlc(createHlcState("peer", Date.now() + 3600_000, 0)),
      actor: "someone-else", note: null, createdAt: Date.now(), seq: 1,
    };
    const sealed = await serverOps(groupId, [removal]);
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops: sealed, latestSeq: 1 }), { status: 200 }),
    ));

    await syncGroup(groupId);

    expect((await db().members.get(marie))?.deletedAt).toBeNull();
    // Signed as the subject, and pending — the next run tells everyone else.
    const restore = (await db().ops.where("groupId").equals(groupId).toArray())
      .filter((op) => op.entityId === marie && op.kind === "update" && op.patch.deletedAt === null);
    expect(restore).toHaveLength(1);
    expect(restore[0]!.actor).toBe(marie);
    expect(restore[0]!.pending).toBe(1);
  });

  it("leaves somebody else's removal alone", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    const marie = await addMember(groupId, theo, "Marie");
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });

    const removal = {
      id: "op-removal", groupId, entity: "member" as const, entityId: marie,
      kind: "update" as const, patch: { deletedAt: Date.now() },
      hlc: formatHlc(createHlcState("peer", Date.now() + 3600_000, 0)),
      actor: theo, note: null, createdAt: Date.now(), seq: 1,
    };
    const sealed = await serverOps(groupId, [removal]);
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops: sealed, latestSeq: 1 }), { status: 200 }),
    ));

    await syncGroup(groupId);

    expect((await db().members.get(marie))?.deletedAt).toBeTruthy();
  });

  it("pulls remote ops and rebuilds so a second device folds to the same state", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await addExpense(groupId, theo, {
      description: "Riad", occurredAt: 1, amountMinor: 42000, currency: "EUR",
      rateToBase: "1", paidBy: theo, split: { mode: "equal", members: [theo] },
    });
    const remoteOps = (await db().ops.where("groupId").equals(groupId).toArray())
      .map(({ pending: _pending, ...op }) => ({ ...op, seq: 1 }));

    // Simulate a second device: same secret, nothing local yet.
    await wipe();
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });

    const sealed = await serverOps(groupId, remoteOps);
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops: sealed, latestSeq: 1 }), { status: 200 }),
    ));

    const outcome = await syncGroup(groupId);

    expect(outcome).toEqual({ pushed: 0, pulled: remoteOps.length });
    const group = await db().groups.get(groupId);
    expect(group?.name).toBe("Marrakech");
    const expenses = await db().expenses.where("groupId").equals(groupId).toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0]?.description).toBe("Riad");
    expect((await db().groupKeys.get(groupId))?.lastSeq).toBe(1);

    const ops = await db().ops.where("groupId").equals(groupId).toArray();
    expect(foldOps(ops).group?.name).toBe("Marrakech");
  });

  // Opening a group syncs it directly (app/g/page.tsx) rather than through
  // syncAll's guard, so it raced the loop's run for the same group: the same
  // ops pushed and pulled twice, and two rebuilds taking the readwrite lock on
  // every table while the screen was waiting to read them.
  it("joins a run already in flight for the same group", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }), { status: 200 });
    }));

    const first = syncGroup(groupId);
    const second = syncGroup(groupId);
    expect(second).toBe(first);
    await Promise.all([first, second]);
    expect(calls).toBe(1);

    // And the group is free to sync again once that run is done.
    await syncGroup(groupId);
    expect(calls).toBe(2);
  });

  /**
   * The claim the about screen makes, at the one place it can be broken: what
   * leaves this phone. If a future change routes an op to the server without
   * going through `sealOp`, this is what notices.
   */
  it("sends a sealed body and a derived token, never the secret or the words in it", async () => {
    const { groupId } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh-the-link-secret", lastSeq: 0 });
    let sent: { body: string; auth: string | null } | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent = {
        body: init.body as string,
        auth: new Headers(init.headers).get("Authorization"),
      };
      return new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }), { status: 200 });
    }));

    await syncGroup(groupId);

    expect(sent).toBeDefined();
    // Probes are long on purpose: base64 has no space in its alphabet and 64
    // symbols in it, so a three-letter one like "EUR" turns up in a few hundred
    // random characters by chance — see the note in core's seal.test.ts. The
    // exact key set below is what actually pins the envelope down.
    for (const probe of ["Marrakech", "baseCurrency", "colorSeed", "claimedAt",
      "shh-the-link-secret"]) {
      expect(sent!.body).not.toContain(probe);
    }
    expect(sent!.auth).not.toContain("shh-the-link-secret");
    const pushed = (JSON.parse(sent!.body) as { ops: SealedOp[] }).ops;
    expect(pushed.length).toBeGreaterThan(0);
    expect(Object.keys(pushed[0]!).sort()).toEqual(["groupId", "id", "sealed", "seq"]);
    // And it is this group's ops — sealed, not mangled.
    const crypto = await deriveGroupCrypto("shh-the-link-secret", groupId);
    expect((await openOp(crypto, pushed[0]!)).groupId).toBe(groupId);
  });

  it("surfaces a failed push instead of silently dropping ops", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));

    await expect(syncGroup(groupId)).rejects.toThrow();
    const ops = await db().ops.where("groupId").equals(groupId).toArray();
    expect(ops.every((op) => op.pending === 1)).toBe(true);
  });
});

/**
 * A phone whose changes go nowhere must not look up to date. These are the
 * record the banner reads — see lib/hooks.ts#useSyncHealth.
 */
describe("sync health", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  it("counts consecutive failures and keeps the status the server gave", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));

    await expect(syncGroup(groupId)).rejects.toThrow();
    expect((await db().groupKeys.get(groupId))?.failure).toMatchObject({ count: 1, status: 403 });

    await expect(syncGroup(groupId)).rejects.toThrow();
    expect((await db().groupKeys.get(groupId))?.failure).toMatchObject({ count: 2, status: 403 });
  });

  it("records no status when the request never reached the server", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));

    await expect(syncGroup(groupId)).rejects.toThrow();
    const failure = (await db().groupKeys.get(groupId))?.failure;
    expect(failure?.count).toBe(1);
    expect(failure?.status).toBeUndefined();
  });

  it("clears the failure and stamps the time once a sync gets through", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    await expect(syncGroup(groupId)).rejects.toThrow();
    expect((await db().groupKeys.get(groupId))?.failure?.count).toBe(1);

    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, i + 1]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: body.ops.length }), { status: 200 });
    }));

    await syncGroup(groupId);

    const key = await db().groupKeys.get(groupId);
    expect(key?.failure).toBeUndefined();
    expect(key?.lastSyncedAt).toBeGreaterThan(0);
  });

  it("keeps the sync cursor and clears the failure when a fresh link is opened", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 403 })));
    await expect(syncGroup(groupId)).rejects.toThrow();
    await db().groupKeys.update(groupId, { lastSeq: 7, lastSyncedAt: 1234 });

    await saveGroupKey(groupId, "a-new-secret");

    const key = await db().groupKeys.get(groupId);
    expect(key?.secret).toBe("a-new-secret");
    expect(key?.failure).toBeUndefined();
    expect(key?.lastSeq).toBe(7);
    expect(key?.lastSyncedAt).toBe(1234);
  });

  // The point of an HLC: having *seen* a peer's op makes this device stamp
  // after it. By wall clock alone a peer three hours fast wins every conflict,
  // and a reply to their op sorts before it.
  it("adopts the clock of every op it pulls, so a reply sorts after it", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const before = await getDevice();
    const fromTheFuture = formatHlc(createHlcState("peer", Date.now() + 3 * 3600_000, 0));
    const remote: Op = {
      id: "op-from-a-fast-phone", groupId, entity: "group", entityId: groupId,
      kind: "update", patch: { name: "Marrakesh" }, hlc: fromTheFuture,
      actor: "someone", note: null, createdAt: Date.now(), seq: 1,
    };

    const sealed = await serverOps(groupId, [remote]);
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      const assigned = Object.fromEntries(body.ops.map((op, i) => [op.id, i + 1]));
      return new Response(JSON.stringify({ assigned, ops: sealed, latestSeq: 1 }), { status: 200 });
    }));

    await syncGroup(groupId);

    const after = await getDevice();
    expect(before.hlcPhysical).toBeLessThan(after.hlcPhysical);
    // Not merely "moved": far enough that the next local op outranks theirs.
    await addExpense(groupId, "theo", {
      description: "Riad", occurredAt: 1, amountMinor: 100, currency: "EUR",
      rateToBase: "1", paidBy: "theo", split: { mode: "equal", members: ["theo"] },
    });
    const mine = (await db().ops.where("groupId").equals(groupId).toArray())
      .filter((op) => op.pending === 1);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((op) => op.hlc > fromTheFuture)).toBe(true);
  });
});

describe("syncAll", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  it("erases a forgotten group once its last ops are out", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await forgetGroup(groupId);
    // Still to push, so still here.
    expect(await db().groupKeys.get(groupId)).toBeDefined();
    let seq = 0;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      const assigned = Object.fromEntries(body.ops.map((op) => [op.id, ++seq]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: seq }));
    });
    vi.stubGlobal("fetch", fetchMock);

    // What it wrote before leaving still goes — a `push: null` among it.
    await syncAll();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await db().groupKeys.get(groupId)).toBeUndefined();
    expect(await db().ops.where("groupId").equals(groupId).count()).toBe(0);
    await syncAll();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("erases a group forgotten before forgetting erased, without asking the server", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await db().ops.toCollection().modify({ pending: 0 });
    // What an older build's forget left: hidden, and everything still on disk.
    await updateDevice({ leftGroups: [groupId] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await syncAll();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db().groupKeys.get(groupId)).toBeUndefined();
    expect(await db().groups.get(groupId)).toBeUndefined();
  });

  it("doesn't put back a group erased while its pull was out", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await db().ops.toCollection().modify({ pending: 0 });
    vi.stubGlobal("fetch", vi.fn(async () => {
      // Forgotten while the request is in the air.
      await forgetGroup(groupId);
      return new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 7 }), { status: 200 });
    }));

    expect(await syncGroup(groupId)).toBeUndefined();

    expect(await db().groupKeys.get(groupId)).toBeUndefined();
  });

  it("picks a forgotten group back up once its invite link is opened again", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    await forgetGroup(groupId);
    await saveGroupKey(groupId, "shh");
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await syncAll();

    expect(fetchMock).toHaveBeenCalled();
  });

  // A later millisecond: two writes in one tie on the wall clock, and the tie
  // falls to their random node ids.
  async function nextMs() {
    const now = Date.now();
    while (Date.now() <= now) await new Promise((r) => setTimeout(r, 1));
  }

  // The order requests *start* in, not the order they reach `fetch`: each first
  // derives its group's keys on the thread pool, which finishes them in any order.
  it("starts the most recently changed group first", async () => {
    const made = [];
    for (const name of ["Marrakech", "Lisbon", "Porto", "Fes"]) {
      made.push(await createGroup({ name, baseCurrency: "EUR", myName: "Theo" }));
      await nextMs();
    }
    // The oldest group, changed last: its newest op counts, not its birth.
    const [first, ...rest] = made;
    await addExpense(first!.groupId, first!.memberId, {
      description: "Riad", occurredAt: 1, amountMinor: 100, currency: "EUR",
      rateToBase: "1", paidBy: first!.memberId, split: { mode: "equal", members: [first!.memberId] },
    });
    const order = (await byRecency(await db().groupKeys.toArray())).map((k) => k.groupId);
    expect(order).toEqual([first!.groupId, ...rest.reverse().map((g) => g.groupId)]);
  });

  it("asks for every group at once", async () => {
    const older = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const newer = await createGroup({ name: "Lisbon", baseCurrency: "EUR", myName: "Theo" });
    await db().ops.toCollection().modify({ pending: 0 });
    const asked: string[] = [];
    let inFlight = 0;
    let most = 0;
    // Each answer waits for the other request, up to a second: in turn, the
    // first would wait alone and time out; at once, both are in the air.
    let bothAsked!: () => void;
    const both = new Promise<void>((r) => { bothAsked = r; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(decodeURIComponent(url.split("/")[3]!));
      most = Math.max(most, ++inFlight);
      if (asked.length === 2) bothAsked();
      await Promise.race([both, new Promise((r) => setTimeout(r, 1000))]);
      inFlight -= 1;
      return new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }), { status: 200 });
    }));

    await syncAll();

    expect([...asked].sort()).toEqual([newer.groupId, older.groupId].sort());
    expect(most).toBe(2);
  });

  // Five things trigger syncAll. An overlapping call must join the run in
  // flight — attempting nothing and reporting "no failures" would reset the
  // backoff and retry a dead server every two seconds.
  it("joins the run already in flight rather than starting a second one", async () => {
    await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    let inFlight = 0;
    let overlapped = false;
    vi.stubGlobal("fetch", vi.fn(async () => {
      inFlight += 1;
      if (inFlight > 1) overlapped = true;
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return new Response(JSON.stringify({ assigned: {}, ops: [], latestSeq: 0 }), { status: 200 });
    }));

    const first = syncAll();
    const second = syncAll();
    expect(second).toBe(first);
    await Promise.all([first, second]);

    expect(overlapped).toBe(false);
  });
});

describe("seenSeq", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  it("starts at the first pull's cursor, stays behind later ones, and only moves forward", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const peer = (seq: number) => ({
      id: `op-${seq}`, groupId, entity: "expense" as const, entityId: `e-${seq}`,
      kind: "create" as const,
      patch: {
        description: `e${seq}`, occurredAt: 1, amountMinor: 1000, currency: "EUR", rateToBase: "1",
        baseAmountMinor: 1000, paidBy: theo, split: { mode: "equal", members: [theo] },
      },
      hlc: formatHlc(createHlcState("peer", Date.now(), seq)),
      actor: theo, note: null, createdAt: Date.now(), seq,
    });
    let batch: Op[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const { ops: pushed } = JSON.parse(init.body as string) as { ops: { id: string }[] };
      const assigned = Object.fromEntries(pushed.map((op, i) => [op.id, 100 + i]));
      const ops = await serverOps(groupId, batch);
      return new Response(JSON.stringify({ assigned, ops, latestSeq: Math.max(0, ...batch.map((o) => o.seq!)) }));
    }));

    // Joining: everything the first pull brings is the group's past.
    batch = [peer(1), peer(2)];
    await syncGroup(groupId);
    expect((await db().groupKeys.get(groupId))?.seenSeq).toBe(2);

    // After that, a pull is news until something shows it.
    batch = [peer(3)];
    await syncGroup(groupId);
    expect((await db().groupKeys.get(groupId))?.seenSeq).toBe(2);

    await markEditsSeen(groupId, 3);
    await markEditsSeen(groupId, 1);
    expect((await db().groupKeys.get(groupId))?.seenSeq).toBe(3);
  });
});

describe("a pull in pages", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  /**
   * A server that answers as `pullPage` does: `page` seqs at a time, `latestSeq`
   * the page's end, `more` while the log goes on — and pushes numbered on.
   */
  function pagingServer(log: SealedOp[], page: number) {
    const requests: { since: number; pushed: number }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: SealedOp[]; since: number };
      requests.push({ since: body.since, pushed: body.ops.length });
      const assigned: Record<string, number> = {};
      for (const op of body.ops) {
        assigned[op.id] = log.length + 1;
        log.push({ ...op, seq: log.length + 1 });
      }
      const pushed = new Set(body.ops.map((op) => op.id));
      const upTo = Math.min(body.since + page, log.length);
      const ops = log.filter((op) => op.seq! > body.since && op.seq! <= upTo && !pushed.has(op.id));
      return new Response(JSON.stringify({
        assigned, ops, latestSeq: upTo, more: upTo < log.length, head: log.length,
      }));
    }));
    return requests;
  }

  const peer = (groupId: string, theo: string, seq: number): Op => ({
    id: `op-${seq}`, groupId, entity: "expense", entityId: `e-${seq}`, kind: "create",
    patch: {
      description: `e${seq}`, occurredAt: 1, amountMinor: 1000, currency: "EUR", rateToBase: "1",
      baseAmountMinor: 1000, paidBy: theo, split: { mode: "equal", members: [theo] },
    },
    hlc: formatHlc(createHlcState("peer", Date.now(), seq)),
    actor: theo, note: null, createdAt: Date.now(), seq,
  });

  it("asks again from each page's end until the log is through, in one run", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().ops.where("groupId").equals(groupId).modify({ pending: 0 });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const log = await serverOps(groupId, Array.from({ length: 7 }, (_, i) => peer(groupId, theo, i + 1)));
    const requests = pagingServer(log, 3);

    const outcome = await syncGroup(groupId);

    expect(requests.map((r) => r.since)).toEqual([0, 3, 6]);
    expect(outcome?.pulled).toBe(7);
    const key = await db().groupKeys.get(groupId);
    expect(key?.lastSeq).toBe(7);
    // A join's later pages are the group's past too, not news.
    expect(key?.seenSeq).toBe(7);
    expect(await db().expenses.where("groupId").equals(groupId).count()).toBe(7);
  });

  it("counts the pages for /join, from where the run started to the head", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().ops.where("groupId").equals(groupId).modify({ pending: 0 });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 1 });
    const log = await serverOps(groupId, Array.from({ length: 7 }, (_, i) => peer(groupId, theo, i + 1)));
    pagingServer(log, 3);
    const seen: (PullProgress | undefined)[] = [];
    const stop = watchPullProgress(() => seen.push(pullProgress(groupId)));

    await syncGroup(groupId);
    stop();

    // Seqs 2..7 in pages ending at 4 and 7; full before the rebuild, then gone.
    expect(seen).toEqual([{ done: 3, total: 6 }, { done: 6, total: 6 }, undefined]);
  });

  it("says nothing of a pull that fits one page", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().ops.where("groupId").equals(groupId).modify({ pending: 0 });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const log = await serverOps(groupId, Array.from({ length: 3 }, (_, i) => peer(groupId, theo, i + 1)));
    pagingServer(log, 3);
    const seen: unknown[] = [];
    const stop = watchPullProgress(() => seen.push(pullProgress(groupId)));

    await syncGroup(groupId);
    stop();

    expect(seen).toEqual([]);
  });

  it("keeps the pages it got when a later one fails, and starts from there next time", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().ops.where("groupId").equals(groupId).modify({ pending: 0 });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const log = await serverOps(groupId, Array.from({ length: 5 }, (_, i) => peer(groupId, theo, i + 1)));
    pagingServer(log, 2);
    const paging = vi.mocked(fetch);
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (++calls === 2) return new Response("down", { status: 503 });
      return paging(url, init);
    }));

    await expect(syncGroup(groupId)).rejects.toThrow("503");
    expect((await db().groupKeys.get(groupId))?.lastSeq).toBe(2);
    expect((await db().groupKeys.get(groupId))?.seenSeq).toBeUndefined();

    await syncGroup(groupId);
    expect((await db().groupKeys.get(groupId))?.lastSeq).toBe(5);
    expect(await db().expenses.where("groupId").equals(groupId).count()).toBe(5);
  });

  it("doesn't push again what a page shows already landed", async () => {
    const { groupId } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    const me = (await db().members.where("groupId").equals(groupId).toArray())[0]!;
    for (let i = 0; i < PUSH_CHUNK + 10; i++) {
      await addExpense(groupId, me.id, {
        description: `tagine ${i}`, occurredAt: 1, amountMinor: 1200, currency: "EUR",
        rateToBase: "1", paidBy: me.id, split: { mode: "equal", members: [me.id] },
      });
    }
    // The last-written op went up before a reload swallowed the answer: the
    // server holds it, the phone still queues it — for the second round.
    const queued = await db().ops.where("groupId").equals(groupId).sortBy("hlc");
    const landed = queued.at(-1)!;
    const log = await serverOps(groupId, [{ ...landed, seq: 1 }]);
    const requests = pagingServer(log, 500);
    const sent = vi.mocked(fetch);
    const ids: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      ids.push(...(JSON.parse(init.body as string) as { ops: SealedOp[] }).ops.map((op) => op.id));
      return sent(url, init);
    }));

    await syncGroup(groupId);

    expect(requests.length).toBe(2);
    expect(ids).toHaveLength(queued.length - 1);
    expect(ids).not.toContain(landed.id);
    expect(log.filter((op) => op.id === landed.id)).toHaveLength(1);
    expect(await db().ops.get(landed.id)).toMatchObject({ seq: 1, pending: 0 });
  });

  it("pushes behind a log it hasn't caught up with, and takes none of its own ops back", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    const mine = await db().ops.where("groupId").equals(groupId).count();
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const log = await serverOps(groupId, Array.from({ length: 4 }, (_, i) => peer(groupId, theo, i + 1)));
    const requests = pagingServer(log, 2);

    const outcome = await syncGroup(groupId);

    // The push rides the first request; its ops land past the page, so the
    // pages after it hand them back, and the phone knows them as its own.
    expect(requests[0]!.pushed).toBe(mine);
    expect(outcome).toEqual({ pushed: mine, pulled: 4 });
    const key = await db().groupKeys.get(groupId);
    expect(key?.lastSeq).toBe(4 + mine);
    const left = await db().ops.where("[groupId+pending]").equals([groupId, 1]).count();
    expect(left).toBe(0);
  });
});

describe("pullWholeGroup", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  it("walks every page of the log, for the delete screen to read", async () => {
    const { groupId, memberId: theo } = await createGroup({
      name: "Marrakech", baseCurrency: "EUR", myName: "Theo",
    });
    await db().groupKeys.put({ groupId, secret: "shh", lastSeq: 0 });
    const log = await serverOps(groupId, Array.from({ length: 5 }, (_, i) => ({
      id: `op-${i + 1}`, groupId, entity: "member" as const, entityId: `m-${i}`,
      kind: "create" as const, patch: { name: `Ana ${i}` },
      hlc: formatHlc(createHlcState("peer", Date.now(), i)), actor: theo, note: null,
      createdAt: Date.now(), seq: i + 1,
    })));
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const since = Number(new URL(url, "http://x").searchParams.get("since"));
      asked.push(String(since));
      const upTo = Math.min(since + 2, log.length);
      const ops = log.filter((op) => op.seq! > since && op.seq! <= upTo);
      return new Response(JSON.stringify({ ops, latestSeq: upTo, more: upTo < log.length }));
    }));

    const ops = await pullWholeGroup(groupId, "shh");

    expect(asked).toEqual(["0", "2", "4"]);
    expect(ops.map((op) => op.id)).toEqual(["op-1", "op-2", "op-3", "op-4", "op-5"]);
  });
});

describe("what the foreground timer asks for", () => {
  const t0 = 1_000_000_000;

  it("keeps the group on screen a minute fresh, and sweeps the rest less often", () => {
    expect(planTick(t0, t0, t0, "a")).toEqual({ groupId: "a" });
    expect(planTick(t0 + SWEEP_MS, t0 + SWEEP_MS, t0, "a")).toEqual({ all: true });
    // Off a group, only the sweep.
    expect(planTick(t0 + TICK_MS, t0, t0, null)).toBe(null);
    expect(planTick(t0 + SWEEP_MS, t0 + SWEEP_MS, t0, null)).toEqual({ all: true });
  });

  it("asks for nothing once nobody has touched the app for a while", () => {
    expect(planTick(t0 + IDLE_MS, t0, 0, "a")).toBe(null);
  });

  it("reads the group off every /g screen and no other", () => {
    expect(groupOnScreen({ pathname: "/g", search: "?id=abc" })).toBe("abc");
    expect(groupOnScreen({ pathname: "/g/entry/edit", search: "?id=abc&entry=x" })).toBe("abc");
    expect(groupOnScreen({ pathname: "/", search: "" })).toBe(null);
    expect(groupOnScreen({ pathname: "/join", search: "?id=abc" })).toBe(null);
    expect(groupOnScreen({ pathname: "/gallery", search: "?id=abc" })).toBe(null);
  });
});

describe("the sync loop's requests", () => {
  beforeEach(wipe);
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The page, as much of it as the loop reads: the address and the events. */
  function onPage(pathname: string, search = "") {
    const win = Object.assign(new EventTarget(), { location: { pathname, search } });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    return win;
  }

  /** Two groups, a fetch that counts requests per group. */
  async function twoGroups() {
    const a = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const b = await createGroup({ name: "Lisbon", baseCurrency: "EUR", myName: "Theo" });
    let seq = 0;
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      asked.push(decodeURIComponent(url.split("/")[3]!));
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      const assigned = Object.fromEntries(body.ops.map((op) => [op.id, ++seq]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: seq }));
    }));
    await syncAll();
    asked.length = 0;
    return { a: a.groupId, b: b.groupId, asked };
  }

  it("pushes a write to its own group, not to every group", async () => {
    const { a, asked } = await twoGroups();
    onPage("/");
    const me = (await db().members.where("groupId").equals(a).toArray())[0]!;
    await addExpense(a, me.id, {
      description: "tagine", occurredAt: 1, amountMinor: 1200, currency: "EUR",
      rateToBase: "1", paidBy: me.id, split: { mode: "equal", members: [me.id] },
    });
    await vi.waitFor(() => expect(asked).toEqual([a]), { timeout: 3000 });
  });

  /**
   * The app goes to the background with a run's answers in hand: their commits
   * park (`whenVisible`), and those pulls are from before it went away.
   */
  function hideOnAnswer() {
    const page = document as unknown as EventTarget & { visibilityState: string };
    const answer = globalThis.fetch;
    const hiding = { on: true };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const res = await answer(url, init);
      if (hiding.on) page.visibilityState = "hidden";
      return res;
    }));
    const comeBack = () => {
      hiding.on = false;
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
    };
    return comeBack;
  }

  // Joining the parked run pulled only what it had not reached yet: a reopened
  // app showed news in the groups it had already pulled minutes late.
  it("pulls every group again on coming back, not just what a parked run had left", async () => {
    const { a, b, asked } = await twoGroups();
    onPage("/");
    const comeBack = hideOnAnswer();
    const stop = startSyncLoop();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    asked.length = 0;

    comeBack();

    await syncAll(); // joins the sweep coming back started
    expect([...asked].sort()).toEqual([a, b].sort());
    stop();
  });

  it("pulls the group on screen again when its own run parked", async () => {
    const { a, asked } = await twoGroups();
    onPage("/g", `?id=${a}`);
    const stop = startSyncLoop();
    await syncAll(); // joins the start's sweep, or the next run would join it
    const comeBack = hideOnAnswer();
    void syncGroup(a);
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 20));
    asked.length = 0;

    comeBack();

    await syncAll();
    expect(asked).toContain(a);
    stop();
  });

  it("polls the group on screen each tick, all of them each sweep, none when idle", async () => {
    const { a, asked } = await twoGroups();
    const win = onPage("/g", `?id=${a}`);
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    const stop = startSyncLoop();
    // Awaited, not counted: a tick while the sweep's run for `a` is still
    // committing joins that run and asks nothing.
    await syncAll();
    expect(asked).toHaveLength(2);
    asked.length = 0;

    vi.advanceTimersByTime(TICK_MS);
    await syncGroup(a);
    expect(asked).toEqual([a]);

    // Keep touching until the sweep comes round.
    asked.length = 0;
    for (let t = TICK_MS; t < SWEEP_MS; t += TICK_MS) {
      win.dispatchEvent(new Event("pointerdown"));
      vi.advanceTimersByTime(TICK_MS);
    }
    await syncAll();
    expect(new Set(asked)).toEqual(new Set([a, expect.any(String)]));
    expect(asked.filter((g) => g !== a).length).toBe(1);

    // Hands off: once idle, the ticks ask for nothing.
    vi.advanceTimersByTime(IDLE_MS);
    await syncGroup(a); // the last active ticks' run
    asked.length = 0;
    vi.advanceTimersByTime(3 * TICK_MS);
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toEqual([]);

    // And the first touch after catches everything up.
    win.dispatchEvent(new Event("pointerdown"));
    await syncAll();
    expect(asked).toHaveLength(2);
    stop();
  });
});

describe("pushing before the app goes away", () => {
  beforeEach(wipe);
  afterEach(() => vi.unstubAllGlobals());

  /**
   * A server that, like the real one, gives an op id one seq however often it
   * is pushed. `hold` keeps the next answer until `release`.
   */
  function server() {
    const seqOf = new Map<string, number>();
    const calls: { ids: string[]; keepalive: boolean }[] = [];
    let held: Promise<void> | undefined;
    let release = () => {};
    const hold = () => { held = new Promise((r) => { release = r; }); };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { ops: { id: string }[] };
      calls.push({ ids: body.ops.map((op) => op.id), keepalive: init.keepalive === true });
      const waiting = held;
      held = undefined;
      await waiting;
      for (const op of body.ops) if (!seqOf.has(op.id)) seqOf.set(op.id, seqOf.size + 1);
      const assigned = Object.fromEntries(body.ops.map((op) => [op.id, seqOf.get(op.id)!]));
      return new Response(JSON.stringify({ assigned, ops: [], latestSeq: seqOf.size }));
    }));
    return { seqOf, calls, hold, release: () => release() };
  }

  const queued = async (groupId: string) =>
    (await db().ops.where("groupId").equals(groupId).toArray()).filter((op) => op.pending === 1);

  it("sends the queue on hiding and marks it only once the app is back", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const waiting = await queued(groupId);
    const { page, show } = stubPage();
    const { seqOf, calls } = server();

    page.visibilityState = "hidden";
    await flushOnHide();

    expect(calls).toEqual([{ ids: expect.arrayContaining(waiting.map((op) => op.id)), keepalive: true }]);
    expect(await queued(groupId)).toHaveLength(waiting.length);

    show();
    await syncGroup(groupId);
    expect(await queued(groupId)).toEqual([]);
    // Pushed twice, stored once: the second push is told the first one's seqs.
    expect(seqOf.size).toBe(waiting.length);
    for (const op of await db().ops.where("groupId").equals(groupId).toArray()) {
      expect(op.seq).toBe(seqOf.get(op.id));
    }
  });

  it("leaves the queue for the next open when the browser refuses the request", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const waiting = await queued(groupId);
    stubPage().page.visibilityState = "hidden";
    // What a body past keepalive's 64 KiB gets, at once.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));

    await expect(flushOnHide()).resolves.toBeUndefined();
    expect(await queued(groupId)).toHaveLength(waiting.length);
  });

  it("leaves ops already on a request still out to that request", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const { page, show } = stubPage();
    const { calls, hold, release } = server();
    hold();
    const run = syncGroup(groupId);
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    page.visibilityState = "hidden";
    await flushOnHide();
    expect(calls).toHaveLength(1);

    release();
    show();
    await run;
    expect(await queued(groupId)).toEqual([]);
  });

  it("pushes a write at once, and once more for any written while it was out", async () => {
    const { groupId } = await createGroup({ name: "Marrakech", baseCurrency: "EUR", myName: "Theo" });
    const me = (await db().members.where("groupId").equals(groupId).toArray())[0]!;
    stubPage();
    vi.stubGlobal("window", new EventTarget());
    const { calls, hold, release } = server();
    const spend = (description: string) => addExpense(groupId, me.id, {
      description, occurredAt: 1, amountMinor: 1200, currency: "EUR",
      rateToBase: "1", paidBy: me.id, split: { mode: "equal", members: [me.id] },
    });

    hold();
    const saved = Date.now();
    await spend("tagine");
    await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 500, interval: 5 });
    expect(Date.now() - saved).toBeLessThan(500); // no second's wait first
    await spend("mint tea");
    await spend("taxi");
    scheduleSync(groupId); // a third ask while one is queued queues nothing
    release();

    await vi.waitFor(async () => expect(await queued(groupId)).toEqual([]));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ids.length).toBeGreaterThanOrEqual(2);
  });
});
