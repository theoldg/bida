# Hosting

*For: anyone deploying, or worrying about the bill.*

**Cloudflare, entirely free, with no realistic path to a bill at our scale.**
Decision and rejected alternatives:
[ADR-0001](decisions/0001-cloudflare-workers-and-d1.md).

| Service | Role | Free tier |
|---|---|---|
| **Workers** | Serves the static app *and* the API from one script | 100k req/day, 10 ms CPU per invocation |
| **D1** | The op log (SQLite), sealed | 500 MB per database (5 GB account total), 5M row reads/day, 100k writes/day |
| **R2** | Kept receipt photos, sealed (`hajsik-photos`, dev `hajsik-photos-dev`) | 10 GB stored, 1M writes and 10M reads a month — per account, **billed past it**, so the Worker budgets it ([photos.md](photos.md#the-budget)) |
| Static Assets · custom domain | The Next.js export · a nice URL | included · free with DNS on Cloudflare |

We expect a few hundred requests/day and thousands of rows, ever. (Limits
verified 2026-08-30; re-check, free tiers move.) Nothing but kept photos is stored outside D1
([ADR-0001](decisions/0001-cloudflare-workers-and-d1.md)).

The one endpoint that spends actual money is the scan, and its budget is
[scan-worker.md](scan-worker.md#what-the-scan-costs).

**Treat this deployment as public.** The repo is public, bida.bid is being
advertised to users online, and its traffic is strangers' — so every ceiling on
this page is a threat surface and not only a capacity estimate. The numbers
above are what a *few hundred honest requests* need; what matters is what one
unfriendly caller can spend of them. Four endpoints take a body and are
therefore the ones to reason about: the scan, which has a budget; the push,
which has ceilings on one request and, by decision rather than by oversight,
no counter across many ([sync.md](sync.md#the-push-has-a-ceiling)); a quick
split's link, one row per write under the push's per-op ceiling and the same
decision ([ADR-0035](decisions/0035-a-quick-split-is-a-bill-with-no-group.md));
and a kept photo, under global ceilings and one per group
([photos.md](photos.md#the-budget)). The public repo also makes both
shapes readable, so read the reasoning there before proposing the counter
again.

## How full can it get

Every group shares the one `hajsik` database, nothing is ever deleted, and the
caps only ever move one way. An op with a kilobyte of seal cost **~1,440 bytes**
as a row of `ops` and **~1,080** in a pushed batch of fifty
([sync.md](sync.md#the-log-is-kept-in-batches)), and since `0004` it is deflated
before sealing — a plain expense to about two thirds, a scanned bill to a third —
so **500 MB is several hundred thousand ops**. At the ~1.3 ops a lived-in expense ends up costing (the entry,
plus edits and the occasional delete), that is hundreds of thousands of
expenses, or thousands of trip-sized groups.

Nothing else comes close first. Pulls are incremental (`seq > ?`), so the 5M
daily row reads are unreachable. A write is a row touched, indexes included, and
a push is one row plus the group's counter whatever it carries, so even an
import of ten thousand entries is about a hundred of the day's 100k.

**What the log spends its bytes on is receipts.** Whole-entity ops
([ADR-0002](decisions/0002-append-only-op-log.md)) repeat every field on every
edit, which costs about 2.5x and is not the problem. An expense op carrying
`receiptItems` was four to five times the size of a plain one (about twice,
deflated), and on a measured database those ops were three quarters of every byte: editing a scanned bill's
title repeats its entire item array. Compaction, if it is ever wanted, is one
rule — drop superseded `receiptItems` from ops the fold has passed — and
nothing needs doing yet.

**So: no eviction strategy, and no near date for one.** At this project's real
scale — a few trips a year — 500 MB is centuries of use. It becomes a question
at roughly a thousand new groups a month; growth that fast would be the good
problem, and it arrives with warning. **Abuse would not.** A
caller writing deliberate garbage reaches the same ceiling without the warning,
which is why the push is capped at all
([sync.md](sync.md#the-push-has-a-ceiling)).

**Nothing expires and nothing sleeps.** D1 storage has no TTL, a Worker is not
paused or deleted for being idle, and a `workers.dev` subdomain lives as long as
its Worker — unlike free tiers that suspend a project after a week of quiet. The
only clock is **Time Travel: 7 days on the free plan** (30 paid), which is the
window for undoing a bad write at the infrastructure level and the reason an
export matters more than it looks.

## Deploying

`apps/api` is the one Worker: static assets plus the sync API backed by D1.

**Automatic:** every push runs
[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) — `pnpm check
--ci`, which builds the web export beside its other stages, then `wrangler deploy` at the branch's environment
— using the `CLOUDFLARE_API_TOKEN` repo secret (Settings → Secrets and variables →
Actions). Any step failing deploys nothing, so a push that skipped the hook
still cannot ship a broken build; on `dev` the browser checks run beside it
([testing.md](testing.md#where-each-check-runs)).

**Manually**, e.g. from a phone session with no local hook:

```bash
pnpm --filter @bida/web build            # next build → apps/web/out
pnpm --filter @bida/api run deploy:dev   # wrangler deploy --env dev
pnpm --filter @bida/api run deploy       # …or production, which is the owner's call
```

The scan endpoint needs three Worker secrets, once, not per deploy:

```bash
pnpm --filter @bida/api exec wrangler secret put GEMINI_API_KEY
pnpm --filter @bida/api exec wrangler secret put SCAN_IP_SALT        # any long random string
pnpm --filter @bida/api exec wrangler secret put TURNSTILE_SECRET_KEY
```

`GEMINI_API_KEY` is an **Agent Platform key from the Cloud project**, not an AI
Studio one — except on dev, whose `SCAN_HOST = "ai-studio"` var takes a free
AI Studio key ([scan-worker.md](scan-worker.md#why-the-shared-key-sits-on-the-worker)).
The shared path otherwise calls Vertex, and only the Vertex side can spend
Google Cloud credit ([scan-worker.md](scan-worker.md#why-the-shared-key-sits-on-the-worker)).
The two are not interchangeable and fail in opposite directions — an AI Studio
key on Vertex is `PERMISSION_DENIED`, ours on AI Studio is *blocked*.

**Set it on an environment only once that environment is running code that
calls Vertex.** The secret and the URL ship separately — the secret by hand,
the URL by deploy — so writing the new key to a Worker still serving the old
build breaks scanning there until the build catches up. Dev first, production
when `main` moves.

The last two are the scan budget
([scan-worker.md](scan-worker.md#what-the-scan-costs)) and both are
optional — without them the endpoint is unlimited. **Set
`TURNSTILE_SECRET_KEY` last**, after a deploy carrying the matching site key
(committed in `.github/workflows/deploy.yml`, since it is public and only
works on its own domains): a Worker checking for a token the app isn't sending
yet refuses every scan. Rotating `SCAN_IP_SALT` is free — it resets buckets
that live a day.

**Push notifications need a VAPID key pair per environment**
([notifications.md](notifications.md)); both of bida's Workers have theirs
(2026-09-23), so the commands below are for a new instance. The private half is a secret; the
public half is not, and goes in `wrangler.toml` as `VAPID_PUBLIC_KEY` under
that environment's `vars`, where the Worker signs with it and the app fetches
it to subscribe:

```bash
# prints `public …` and `private …`; once for dev, once for production
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('public ',Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url'));console.log('private',(await crypto.subtle.exportKey('jwk',k.privateKey)).d)})"
pnpm --filter @bida/api exec wrangler secret put VAPID_PRIVATE_KEY --env dev   # dev's private half
pnpm --filter @bida/api exec wrangler secret put VAPID_PRIVATE_KEY             # production's
```

**Never rotate a VAPID key casually**: every subscription is bound to the
public key it was made with, so a new pair silences every phone until each
re-subscribes on its next start.

`wrangler.toml` binds `[assets] directory = "../web/out"` with
`not_found_handling = "404-page"` (**not** `single-page-application`: the export
is a real multi-page site, one HTML file per route), and a `[[d1_databases]]`
entry with `binding = "DB"`, `database_name = "hajsik"`, its `database_id`, and
`migrations_dir = "migrations"`.

Assets are served from the edge without waking the Worker, which is free and
unmetered, except for what `run_worker_first` names: `/api/*`, the sync API,
and nothing else. That list is exhaustive, not additive (Gotcha below). The dev
Worker takes everything but `/_next/static/*` and `/*.txt` for its own reason —
the DEV tint, which only a page needs. Keep build output out: the chunks are
half of every precache and the payloads one fetch per in-app tap, and a deploy
refetched through the Worker by each open tab is what once spent a fifth of the
account's daily request quota in an afternoon — past the free quota, a path the
Worker handles answers 429.

**One-time, per Cloudflare account** (a fresh instance on someone else's
account is [SELFHOSTING.md](../SELFHOSTING.md)):

```bash
cd apps/api
npx wrangler d1 create hajsik   # prints a database_id — paste into wrangler.toml
pnpm db:migrate                 # applies migrations to the remote DB
```

`pnpm db:migrate:local` does the same to `wrangler dev`'s local SQLite, and
`pnpm db:migrate:dev` to the dev Worker's own remote database.

### Versions

**`major.semi.minor`, in the root `package.json`, and that is the only copy** —
the workspace packages are private and carry none. The web build inlines it
(`next.config.mjs`), `/about` stamps it in its top bar's corner and `/diag` prints it
as its first line, so a pasted report says which build it came from. `pnpm bump`
moves it to one past what `dev` is serving, and is a no-op if it already is.

| Place | Who moves it | When |
|---|---|---|
| **minor** | Whoever pushes | Every push to `dev`, because every push deploys. `pnpm bump` |
| **semi** | Whoever is working, on their own judgement | The app is meaningfully a different thing than it was: a screen that wasn't there, a rule that changed. `pnpm bump semi`, and say so in the summary |
| **major** | **The owner, in words, in a session** | Never on anybody else's judgement. `pnpm bump major` refuses |

Nobody has to remember the first row: `pre-push` (`pnpm check --push`) fails a tree that differs
from what `dev` is serving and still calls itself the same number
([testing.md](testing.md)). It is the last place that can catch it, since CI
clones shallow and has no `dev` to compare against.

A release moves no number. `main` only ever fast-forwards `dev`, so production
shows whatever number the commit it lands on was built with, and the dev Worker
has already served that exact build.

### Dev and production

Two Workers, two D1 databases, one repo. The differences are the name, the
`database_id` and a `BIDA_ENV = "dev"` var — the [`[env.dev]` block in
`wrangler.toml`](../apps/api/wrangler.toml) restates them, and the web export
is byte-identical, so what production gets is a build that already ran on dev.
So dev can't be mistaken for production on a phone, the dev Worker dresses that
same export on the way out ([`dev-env.ts`](../apps/api/src/dev-env.ts)): it
serves the blue-receipt icons `pnpm icons` writes to `public/dev/` at the
ordinary icon URLs, and tags HTML `data-env="dev"`, which turns the
balance colours blue and orange. An already-installed dev app keeps its old home-screen icon until it is
reinstalled.

| | Branch | Worker | D1 | Holds |
|---|---|---|---|---|
| **Production** | `main` | `hajsik` | `hajsik` | Somebody's ledger. Never wiped. |
| **Dev** | `dev` | `hajsik-dev` | `hajsik-dev` | Disposable. Wipe it freely. |

**A group link is same-origin** — `https://<worker-host>/g/<id>#key`, and the
app syncs against the host it was loaded from. So these are two sealed worlds
with no flag to get wrong: a group made on dev can only ever reach `hajsik-dev`,
and the production log is unreachable from a dev session. That, not care, is
what keeps ["never wipe it again"](standing-instructions.md#product) true.

**`main` only ever fast-forwards.** Nothing is committed to it, so it is a
pointer at what production is serving, and releasing is the owner's — a button
on github.com → Actions → **Release dev to main** → *Run workflow*
([`release.yml`](../.github/workflows/release.yml)), which needs no laptop and
no token, or `pnpm release` from one.

**Both release only a commit dev has passed whole.** They pin `dev`'s tip, wait
for the run its push started, and refuse unless every job of it — the deploy
gate and the browser checks — concluded `success`
([`release-gate.mjs`](../scripts/release-gate.mjs)): a red `verify` gates
nothing on dev, but it does gate production. A cancelled job refuses too; a
re-run that went green counts. What was gated is what is pushed, even if `dev`
moves meanwhile. A bare `git push origin dev:main` skips the gate — don't.

`--ff-only` is the rail, not a formality: it refuses exactly when something
landed on `main` behind the branch's back, and the fix is `git merge main` from
`dev` once before releasing again. Because it holds, the branches never diverge,
there is no merge commit and nothing is ever merged *back*. Merging does not
consume `dev` — it keeps moving and is released again, as often as you like.

**Worker secrets are per-environment**, and dev has all three — a scan works
there, gate and budget included. One Turnstile widget
serves both: its domain list names each hostname, which is why the same site key
can ship in both builds. **Dev's scan budget is counted in dev's own database**,
so the global daily cap — the one number bounding the Gemini bill
([scan-worker.md](scan-worker.md#what-the-scan-costs)) — now exists
twice — though dev's key is free-tier AI Studio, so only production's spends
the Cloud credit.

### A schema change, from here on

**The database is finished, and wiping it is not on the table**
([standing-instructions.md](standing-instructions.md#product)). What is in D1
is somebody's ledger, and there is no other copy but the phones'.

So a schema change is **a new numbered migration that keeps what is there** —
`0002_*.sql`, then `0003_*.sql`. [`0001_init.sql`](../apps/api/migrations/0001_init.sql)
has been applied and is history: editing it changes nothing on the live
database (`d1_migrations` records it as done) while quietly disagreeing with
what is actually there, which is worse than either. Reach for `ALTER TABLE`,
or a new table beside the old one.

**Applying it is not part of the deploy.** `deploy.yml` builds and deploys and
never runs migrations, so `pnpm db:migrate` has to be run by hand — with a
token the owner pastes — in the same window as the push that needs it. Migrate
first when the new code requires the new shape, and write migrations that an
older Worker survives, because for a minute or two one will be serving them.

**Live at <https://bida.bid>** — a custom domain bound to the `hajsik`
Worker, which also answers on <https://hajsik.hajsik-api.workers.dev>. Dev is
<https://hajsik-dev.hajsik-api.workers.dev>. All three are permanent;
`workers.dev` subdomains don't expire while the Worker exists. **Production has
two hostnames, and anything keyed to an origin has to name `bida.bid`** — the
one people actually open. A Turnstile widget naming only the `workers.dev`
host refuses every scan on `bida.bid`.

The Worker and the D1 database are called `hajsik`, the project's old name, and
they keep those names. A Worker's name *is* its hostname, and a
group is a secret link to that hostname ([ADR-0003](decisions/0003-link-only-access.md)):
rename it and every link anyone has shared points at nothing. Renaming the D1
is worse — it creates an empty database beside the live one. Whatever the app
is called, these two names are addresses, not branding. A real `bida.` domain
is the way to change what people see; that is a redirect, not a rename.

### The `CLOUDFLARE_API_TOKEN`

`wrangler deploy` needs it in the environment. It lives as the
`CLOUDFLARE_API_TOKEN` GitHub Actions repo secret, used by
[`deploy.yml`](../.github/workflows/deploy.yml) — it is **not** in the repo
itself and must never be committed. A manual deploy from a session still needs
the owner to paste a fresh token; keep it in a scratch file outside anything
git-tracked, never in a git-tracked one.
[standing-instructions.md](standing-instructions.md#workflow).

## Cost tripwires

Recognise these if you ever propose one:

- Sending a full-resolution photo to the scan. It is downscaled on the phone
  first — ≤1024 px long edge, ≤200 KB
  ([receipt-scanning.md](receipt-scanning.md#the-shape)) — and the Worker
  refuses a body past `MAX_IMAGE_BYTES`.
- Folding the op log server-side per request (10 ms CPU → paid plan).
- Polling every few seconds instead of on focus/reconnect (100k req/day).
- Durable Objects for real-time — cheap, but not free-tier-free.
- Raising `SCAN_LIMITS.global` without doing the arithmetic: it is the only
  number that bounds the Gemini bill, at roughly $0.001 a scan
  ([scan-worker.md](scan-worker.md#what-the-scan-costs)). A hard
  project quota under it was declined — the owner watches the spend with
  billing alerts of their own, so the counter is the brake and they are the
  watch on it. Don't re-propose the quota; do keep the arithmetic honest.

## Gotchas

- **`actions/setup-node@v5` caches by itself**, running pnpm to find the cache,
  so a job that never installs pnpm (the release `gate`) says
  `package-manager-cache: false`.
- **A Google Cloud budget does not stop spend**; it emails. `SCAN_LIMITS.global`
  is the only hard brake ([Cost tripwires](#cost-tripwires)).
- **A Turnstile widget's secret is readable back** (`GET
  /accounts/:id/challenges/widgets/:sitekey`), so a second Worker reuses the
  widget without rotating. Editing one is `PUT` with the whole widget; `PATCH`
  answers 10405 on an account token.
- **A push made with the built-in `GITHUB_TOKEN` triggers no workflow**, which
  is why `release.yml` calls `deploy.yml` itself.
- **Wrangler environments inherit nothing.** `[env.dev]` restates `[assets]`
  and the D1 binding in full; a block left out is silently absent.
- **`run_worker_first` as a list names everything the Worker handles**:
  everything unnamed goes to the 404 page. A list without `/api/*` 404s the
  whole sync API, silently; `wrangler dev` and one `curl /api/health` catches
  it.
- `wrangler deploy --dry-run` accepts a bogus `database_id`;
  `wrangler d1 execute --file` swallows `SELECT` output (use `--command`); a
  Workers-only token fails D1 with a generic `code: 10000` — it needs "D1 -
  Edit".
- **`pnpm --filter @bida/api deploy` is pnpm's own command**, not the script.
  Say `run deploy`.
- Cloudflare env vars are runtime-only; `next build` reads the build
  environment, not Worker secrets.
- **`packages/core` imports siblings without an extension**: Turbopack has no
  `extensionAlias`, so a `./x.js` that is really `x.ts` fails the build — 400
  errors at once. `next dev` and the CI build agree now.
