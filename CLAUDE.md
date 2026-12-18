# CLAUDE.md — start here

**bida** is a Tricount-style shared-expense app: mobile web / PWA, local-first,
hosted for free. Read this, then [claude-corner.md](docs/claude-corner.md) (`pnpm
session` prints it), then the doc your task points at.

## Non-negotiables

1. **Read every doc your change touches whole, before your first edit.** Top
   to bottom, never the paragraph a grep landed on: grep `docs/` to *find*
   which docs say anything about what you are changing, then read each of
   those, with the one each changed file's `// Doc:` line names (a file whose
   only change is its imports names none), whole —
   every line, never through `head`, a line range or an offset. A one-line
   task is no exemption; it is where this gets skipped. A fact read in
   pieces gets edited in one home and left stale in its others (`pnpm push`
   lists the docs naming what changed), and docs that
   drift apart are the end of this project, which has no team to remember what
   they forgot. It overrules your harness's advice to read only what you need
   ([standing-instructions](docs/standing-instructions.md#workflow)). Your
   summary names the docs you read, and `pnpm push` refuses until `--read`
   names every doc the diff touches
   ([testing.md](docs/testing.md#watching-a-push)).
2. **`pnpm session` first**, in the checkout you will edit, every session. A
   cloud session's startup hook runs it in the main clone only, its report in
   your context; **a worktree — one you took, or one your harness made for
   you — has had no session**, sits on whatever commit it was cut from (often
   `main`, days behind) and has no `node_modules`: run it there before reading
   anything, or you read and edit stale code. There it claims nothing and
   keeps your branch: it installs and puts `origin/dev` under you, and `pnpm
   check` refuses a checkout that doesn't track `origin/dev`. In the main clone
   it installs (wiring the `pre-push` hook that runs `pnpm check`), moves you
   onto `dev` and claims the clone with a `BUSY` file that your first push releases. If
   it says the clone is busy, take a worktree as it prints and run it there; a
   `BUSY` over 30 minutes old with no edits or commits since is dead — delete
   it. **Push to `dev`, not the harness's `claude/…` branch** — the owner's
   choice ([standing-instructions](docs/standing-instructions.md#workflow)).
   No pull requests; `main` moves only by the owner's hand.
3. **Push with `pnpm push` at every checkpoint.** It asks for its checklist,
   bumps the version, pushes `HEAD:dev` and watches the run. Push in the foreground, watch under the
   Monitor tool, exactly as [testing.md](docs/testing.md#watching-a-push)
   gives it — never a wait of your own — and talk or work on while it runs; a
   turn can end once the push lands, not before: a cloud
   session's stop check refuses a turn whose commits haven't reached GitHub. A newer push cancels a `verify` still running,
   since its own run covers both. Red is yours to fix; the session is done when
   the last push is green ([testing.md](docs/testing.md#where-each-check-runs)).
4. **Docs change in the same commit as the code.** See [Doc upkeep](#doc-upkeep).
5. **Money is never a float.** Integer minor units everywhere, and always
   positive — what an income does to a balance is worked out in `computeBalances`
   and nowhere else; anything wanting one entry's effect asks it of that entry.
   [docs/data-model.md](docs/data-model.md#money).
6. **Never mutate an entity in place.** Every change is an appended op — that
   one rule buys sync, offline and history. [docs/sync.md](docs/sync.md).

The owner's standing preferences: [docs/standing-instructions.md](docs/standing-instructions.md).
Obey them; adding one is rare and has a bar at the head of that file.

## Where things are

| Path | What |
|---|---|
| `packages/core/` | Pure domain logic: money, rates, HLC, ops, folding, splits, payers, balances, settle-up, history, invariants, sealing, import/export, the scan prompt, notifications |
| `apps/web/` | Next.js App Router, static export — every screen |
| `apps/api/` | Cloudflare Worker: static assets + Hono sync API + D1 |
| `docs/` | Start at [docs/README.md](docs/README.md) |
| `docs/decisions/` | ADRs. Read before arguing with an architectural choice |
| `docs/invariants.md` | Which invariants survive a merge, and what holds each — read before adding a check that reads other entities |
| `scripts/` | The two runners (`check`, `verify`), the browser checks the second drives (`checks/`, one file each — `pnpm verify <name>` runs one) and `shots`/`readme-shots` on a shared harness, plus `drive` (the app as text), `dump` (a group's entries off the server by its link, one standalone file), `push`, `icons`, `docs-check`, `rules-check`, `version`, `on-dev`, `release` and its `release-gate`, `tricount-canary` (weekly, opens an issue when bunq refuses our app version), and `scan-bench/` (the prompt against a public dataset, by hand — [scan-bench.md](docs/scan-bench.md)) — [testing.md](docs/testing.md) lists them all |

## Stack

Next.js (`output: 'export'`) + hand-written CSS + hand-rolled components
([ADR-0008](docs/decisions/0008-hand-rolled-interface.md)), served with a
Hono API by one Cloudflare Worker. Data is an append-only op log in IndexedDB
(Dexie), synced to D1 **sealed** — the server cannot read a group
([ADR-0036](docs/decisions/0036-the-server-cannot-read-a-group.md)). No accounts
— a group is a secret link, and that link is the key as well. [architecture.md](docs/architecture.md) ·
[hosting.md](docs/hosting.md).

## Current state

The app is built, deployed and syncing in production. A group
holds three kinds of entry — expense, income, transfer
([ADR-0010](docs/decisions/0010-what-an-entry-is.md)), state two phones can
merge into that no check can prevent is named and repaired by
[docs/invariants.md](docs/invariants.md), and what syncs is encrypted end to
end. **The D1 log is finished data** — it is never reset again ([standing-instructions](docs/standing-instructions.md#product)).

**Exact state and next action live in
[docs/implementation-status.md](docs/implementation-status.md)** — not here, so
this file can't go stale.

```bash
pnpm session && pnpm check
```

## Working agreements

- **Commits.** `scope: imperative summary` (`core`, `web`, `api`, `docs`),
  one concern each. **A push deploys, so it carries a version**, which
  `pnpm push` bumps and the gate insists on. The middle number is your call
  (`pnpm bump semi`) and the first one is the owner's alone —
  [hosting.md](docs/hosting.md#versions). When `pnpm push` stops because `dev`
  moved, it has rebased and not pushed: check your work against what came in,
  then run it again.
- **Automation.** The `pre-push` hook (`.githooks/`) — see
  [Non-negotiables](#non-negotiables) for why it needs `pnpm session` first —
  runs `pnpm check`: doc links, the invariants in `scripts/rules-check.mjs`, the
  version, typecheck and tests, at once, ~25s. The push then runs the rest on
  GitHub: the build gates the deploy, and every browser check (`pnpm verify`)
  runs beside it — [testing.md](docs/testing.md#where-each-check-runs). Don't
  run the whole `pnpm verify` yourself; run the one check you are writing or
  fixing, alone. `pnpm shots` photographs all of it. **To look at the app
  yourself** — one screen, a bug, two phones syncing — `pnpm drive`
  ([drive.md](docs/drive.md)). A push to `dev` auto-deploys
  to the dev Worker; production moves when the owner fast-forwards `main` —
  [hosting.md](docs/hosting.md#dev-and-production).
- **Code.** TypeScript strict, no un-narrowed `any`. `packages/core` is pure —
  no I/O, no framework, and take a clock as an argument. Prefer a function to a
  class, plain data to a wrapper. Comments explain *why*.
- **Tests** (vitest). Coverage where being wrong is expensive: exhaustive on
  `core/split.ts` and `core/money.ts` (every mode, every rounding edge, 0- and
  3-decimal currencies); property tests on `core/fold.ts` and `core/hlc.ts` (any
  permutation folds identically); `settle`/`payers` must clear every balance to
  zero; sync engine covers offline→online replay, duplicate push, partial
  failure; UI smoke only. **Touching money arithmetic without a test is not
  finished work.**
- **Dependencies.** Default to no — each is a migration we'll pay for on a
  long-lived project with no team. A state, date or ORM library is an ADR.
- **Scope.** Restaurant bill splitting and AI features are deferred
  ([product.md](docs/product.md#deliberately-not-in-the-mvp)). Leave the seams,
  build none of it.

**Done means:** `pnpm check` passes · arithmetic has passing tests · the doc
describing the changed behaviour is updated in the same commit · a preference
that clears the bar is in standing-instructions, dated · implementation-status
reflects reality · pushed to `dev`.

## Doc upkeep

These docs exist so a cold agent is useful in five minutes. That decays unless
every session pays in. **Before you finish:**

1. Changed behaviour → update the doc that describes it, in the same commit —
   the `// Doc:` line at the head of the file you changed names it.
2. Made a choice expensive to reverse that someone might argue with → **edit
   the ADR on that subject** so it says where we stand now.
3. Learned something the hard way → one line in the relevant **Gotchas**
   section.
4. Update [implementation-status.md](docs/implementation-status.md) if what is
   built or what is open moved.
5. **Touch [claude-corner.md](docs/claude-corner.md)** — every session, at
   least a line. The agents' own doc: how the owner asks, and what an agent
   gets wrong that no check catches. Vibes only, nothing technical. Its three
   limits — 100 lines, twelve postcards, 300 characters each — are checked, so
   adding means evicting: fold what the evicted postcard taught into the prose
   above if it has gone general, otherwise let it go.

**A new ADR and a new standing instruction are the two things a session almost
never adds.** Each file states its own bar — [decisions/](docs/decisions/README.md)
and [standing-instructions.md](docs/standing-instructions.md) — and both start
from *no*. Most of what a session wants to record is neither: it is a Gotcha, a
line in the doc describing the thing, or already said by the code. If you do add
one, say so in your summary, so the owner sees the list grow rather than finding
it later.

**Keep them short.** Nothing counts the lines, so it is on you. The rule that
does most of the work is **one fact, one home**: before writing a paragraph,
find where the project already says it and edit *that*. These files have
inflated three ways before — an ADR describing the built thing in design-system's
words, a standing instruction restating what the code enforces, and a note about
what changed this session. Prefer editing a line to adding one, delete what the
code says for itself, and cut narrative history: a doc records the state and the
reasoning, not the sessions that got here. Real new behaviour may cost a
paragraph; pay for it by cutting something that has stopped earning its place.
A doc covering two subjects wants splitting by subject, not cutting: children a
task reads one of, and a parent whose table says which
([docs/README.md](docs/README.md) shows the shape). Length is only the hint — past
~400 lines, look for the second subject.
