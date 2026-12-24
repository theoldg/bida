# Sync and offline

*For: anyone touching the op log or the sync engine. The log that syncs is the
log that renders history, which [history.md](history.md) reads.*

## The operation

```ts
type Op = {
  id: string        // client UUID; the idempotency key
  groupId: string
  entity: 'group'|'member'|'expense'|'settlement'|'attachment'|'identity'|'rate'
  entityId: string
  kind: 'create' | 'update' | 'delete' | 'restore'
  patch: Record<string, unknown>   // an entry: the whole entity. Anything else: changed fields
  hlc: string       // hybrid logical clock
  actor: string     // memberId
  note?: string     // unused, always null — kept as the sealed log's shape
  createdAt: number // wall clock, display only — NEVER for ordering
  seq?: number      // assigned by the server; absent = unsynced
}
```

**An entry is written whole; everything else is written per field.** An expense
or transfer op carries the entity as the person saving it saw it, and the
highest HLC wins all of it — so the version everybody ends up looking at is one
somebody actually read, rather than an amount from one phone beside a split from
another that does not sum to it
([ADR-0002](decisions/0002-append-only-op-log.md)). A `member`, `rate`,
`identity` or `group` op still carries only what changed, so concurrent edits to
different fields of those both survive.

Two fields never ride along on a content save, and the repairs in
[invariants.md](invariants.md) depend on it:

- **`deletedAt` merges per field.** A whole write carries whatever lifecycle the
  saving device believed, so a save made offline would undo a tombstone, or
  re-apply one a healer had just lifted.
- **`createdAt` is write-once**, held in the fold by `WRITE_ONCE_FIELDS` rather
  than hoped for, because every whole write carries one.

**The command layer is what makes that true.** `editExpense` and
`editSettlement` build the entity from the stored row plus the form, derive
`baseAmountMinor` from the entry's own rate, and append the lot. A save that moved nothing still writes nothing
(`movesAnything` in `commands/patch.ts`), or every Save would be a revision
saying nothing happened.

**A merge is the only thing that can make the state illegal**, so `syncGroup`
heals right after it rebuilds — and on a group's first sync of the session, for
what an older build wrote: `healGroup` runs the registry to a fixed point
and puts this phone's own member back if the merge removed them
([invariants.md](invariants.md)). It writes ordinary ops, which the next run
pushes. A phone that hasn't claimed a member heals nothing — it has no honest
name to sign with — and a forgotten group is erased rather than healed, which is
what keeps a restored member from being an argument that runs forever.

**A `create` writes no field it would only be defaulting.** The fold treats
absent as the default, so `receiptItems: null` on an expense nobody scanned is
bytes in the log and a row in its own history saying nothing changed. `only()` in
`apps/web/lib/db/commands/patch.ts` drops them. In an `update` an absent field
means "leave it alone", so clearing one there still writes the null.

A `rate` op is the odd one: its `entityId` is the currency code rather than a
generated id. Only builds from when rates were the group's wrote them; they
still fold, and nothing writes one now
([ADR-0005](decisions/0005-money-and-currency.md)).

## Ordering: hybrid logical clocks

Phone wall clocks are wrong, sometimes by minutes; ordering by `createdAt` lets
a slow clock silently lose every conflict. HLC (`core/hlc.ts`) is
`<physical-ms>-<counter>-<nodeId>`, zero-padded so string comparison equals
causal-ish ordering. On send: `physical = max(now, lastPhysical)`, incrementing
`counter` on a tie. On receive: `max` with the remote physical. `nodeId` is
a random per-device string breaking ties deterministically.

**Receiving is what makes the ordering true**, so `hlcReceive` runs over every
pulled op, in the same transaction that stores them — a device that has seen a
stamp always stamps after it. Skip that and the clock only moves on send: a
peer whose phone runs three hours fast wins every conflict, because the
correction you type after reading their op stamps *before* it and the fold
throws it away.

**A stamp up to a day ahead is adopted; one further ahead waits.** A fast phone
is still somebody's expense, but one set to 2099 would pin every clock it met
to 2099. So an op stamped more than `MAX_DRIFT_MS` past this phone's wall is
held back like an unreadable one (`isAhead`), neither folded nor adopted, with
the moment it stops being ahead as `unreadable.retryAt` — a clock merely fast
is late, not lost. A phone's own clock found beyond the bound starts again from
the wall, since every peer would refuse what it stamped. A stamp no clock
writes at all — the wrong shape, or past the year 5138 — is refused by
`validateOp` (`isHlc`), and a full counter carries into the millisecond rather
than throwing.

