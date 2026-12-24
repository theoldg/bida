# Live reads

*For: anyone reading from Dexie, or chasing a screen that sits on its skeleton
rows. Part of the [frontend](frontend.md) docs. `pnpm verify stall`
([browser-checks.md](checks-storage.md#pnpm-verify-stall--a-read-of-this-phones-database-that-dies))
drives what this doc describes, and [`/diag`](diag.md) is how a phone reports
it.*

## A live read can die

Dexie's `liveQuery` swallows two error names — `DatabaseClosedError` and
`AbortError` — rather than delivering them. It means to ignore a query it
superseded itself; it also ignores one the *browser* killed, and those arrive
by the same door. An installed Android app is frozen when backgrounded and its
in-flight IndexedDB transactions are aborted; Chrome force-closes the
connection under storage pressure. Either way nothing is emitted — no value, no
error — and the subscription is then **dead**: the querier is never run again,
not even by a write to the table it reads. A screen reads "no value yet" as
"still loading", so the app sits on its skeleton rows until relaunched.

`lib/db/live.ts` is why **every live read goes through `useLive`**. A dead
subscription cannot be revived, so three things make a new one: the connection
closing (`db.on('close')`), the app returning to the foreground, and a read
that has returned nothing for 6s — twice, and then the notice in `Screen` says
so and offers the retry. `db.on('blocked')` feeds the same notice a different
sentence: an upgrade held open by another copy of the app never resolves on its
own, because `indexedDB.open` has no timeout and Dexie's handler only logs.

**A read can also be alive and queued.** An IndexedDB lock belongs to the
origin, not to the page: a readwrite transaction that another copy of the app
(a forgotten tab, a window left behind by an update) was frozen half way
through holds it, and every read of those stores waits, in every copy.

**The lock is per store, and that is the whole diagnosis.** Which reads hang
names the transaction holding it, because no two writes here take the same
scope: `device` alone is `updateDevice`, `ops`+`groupKeys`+`device` is the sync
commit, every entity table with `groupKeys` is `rebuild`, and all of it at once is `appendOps`.
A groups list on skeleton rows while the op log counts fine is an
`updateDevice` lock: every list and group screen reads `device`. `/diag`'s
`stores:` line names which stores are waiting.

No page can break another's lock, so three things limit it. **A hidden copy
touches the database at all** — neither half, because either one frozen
mid-transaction strands a lock the whole origin then queues behind.

*Writes* wait for the front: `whenVisible` in `lib/db/visible.ts`. What must *not* wait is a
write holding something that exists nowhere else: `saveGroupKey` stores an
invite's secret, and a tab killed while parked would lose the group.

*Reads* answer from memory: the gate in `useLive`'s querier. This half is the
one nothing in the app asks for, because **Dexie asks for it**. Every write
broadcasts itself to every other copy on the origin
(`BroadcastChannel('x-storagemutated-1')` → `propagateLocally` →
`signalSubscribersNow`) and each re-runs the queriers that read the tables that
moved — so the copy in front of you makes a *backgrounded* copy open a readonly
transaction across half the schema every time you save. On Android that is not
a race but a certainty: a tab and the installed app cannot both be in the
foreground, so one is always freezable and the other pokes it on every write,
and the next `appendOps` queues behind readonly locks nobody will ever release.
A hidden querier therefore returns its `remembered` answer and opens nothing;
Dexie sees a querier that observed no table, stops signalling it, and coming
back to the front bumps `epoch` and starts every read again for real. The
watchdog is held shut with it — a background page has nobody waiting on it, and
its last probe would `reopen()` the connection.

`useLive` remembers each read's last answer by
name and deps for the life of the page, so a screen opened during the wait
shows that instead of skeleton rows — while still counting as waiting, so the
notice stands. And the last probe, and the notice's button, open a fresh
connection (`db.reopen`), the one lever a page has on a stuck backend of its
own. `/diag`'s `copies:` line names every copy the service worker can see, and
whether it is hidden.

**A read outlives its screen.** When the last screen holding one closes,
`useLive` keeps it subscribed (`keepWarm`, the newest two dozen), so `remembered`
follows every write made elsewhere and a screen comes back as the database is
now — the groups list, back from an edit, already in its new order rather than
gliding into it. Screens also ready the ones a tap is likeliest to open: the
list its first ten groups, the ledger the list (`warmGroup`,
`warmGroupsList`). A warm read subscribes 400ms late, clear of the next
screen's own first read, obeys the hidden gate, and is subscribed again with
the rest. History's op log is the exception: warm, every save read all of it
again, so its read starts when a finger lands on the clock (`warmHistory`, no
delay) and stays warm only once history has been open. It costs nothing until what it reads changes, so **a group's read
leaves out the device row**, which every save and pull rewrites — who you are
is `useDevice`'s.

**A group is read once, by the one query every screen of it makes**
(`groupRows`): the ledger, its history — whose removed members and deleted
entries are in it (`memberById`, `expenseById`), history reading only the op
log on top — and the group's row on the list (`useGroupFigures`). Dexie's own
cache answers identical live queries with one read; every save is an explicit
transaction, which drops that cache, so a save in a 10,000-entry group costs
one read of it rather than one per screen. The list's own read is the groups,
their last op and what is new — never every table whole, which any change
re-read in full.

Dexie opens with `cache: "immutable"`: every reader of a query is handed the
answer Dexie read, frozen, rather than a deep clone each — cloning 10,000
entries was a third of a second of every screen opened onto a group. **Never
write to a row a read returned**; a frozen one throws.

**An answer that says what the last one said is the last one** (`sameData`):
the same object, so a screen opened onto a remembered answer doesn't draw
everything again when its own read lands, and a group's balances are worked
out once per answer for every screen of it (`derive`, `lib/derive.ts`).

`ReadErrorBoundary` (app/layout.tsx) catches the rest. `dexie-react-hooks`
reports a failed read by throwing during render; without a boundary every error
`liveQuery` does *not* swallow is a white screen.

**A querier must never resolve `undefined`.** That is the one value `useLive`
cannot read, because it is how `useLiveQuery` says "no answer yet": a read that
legitimately has nothing to report has to say `null` — a group with no key row
(the demo, permanently) would otherwise be a read that never answers.
`pnpm verify demo` waits out the watchdog to hold that one.

`pnpm verify stall` drives both halves in a browser; `lib/db/live.test.ts` pins the
Dexie behaviour itself, so an upgrade that fixes it tells us.

## A save moves a few entries

Every write drops Dexie's cache, so a save hands `derive` (`lib/derive.ts`)
the whole group again as new objects. Adding all of it up again was half a
10,000-entry save, so `derive` keeps each group's last answer and moves it by
what changed. **What changed is the stamp, never the content**: every
materialised row carries `rev`, how many ops it is folded from and the newest
(`lib/db/fold.ts`). An entity's ops only grow, so a row whose ops moved has a
new stamp and one nobody touched keeps its own through a rebuild.

The balances move by `retallyBalances` (core/balance.ts): the changed entries'
old versions taken out, their new ones put in, in integers — the same
per-entry code `computeBalances` runs, and a property test holds them equal.
The sorted lists lose what went and take what came by binary search; the maps
are copied, not written into; the members' objects are the last answer's, so a
row's memo holds. **Anything wider is added up from nothing**: the group's row,
a member or a rate moving (each reaches every entry), more than fifty entries
(a pull of a long trip, an import), or a row with no stamp, written before
there were any. On the dev Worker each moved answer is added up again at idle,
and a difference is a `derive.mismatch` line on `/diag`.

## Gotchas

- **A read that never answers is indistinguishable from a slow one.** Both are
  `undefined`, and nothing in Dexie times out — not `indexedDB.open`, and not a
  `liveQuery` whose error was swallowed. Every screen that draws a skeleton
  needs something that eventually stops believing it
  ([A live read can die](#a-live-read-can-die)).
- **A clean `close()` kills no subscription; a swallowed error does.** A test
  that a read is subscribed again has to kill its querier, or it passes with
  the resubscribing taken out (`live.test.ts`).
