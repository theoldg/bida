import {
  createHlcState, foldOps, hlcSend, newId, notices,
  type EntityKind, type Id, type Op, type OpDraft,
} from "@bida/core";
import { started } from "../../diag";
import { db, type StoredOp } from "../dexie";
import { getDevice } from "../device";
import { materialise, materialiseMany } from "../fold";
import { scheduleSync } from "../sync";

/**
 * The one write. Every command in this directory ends here, and nothing else
 * in the app appends to the log, advances the clock or touches Dexie's tables.
 */

/**
 * Past this many entities, one read of the group's log beats a read each. A
 * save touches one or two; a heal a handful; an import thousands.
 */
const MANY = 50;
/** Ops to one write, so an import's `progress` moves while its log is stored. */
const CHUNK = 500;

/**
 * Append ops and materialise what they touched, atomically.
 *
 * The device's HLC is advanced inside the same transaction as the write, so a
 * tab that dies mid-command can't leave the clock ahead of the log.
 *
 * `notify` is for a person's own command about an entry (`entries.ts`), or
 * about their own payment info (`groups.ts`): who it concerns is worked out
 * here, against the log just before and just after, and kept for `syncGroup`
 * to send once the ops land. Never for a heal or an import — only a command
 * somebody made is news (docs/notifications.md).
 *
 * A batch of more than `MANY` entities is materialised in bulk
 * (`materialiseMany`): an import. `progress` hears how much of such a batch is
 * written — its ops, then its rows — for a write long enough to watch.
 */
export async function appendOps(
  groupId: Id,
  actor: Id,
  drafts: readonly OpDraft[],
  now = Date.now(),
  { notify = false, progress }: {
    notify?: boolean;
    progress?: (done: number, total: number) => void;
  } = {},
): Promise<Op[]> {
  const d = db();
  // Every write the person makes, timed: a save that sits behind somebody
  // else's lock is a line on /diag rather than a button that did nothing.
  const done = started("append", `${drafts.length} ops`);
  return d.transaction(
    "rw",
    [d.ops, d.device, d.groups, d.members, d.expenses, d.settlements, d.attachments, d.identities,
      d.rates, d.notices],
    async () => {
      const device = await getDevice();
      let clock = createHlcState(device.nodeId, device.hlcPhysical, device.hlcCounter);

      const written: StoredOp[] = [];
      for (const draft of drafts) {
        const sent = hlcSend(clock, now);
        clock = sent.state;
        written.push({
          id: newId(),
          groupId,
          entity: draft.entity,
          entityId: draft.entityId,
          kind: draft.kind,
          patch: draft.patch,
          hlc: sent.hlc,
          actor,
          note: draft.note ?? null,
          createdAt: now,
          seq: null,
          pending: 1,
        });
      }

      if (notify) await keepNotices(groupId, actor, device.nodeId, written, now);

      // Dedupe: two ops in one command often touch the same entity.
      const touched = new Map<Id, EntityKind>();
      for (const op of written) touched.set(op.entityId, op.entity);
      const total = written.length + touched.size;
      let done = 0;
      const moved = (n: number) => progress?.(done += n, total);

      for (let at = 0; at < written.length; at += CHUNK) {
        const chunk = written.slice(at, at + CHUNK);
        await d.ops.bulkPut(chunk);
        moved(chunk.length);
      }
      await d.device.put({
        ...device,
        hlcPhysical: clock.physical,
        hlcCounter: clock.counter,
      });

      if (touched.size > MANY) await materialiseMany(groupId, touched, moved);
      else {
        for (const [entityId, kind] of touched) {
          await materialise(groupId, kind, entityId);
          moved(1);
        }
      }

      return written;
    },
  ).then((written) => {
    done();
    scheduleSync(groupId);
    return written;
  }, (err: unknown) => {
    done("failed");
    throw err;
  });
}

/**
 * The notices a command owes, stored beside it. Two folds of the whole log, so
 * skipped unless somebody else in the group is listening — which is also why a
 * phone that subscribes later hears nothing of what came before.
 */
async function keepNotices(groupId: Id, actor: Id, nodeId: string, written: readonly Op[], now: number) {
  const d = db();
  // The author's own other phones hear only of their member: every entry save
  // would otherwise fold twice for whoever has a laptop subscribed too.
  const aboutMe = written.some((op) => op.entity === "member" && op.entityId === actor);
  const listening = await d.identities.where("groupId").equals(groupId)
    .filter((i) => !!i.push && (i.memberId !== actor || (aboutMe && i.id !== nodeId))).count();
  if (listening === 0) return;
  const log = await d.ops.where("groupId").equals(groupId).toArray();
  const found = notices(foldOps(log), foldOps([...log, ...written]), written, actor);
  if (found.length === 0) return;
  await d.notices.put({
    id: newId(), groupId, opIds: written.map((op) => op.id), notices: found, createdAt: now,
  });
}