**Order by HLC, never by `seq` and never by `createdAt`.** `seq` orders arrival
at the server and answers only "what have I not pulled yet".

## Folding

Sort by `hlc` ascending, then per entity: `create` initialises; `update` assigns
each field in `patch` — **last write wins by HLC**, over the whole entity for an
entry and per field for everything else; `delete` sets
`deletedAt` and never removes the row; `restore` applies exactly like an update
— nothing emits one
([ADR-0031](decisions/0031-history-reads-it-does-not-rewind-it.md)), but groups
in production hold them.

A local write materialises what it touched, one entity refolded from its own
ops at a time — or, past fifty in one batch (an import), all of them from one
fold of the group's log (`materialiseMany`), since a read and a write each in
turn was most of a large import.

The fold is pure and total: any subset of ops produces *some* valid state. An
`update` arriving before its `create` yields a partial entity that completes
later. Don't throw on out-of-order ops — and since a pulled op can slot in before
ones already folded, a run that pulled anything refolds the whole group, before
photos or notices ask the network. The transaction storing a pull marks the
key row `unfolded` and `rebuild`'s clears it, so an app killed between the two
folds on its next open or sync.
[ADR-0002](decisions/0002-append-only-op-log.md) for why LWW and not a CRDT.

## The protocol

The group endpoints — `apps/api/src/index.ts` (routes), `store.ts` (D1), `auth.ts`
(bearer check). All authenticate with a **token derived from the group secret**
([ADR-0003](decisions/0003-link-only-access.md),
[ADR-0036](decisions/0036-the-server-cannot-read-a-group.md)); the secret itself
never leaves the phone.

**An op crosses the wire sealed.** What is sent is an envelope —
`{ id, groupId, sealed, seq }` — where `sealed` is the rest of the op encrypted
under the other branch of the same derivation (`core/seal.ts`) — **deflated
first** (seal version 2), because ciphertext doesn't compress and a scanned
bill deflates to a third. A browser without raw deflate seals version 1, plain,
and one that cannot inflate skips a version 2 as unreadable. `id` is the
idempotency key and `groupId` the address, so those two are what routing needs
and all it gets.

**`POST /api/groups/:id/ops`**
```jsonc
// → { "ops": [ /* unsynced SealedOp[], no seq */ ], "since": 412 }
// ← { "assigned": { "<opId>": 913 }, "ops": [ /* 412 < seq ≤ 912, unseen */ ],
//     "latestSeq": 912, "more": true, "head": 2400 }
```
A push carries up to fifty queued ops (`PUSH_CHUNK`), oldest HLC first — a group's
`create` leads, or a joiner holds its entries and no group — and a phone with
more sends rounds until its queue is empty: what got through stays through. Fifty because the Worker's CPU grows with what a push carries — measured on dev, two hundred cost 6–14 ms against the free plan's 10, fifty about 5. **A pull is a page** (`pullPage`):
500 seqs or ~512 KB, `latestSeq` its end, `more` while the log goes on and `head`
where it ends — what `/join`'s bar counts — and the phone asks again, its next
round riding along, storing each page as it lands. A ten-thousand-op log in one answer was past the free plan's 10 ms of
CPU. `latestSeq` is never the head: a build from before paging takes it as its
cursor, and walks the log a page per sync. Accepting is idempotent on `Op.id`, which is what makes retry
safe on a flaky connection — a retry re-seals under a fresh IV, so the two ciphertexts differ
and the id is what says they are one op. **There is no create-group endpoint**:
a group's first push registers it, storing `sha256(token)` from that request,
and every later request is checked against it. A `GET` on a never-pushed group
returns 404 — the creating device must sync once before an invite link is
pullable.

**`GET /api/groups/:id/ops?since=N`** — the same page, without a push.

