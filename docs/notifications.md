# Notifications

*For: whoever touches push notifications. Why they work this way is
[ADR-0037](decisions/0037-a-notification-is-sealed-by-the-phone-that-caused-it.md):
the phone that made a change encrypts one notification per listening device,
and the Worker relays them without keeping anything. Working on a real
iPhone, and on its Apple Watch (the owner, 2026-11-03); the
[checklist](on-a-phone.md) past receiving is unrun.*

## What is said

The title is the group's name. The body names the entry, which history does not
need to ([history-copy.ts](../apps/web/lib/history-copy.ts) says "this
expense" under a heading that already named it), and the second line is the
recipient's share. **No running balance** — the share is the news, the balance
is the app's. Strings live in `copy.notify`
([ADR-0033](decisions/0033-every-word-in-one-file.md)).

| Command | Notifies | Body |
|---|---|---|
| `addExpense` (expense or income) | Everyone in it but the author | Ana added "Dinner" · €42.00<br>Your share €10.50 |
| `editExpense`, money moved | Everyone in it before *or* after | Ana changed the amount of "Dinner": €40.00 → €42.00<br>Your share €10.00 → €10.50 |
| `editExpense`, only title, date, category, note or photos | Nobody | — |
| `deleteExpense` | Everyone who was in it | Ana deleted "Dinner" · €42.00<br>Your share was €10.50 |
| `restoreEntry` | As an add | Ana restored "Dinner" · €42.00<br>Your share €10.50 |
| `recordSettlement`, `editSettlement`, `deleteSettlement` | The two sides | Bo paid you €20.00 · Bo recorded that you paid them €20.00 |
| `setPaymentInfo` | Your own other phones | Your payment info was changed on a different device. Make sure it was you. Opens balances |
| Heals, other member changes, rates, identity, group rename | Nobody | — |

A payer gets both halves: "You paid €200.00 · your share €19.00", the share
being what of it was spent on them (none when they aren't in the split). Of
an entry you aren't in, a phone set to everything gets the first line alone.

"Money moved" is `describe()`'s own question: amount, currency, split, payers
or kind among the changed fields. One field gets its sentence, several get "Ana
edited "Dinner"" — the share line carries the meaning. A person removed from the
split reads "Your share €10.00 → none".

**One push, one notification per phone.** Five entries added offline arrive as
"Ana added 5 entries" over the sum of the shares in the group's currency; any
other mix is "Ana changed 3 entries", and one entry's several commands read as
its latest. Each
notification is `tag`ged with the group id, so a group's latest replaces its
last. Tapping opens `/g/entry?id=&e=` for one entry, deleted or not — a
deleted one's screen is where Restore is — and `/g/history?id=` for several, where
the torn line marks what changed. The worker pulls the group as the
notification lands ([sync.md](sync.md#the-pull-ahead)), so the entry is usually
there by the tap; where it is not, an entry screen missing its entry shows
"Fetching the latest…" through one sync of the group, and says "Gone" only if
it is still missing after.

## How it works

- **Subscribing** (`lib/push.ts`). The installed app offers it where the install
  card stood, on the groups list and each ledger
  ([ios.md](ios.md#the-card--the-groups-list-and-the-ledger)); the tap asks
  permission before any await, which iOS requires. The subscription is written
  as `push` on this phone's identity in every held, claimed group, with
  `scope: "all"` when Settings says All (Just me leaves it out, which reads as
  "own"). **Settings** (`/settings`, installed app only) offers Off · Just me ·
  All, kept on the device as `notify`; choosing one without permission is the
  tap that asks. The level is kept at once and a reconcile carries it to the
  identities after, so the control never waits on the browser. Off writes
  `null` and keeps the browser's subscription, so turning back on asks nothing. The VAPID
  public key comes from `GET /api/push/key`, since one build serves both
  Workers. Every start and every claim runs `reconcilePush`, which rewrites a
  rotated or new-key subscription, writes `null` for a revoked permission or
  Settings' Off,
  keeps what is there when offline, and writes nothing when the log agrees.
- **Keeping** (`appendOps`'s `notify`, passed only by `commands/entries.ts`).
  core's `notices` runs against the log just before and after the command and
  what it finds goes in the Dexie `notices` table with the op ids, in the same
  transaction. Skipped when nobody else in the group has a subscription, since
  it folds the log twice.
- **Sending** (`sendNotices`, `lib/db/sync.ts`), after a sync's rounds, for
  every record whose ops have all landed: `lib/notify-copy.ts` words one
  payload per subscribed device but this one, `encryptPush` seals each, and
  `/notify` takes them 40 at a time ([sync.md](sync.md)). Records go once every
  batch is answered; a network error or a 5xx keeps them for the next run. A
  `404`/`410` endpoint the log still holds gets `push: null`, written by the
  sender. A failure is a `/diag` line, never a failed sync.
- **The relay** (`apps/api/src/relay.ts`) forwards only to push services' own
  hosts, signs one VAPID JWT per service with the request's origin as subject,
  and gives up after 1 s. `0` in its answer means not delivered for a reason
  that isn't the subscription's — never a reason to clear one.
- **Showing** (`public/sw.js`) — always something, as both platforms demand;
  `renotify`, so a group's latest replaces its last and still buzzes; a tap
  focuses the open app and has it route to the url, kept same-origin — a
  full load there read as a reload on every tap — or opens it. Alongside, the group is pulled
  ahead ([sync.md](sync.md#the-pull-ahead)).
- **Taking down** (`lib/tray.ts`). Once its ledger has been opened on
  everything new ([history.md](history.md#the-clock-and-its-dot)) a group's
  notifications close, after each sync and whenever a mark moves — but only those shown before
  the latest landed pull began, since a later one may be about ops not pulled
  yet. Safari gives no `timestamp`, so there nothing closes but a tap.
- **Leaving** (`forgetGroup`) writes `push: null` first, and the group is kept
  on the phone until the sync that pushes it, then erased. That sync heals
  nothing: forgetting drops the claim. Rejoining puts the subscription back.

## Gotchas

- **Headless Chromium cannot subscribe**, permission granted or not — the
  browser checks stop at the card; the rest is the phone checklist.
- **The free plan's 50 subrequests per invocation** is from memory (Cloudflare's
  page was unreachable 2026-09-23). The batch of 40 sits under it; confirm
  before raising it.
- **The status bar shows the `badge`** (`notify-badge.png`, from `pnpm icons`):
  the receipt as an alpha mask, since Android reads nothing else, redrawn
  with three teeth and a larger ÷ because the logo's blur at 24px. Without one,
  Android shows the browser's icon there.
- **On Android the icon's dot is the tray.** No Badging API there: the
  launcher dots the icon while any notification stands, and opening the app
  clears none — hence `lib/tray.ts`.
- **The large `icon` is a transparent PNG** (`notify-blank.png`). The app's
  icon there repeats the badge, and with none Android draws a grey letter
  avatar of the host name.
- **Reconciles run one at a time** (`inTurn`, `lib/push.ts`). Each reads the
  level, waits on the network, then writes, so two side by side would write
  the level the first read over the one just chosen. One waiting covers every
  ask behind it, and every browser push call is cut off at 10 s (`answered`):
  the iOS Simulator never answers `getSubscription`, worker in control or not
  — a `push.reconcile` line in `/diag` names the call.