**`POST /api/groups/:id/notify`** — `{ notifications: [{ endpoint, body }] }`,
at most 40 of 4 KiB each, which the sending phone encrypted to other phones and
sends once the push that caused them has landed (`sendNotices`, after a
run's rounds); a bigger group is several batches. Relayed and answered as `notified: { [endpoint]: status }`, `0`
meaning not delivered for a reason that isn't the subscription's
(`apps/api/src/relay.ts`, [notifications.md](notifications.md)). Unlike a push
it never registers a group. A malformed batch is refused whole; a host that
isn't a push service is skipped, not refused.

### The log is kept in batches

**A push is one row of `op_batches`** — its ids and seals as two JSON arrays,
numbered up to `last_seq`, cut at 200 ops or ~1 MB (D1 caps a row at 2 MB). D1
bills a write per row a statement touches, indexes included: an op in the old
`ops` table cost three, a row here one (`WITHOUT ROWID`, no second index), so a
ten-thousand-entry import costs about four hundred writes, not thirty thousand of the
day's hundred thousand. `ops` keeps what came before and is never written again;
a pull reads both. **Nothing repacks old rows**: a delete is a write too, spent
from the budget that runs out to save reads that never do.

With no index on an op's id, a re-push is found among the rows past the
pusher's `since`, since a lost answer leaves the cursor short of the op — until
a page in the same run carries it past, so a run drops from its later rounds
what a page brought back (a reload mid-import stored 48 twice). The seal stays
base64 text: D1 hands a BLOB back as an array of numbers, ~20× the CPU to read.

### The push has a ceiling

**This is the one door that registers its own credential** (above), so the
bearer gates a stranger out of *someone else's* group and nothing else. Anyone can mint group ids, and the log they write into is finished
data that gets no further resets
([standing-instructions](standing-instructions.md#product)).

So a push is capped three ways (`apps/api/src/push-limits.ts`): **16 MB of
body**, **5 000 ops**, and **256 KB of ciphertext per op**, each a `413`.

Every number sits deliberately far above honest traffic — the largest op anyone
can produce is an expense repeating a scanned bill's item array, about 30 KiB
sealed before deflating, and the client pushes fifty at a time. They are **abuse ceilings, not
protocol limits**: a tight one is worse than the flood it prevents, because a
phone refused a `413` retries the identical body forever and the server cannot
make an old build chunk differently. That is the same reasoning that keeps D1
batching on the server's side of the door (the gotcha below).

**They bound one request, not a campaign**, and that is where it stops. A
counter per caller is the obvious next move and the owner has declined it:
counting callers means keeping a row about each one, which is
the one thing a server that cannot read a group should not start doing, and
the ceilings above already sit far enough over honest traffic that a flood
hits Cloudflare's own limits first. A `429` from the platform costs a quiet
day; a table of who pushed what costs the promise.

### Deleting a group

**`DELETE /api/groups/:id`** — every op of that group, and the group with them.
The one destructive endpoint, authenticated like the other two: whoever holds
the link is the group, so whoever holds the link can end it
([ADR-0003](decisions/0003-link-only-access.md)). It is asked for from
`/delete-my-data` ([import-export.md](import-export.md#deleting-a-group)) and from nowhere
else.

**What is left is a tombstone**, not an absent row: `groups.deleted_at` set, the
token hash blanked, the ops gone (`0003_group_tombstone.sql`). Deleting the row
outright would last until the next phone that still held the link pushed its
local log back, which registers the id afresh — the deletion would undo itself,
silently, and the screen promising otherwise would be lying. So the id is spent
for good, and `last_op_seq` stays where it was so nothing can ever be handed a
deleted op's sequence number.

**Every endpoint answers 410 for it**, before the token is checked, since there
is no longer a token to check against. A phone meeting that 410 erases its own
copy of the group (`eraseGroupLocally`) and writes the id to
`device.deletedGroups`, which is what the group screen and `/join` read to say
the group was deleted rather than showing a group that quietly vanished. That is
the only thing in this app that removes data instead of appending an op saying
it was removed — [ADR-0002](decisions/0002-append-only-op-log.md) names it as
its one exception. Forgetting a group removes only this phone's copy of a log
that lives on ([below](#a-forgotten-group-is-erased)).

## The sync engine

`apps/web/lib/db/sync.ts`, which is also **the boundary the plaintext stops
at**: ops are plain in Dexie and on every screen, and the `sealOp`/`openOp` pair
in `pushPullGroup` (and `applyStash`, [below](#the-pull-ahead)) is the whole of
why the server holds ciphertext. A pulled op is opened before anything is
stored, so a run never half-applies. One that will not open is skipped rather
than fatal — it is counted on the group key and printed on `/diag` — since the
same row comes back on every retry and would wedge the group for good. What
mints one is a newer build — a new entity or op kind, or a second seal format —
so `openOp` turns anything wrong with an opened row into a `SealError`, the one
error the pull skips. The cursor moves past a skipped op, so the record carries
`fromSeq` and the build that skipped it, and the first run of any other build —
or the first past `retryAt` — pulls again from `fromSeq - 1`: a row nothing can
read costs a re-pull per deploy. Until that walk is back at the cursor the
record stays, moved past each page, so a dropped connection resumes it. A single-flight loop triggered by a local write
(that group only, at once — a write during its push gets one more push after
it), `visibilitychange` → visible, `online`, and a foreground tick. **Each group
is a request**, so the tick is thrifty (`planTick`): the group on screen every
60 s, every group every 5 min, nothing once nobody has touched the app for 5 min
— and the first touch after that syncs everything. A sweep asks for every group
at once, newest change first. Backoff 2/4/8 s capped at 60 s, reset on success.
Never block the UI; never let two runs overlap — `syncAll` is single-flight over
the whole run and `syncGroup` over one group, and an overlapping call gets back
the promise already in flight — **unless that run is stale**: coming back to the
front marks every run in flight (`markInFlightStale`), since none starts while
hidden and its pull is from before the app went away. The next call queues a
fresh run behind it instead of joining it. A run that attempted nothing must
never conclude "no failures" and reset a backoff the failing run had grown.
**Nothing writes while the app is hidden:** no run starts, and an answer that
lands after the app went to the background — a success, a failure, a 410,
`/notify`'s — waits for it to come back before anything is written (`parked` on
`/diag`) — a phone freezes a hidden app, and a transaction frozen half way keeps
its lock. The rule is the app's, not sync's: `lib/db/visible.ts`
([live-reads.md](live-reads.md#a-live-read-can-die)). Hiding still *sends*:
`flushOnHide` pushes each queue in a `keepalive` request, which outlives the
page, and marks nothing — the push on return gets the same seqs, and marks.

### The demo group has no key

**`runSyncAll` drives off `groupKeys.toArray()`, and `syncGroupOnce` returns
early when there is no key row.** So a group created without `saveGroupKey` is
*structurally* incapable of reaching the server: there is no flag to flip and
no path to disable. That absence is the whole of the demo group
([product.md](product.md#the-mvp)) — otherwise ordinary ops, told apart only by
the "Offline" banner: `groupRows` counts none as waiting, for there is nowhere to go.

This is load-bearing: `POST /ops` registers any unseen group id with no budget,
the D1 log is never reset ([standing-instructions](standing-instructions.md#product)),
and a syncing demo would be a one-tap door into it for every tourist. So
**`saveGroupKey` is the only thing that may create a key row and it refuses the
demo id**, which `scripts/rules-check.mjs` holds — the one invariant here whose
quiet breakage would look like nothing at all, because the demo would simply
start working harder. `lib/db/sync.ts` writes the table too and only ever
updates a row it has just read.

No key means no invite link: **Copy invite link refuses** ([navigation.md](navigation.md#routing)).

Scanning is the one thing that would otherwise have been a second cost, since
`/api/groups/:id/scan` authenticates a bearer against a row in D1. It is not:
the demo scans under **this phone's own scan credential**, the one a quick
split already carries ([ADR-0035](decisions/0035-a-quick-split-is-a-bill-with-no-group.md)),
so the camera works there and the demo's id still reaches the server in
nothing. `useScanAs` is the whole of that choice, and `pnpm verify demo` watches the
requests to hold it.

**Every attempt is written down.** A success stamps `groupKeys.lastSyncedAt`
and clears `failure`; a failure increments `failure.count` and keeps the HTTP
status. `useSyncHealth` reads it back, and `/g` says so once `count` reaches 2
— one failure is a dropped packet, two is a server that isn't there. A 403
warns immediately and differently: it means this device's secret no longer
matches the group's, which retrying can never fix and a fresh invite link can
(opening one clears the failure). `/join` reads the same flag, because that is
where a wrong secret is usually first used: a link the server refuses is a
wrong link, and the screen says so rather than leaving "this finishes by
itself once the other phone syncs" up over a sync that never will.
`navigator.onLine` answers a different question and only drives the "Offline"
banner: it reports a link, not an answering server, so it is blind to exactly
the outage that costs a trip its ledger.

### A forgotten group is erased

**Once its last ops are out** (`dropForgotten`): at once when nothing is
pending, otherwise by the run that pushes them — the `push: null` that stops it
buzzing this phone, or an edit made offline, which erasing first would lose for
everybody. The check is inside the erase's own transaction, and a pull that
lands after it stores nothing (the commit finds no key), so neither a write nor
a sync in flight can be lost or half put back. **The id stays in
`leftGroups`**: a home-screen icon carries every key its tab held
([ios.md](ios.md#a-in-detail)), and without it the next launch would bring the
group back. Opening the invite link again is a join, and asks who you are.
A group an older build only hid is erased by the next `syncAll`.

### The pull ahead

**A notification pulls its group before anyone opens it.** After every sync
the page leaves the group's bearer (the token, never the secret) and `lastSeq`
in the `bida-pull` cache (`lib/db/stash.ts`). A push for the group — its `tag`
— makes `sw.js` pull with them and keep the answer, sealed. A screen of the
group waits in `useGroupData` for `applyStash`, which opens the ops, stores the
ones not held, adopts their stamps and rebuilds, so a group opened from a
notification draws with the news in it — even offline — instead of animating
the pull in. Only until it has been applied since the app last came to the
front (`stashSettled`, forgotten when the app is hidden, which is where a
notification is tapped from): every screen after that draws from its first
frame rather than holding a skeleton up for news nobody could have tapped. A screen already open, or the groups list, mounts nothing to ask,
so starting and coming back to the front apply every group's (`applyStashes`),
alongside the sweep. Each pull ahead leaves a note — `3 ops`, `no cursor`,
`http 503` — the last eight of which `/diag` prints as `pull ahead:`, the
worker's only line in a report. Cache Storage and plain JS, so the worker needs no bundle and
never takes a database lock.

**Applying a stash never moves `lastSeq`**, so the ordinary pull behind it
starts where it always would and fetches the same ops again. That is the whole
of its safety: a stash that is old, partial, lost or never written costs speed,
never an op. No flag records that one was applied — it is deleted before
applying, and a second copy stores nothing. The cursor leaves with the group
(`erase`), and `activate` keeps the cache when it wipes old shells.

## Conflicts

Two people editing the same expense while one is offline: the highest HLC wins
the **whole entry**, and **both ops stay in the log**, so history shows the
losing edit and who made it, in order, like any other revision. A device that
has caught up posts what it just pulled, so in practice both changes survive —
only a save from a snapshot older than the peer's edit loses one. Members, rates
and identities still merge per field.

No conflict dialog: being briefly wrong is better, and history fixes it in a tap.

## Gotchas

- **A second path to the server is a second place to forget the seal.** Anything
  that ships an op goes through `sealAll` (`pushPullGroup`, `flushOnHide`), and a quick split's link through
  `sealSplit` (ADR-0035), or the claim on `/about` quietly stops being true.
- **Never garbage-collect ops.** They are the history feature. If the log ever
  got genuinely large the answer is snapshotting, and that's a new ADR.
- `createdAt` is display-only. Sort by it and conflicts start resolving
  differently on different phones.
- **A screen waiting on sync must watch the DB, not check once.** A one-shot
  check after `syncGroup()` dead-ends a new device whose first attempt failed
  while `StartSync`'s background loop retries successfully. `/join` watches
  `groups` live and moves on the moment the group lands, from any attempt. The
  secret is saved up front either way.
- **D1 binds a hundred parameters to a statement, not a thousand.** Nothing may
  build a clause out of an array that came in over the wire: `acceptOps` cuts
  the queue up before it asks which ops it already has. Otherwise a phone with a
  fortnight of expenses pushes, fails, and retries the identical oversized
  batch forever.
- **Every request a sync run awaits has a timeout** (`SYNC_PATIENCE_MS`). A
  fetch the app was backgrounded on can stay pending with its connection gone,
  and the single-flight run waiting on it holds every run queued behind it.
  Bar the hidden flush's: a timer firing on thaw would cancel a request that went.
- **`keepalive` bodies share 64 KiB per page**, refused at once past it: a
  day's ops (~0.6 KB each) fit, a long offline queue waits for the next open.
- **A seq number must never exist before its row does.** `acceptOps` reserves
  and inserts in one `db.batch`, which D1 runs as a transaction, because a phone
  that pulls in between is told `latestSeq` covers rows it cannot read yet —
  and it writes that number down as its cursor. The ops stay on the server and
  are lost to that phone for good.
