# PWA

*For: anyone touching the manifest, `sw.js`, updates or installing. Part of the
[frontend](frontend.md) docs; why cache-first is safe is
[ADR-0004](decisions/0004-static-export-and-offline.md), and the iPhone's
half — a tab and a home-screen app that share nothing — is [ios.md](ios.md).*

`public/manifest.webmanifest` is linked by a script at the top of `app/layout.tsx`'s head, not by metadata — an iOS tab gets a different one there ([ios.md](ios.md#a-in-detail)): maskable icons,
`display: standalone`, and one ink `theme_color`/`background_color` — the
status bar and the splash screen, which is why they are ink rather than paper
and why `viewport.themeColor` repeats the same value rather than tracking the
theme (Gotcha below). The
three PNGs are rasterised from `design/brand/logo.svg` by `pnpm icons`, which
also copies that file to `public/logo.svg` for the top-bar mark to point at —
run it when the logo changes rather than editing any of the four (or the
notification badge it also draws, [notifications.md](notifications.md#gotchas)); the maskable
one draws the receipt at 72%, because a launcher crops to the central 80% and
the artwork as drawn crowded that circle's rim. The same run draws
`public/og.png`, the 1200×630 banner a pasted link shows, from
`design/brand/banner.svg` in the export's own JetBrains Mono — so it builds the
export first; the precache leaves the banner out. iOS ignores
manifest `display` entirely; `appleWebApp.statusBarStyle` is its lever, and it
is `"default"` so the page starts below the status bar (Gotcha below). The strip
that leaves above the page is painted from **body's background**, so at phone
width body wears the shell's own `--card`, and the installed app adds a fixed
6px `.statusbar` strip of it at the top — a banner's tint where one heads the
screen: that, not body, is what takes iOS's blur off the bar (Gotcha below).
`viewport-fit: cover` stays for the home indicator and a landscape notch, which
is why the `env(safe-area-inset-*)` padding matters.

Installing is also what makes the browser grant `navigator.storage.persist()`
(`lib/persist.ts`, called from `saveGroupKey` and on every start once the phone
holds a group, because the answer changes once the app looks established).
Without it IndexedDB is evictable ([architecture.md](architecture.md#gotchas)),
so the app asks to be installed too. `lib/install.ts` captures
`beforeinstallprompt` at module load — it fires once, early, and only that
object can open the install sheet later — and reduces the situation to
`installed | ready | manual | none`; iOS has no such event, hence `manual`.
`components/install.tsx` draws one card on the groups list and on each
ledger: Chrome's prompt on the `ready` branch, the iOS warning linking to
`/install` on `manual`, and, once `installed`, the notifications offer in its
place. Where it stands and what it says on each platform is
[ios.md](ios.md#the-card--the-groups-list-and-the-ledger). **It folds, it does
not dismiss** — persisting storage is worth the standing ask, and installing is
what ends it. Neither offer is made on a desktop — a mouse for the main pointer (`DESKTOP`,
`lib/first-frame.ts`), where nobody wants an icon or a buzz.

**A link to this app is nearly always sent in a chat**, so `metadata` in the
layout also carries Open Graph and Twitter tags for the card a chat app draws,
built by `lib/preview.ts`. They are static and say nothing about the group,
which they could not anyway: the secret is in the fragment and never leaves the
phone. `/join`, where every invite lands, swaps only the card's title for
`copy.app.invite` — the banner already says the name — and keeps "bida" in the
tab; `/split`, a quick split's link, does the same with `copy.app.split`. `metadataBase` is pinned to
`https://bida.bid` because a crawler has no page to resolve a relative URL
against and the build is byte-identical on both Workers
([hosting.md](hosting.md#dev-and-production)). **There must be no `og:url`** —
as a root-level default every route claims to be the site root, and Messenger
on iOS then delivers an invite as the bare origin, path and fragment gone.
Left out, a scraper uses the URL it fetched.

`public/sw.js` precaches the whole export — routes, hashed `/_next/static/`
chunks, *and* the `.txt` RSC payloads Next fetches on every in-app tap: a whole
route's (`/g.txt`), or its pieces (`/g/__next._tree.txt`, `…__PAGE__.txt`) —
registered from `components/register-sw.tsx`. **It does not cache `/api/*`** —
Dexie is the offline data layer, and a second cache over the same data gives
you two disagreeing sources of truth.

**A payload URL asked for as a *page* is redirected to its route.** Next 15's
router, when a payload fetch failed, handed the browser that fetch's URL —
`/g/claim.txt?id=…` — as a plain navigation, which served literally is a
screenful of `1:"$Sreact.fragment"`. Next 16 navigates to the route instead,
but a phone's history still holds such entries, so `sw.js` redirects a
document request for a payload of a precached route back to it, carrying the
`?id=` and dropping `_rsc` — a redirect rather than the shell served in place,
because back arrows are paths (`lib/nav.ts`). Any other `.txt` passes through:
the export ships the fonts' licence as one.

Everything precached is served cache-first, so a launch and every tap after it
paint without waiting on the network — **except the two pages a link from
outside opens**, `/join` and `/handover`, which are fetched fresh while online
and taken from the cache only when that fails (`FROM_OUTSIDE`). A phone runs
whatever build it last cached, and a link can be newer than that: a build from
before `/handover` opened an in-app browser's way out as a group with no key.
Their readers also ignore fields they don't know (`parseJoinLink`), so the
offline fallback opens a newer link too. The list and the cache name are stamped in
after the build by `apps/web/scripts/precache.mjs` — nothing to drift, no
`CACHE_VERSION` to bump. Next writes many payloads under two names (`/g.txt`
and `/g/__next._full.txt`, say); the list fetches each content once and
`COPIES` stores it under the others, a tenth of the download. A server
component's output is written into every route's payload, so the layout's icon
sprite and boot scripts are client components (`icon-sprite.tsx`,
`boot-scripts.tsx`) and ship once, in a chunk. Next's `noModule` polyfill is
left out: no browser with a service worker loads it. A new build copies each `/_next/static/` file an
earlier one already cached (the name is the content) and fetches only the rest:
routes and payloads name the build, so they always are. The three things that
make cache-first safe are [ADR-0004](decisions/0004-static-export-and-offline.md). Run `node
scripts/checks/offline.mjs` after touching either file: it walks every screen
with the network cut, then installs a deploy over a half-dead network, and a good one
across three open pages.

**A new build is taken as soon as it is safe, by itself.** `sw.js` calls
`skipWaiting` the moment the whole build is precached, rather than waiting for
the last client of the origin to close — on iOS Safari tabs and the browser
outlive what a person thinks of as quitting. Chromium tries that activation
once, so one landing while the old worker is busy stays waiting for good; the
page asks again every 5s while a worker waits (`nudgeWhileWaiting`). `activate` writes down **which build each open
window is running** (in memory and in the `bida-legacy` cache, since the browser
stops idle workers) and keeps every cache still spoken for: those pages go on
being served their own build, so their next tap can't mix an old router with a
new payload. A cache nothing is on is deleted — never `bida-pull`, which is data rather than a build ([sync.md](sync.md#the-pull-ahead)) — so the cost is one kept shell per
window somebody left open, and a window that closes takes its cache with it.
Keeping only the newest other cache is not enough: two deploys later a page
further back is served a stranger's `/g.txt`.

Every window open when `activate` runs is written down, because none of them can
be on this build — which build they *are* on is the guess, and `null` is the
honest answer when nothing can answer for one: a cache evicted under it, or a
first build with nothing before it. Such a window is then **refused a payload**
rather than handed this build's. Next answers a build id that is not its own by
navigating to the *response's* URL, and a response out of a cache carries its
cache key, which for a payload is a bare path — one file answers every `?id=` —
so the group id is lost on the way. Refused, the router loads the page it was
headed for itself, `?id=` and all; the cost is that the window's next tap is a
full load rather than a routed one (Gotcha below).

**The app reloads itself onto a new build where nothing can be lost, never
mid-use.** `lib/update.ts` hears `controllerchange`: on the groups list,
untouched, it reloads at once; otherwise it waits for the app to come back to
the front (`mayReloadOnReturn`, never while hidden) — onto the list after any
absence, onto any other `reloadCostsNothing` screen (a ledger, balances…) only
after a minute away (`AWAY_MS`). A reload in the installed app is a relaunch,
splash and all: after a quick app switch, on a ledger, it reads as a crash;
after a minute it reads as having left. The list alone was too rare a door —
launches resume the last group (`lib/launch.ts`). On the two forms a reload
would throw away a draft that lives only in memory (`lib/draft.ts`), and on a
flow drop a step, so never there; nor anywhere while the screen is holding
something — an open dialog, a half-typed name, a search (`useHoldsWork`).
Every push moves the version, so a push of docs or tests is a new worker too;
a page reloads only if the worker's `app` — a hash of the source, version aside
(`scripts/app-hash.mjs`) — differs from its own, and otherwise stays on its build.
`reloadCostsNothing` is the one list of screens that hold
nothing only this page has, and the iOS carry reload — which cannot wait for a
list a newcomer never passes — is its other caller ([ios.md](ios.md#a-in-detail)).
`lib/update.ts` also re-checks `sw.js` on every resume (an installed app is
resumed far more often than it is launched) and records when
`navigator.serviceWorker.ready` resolves (`shellIsWarm`) — the only flag that
says the precache is done, since a worker that never claims a first visit leaves
`controller` null for the whole of that page's life. In between, **Settings › Version** shows the build and, when a
newer one is waiting, a Reload (`app/settings`) — no card anywhere else. `checks/offline` holds pages open across a
deploy: untouched, in use, and on a group through a quick and a long absence.

## A wiped database comes back

**Chrome can clear an installed app's IndexedDB, Cache Storage and worker
together and leave its localStorage** — seen three times on one Android 10
phone with `persist()` granted, which should rule eviction out; a cleaner app
is the likelier hand. So every phone keeps `bida.carry` — each held group's link and
who it is there, the iOS carry ([ios.md](ios.md#a-in-detail)) — and a start
that finds no key at all saves and claims what it holds, as an icon launch
would (`restoreCarried`, `components/carry-in.tsx`), before `KeepCarry` may
write the carry again: a database that came back empty would write it empty.
The ops come back from the server; only an edit never pushed is lost, and the
claim is a new device's. `/diag` prints `carry:` and the restore's
`carry.restore` note. Clearing site data takes localStorage too, so nothing
comes back that the person cleared on purpose.

## Gotchas

- **A cached response's URL is its cache key, not what was asked for.** Next
  reads `res.url` off a payload from another build and navigates there, so a
  precached payload sends a phone to a `/g` with no group. Every payload goes
  out as a constructed response (`asAsked`), which reads as the request's URL.
- **A waiting service worker waits on the whole origin.** One forgotten tab
  pins the old build — on iOS even past killing the browser — while incognito
  shows the new one. That is why the worker does not wait.
- **`caches.match` searches every cache in the origin**, and `controllerchange`
  fires before the new worker's `activate` deletes the old one, so an unscoped
  read serves the reload an old shell. Every read goes through `lookup()`;
  `checks/offline` plants a stray cache and fails on anything but a 404.
- **A page left on the old build breaks on its next tap**: Next refuses the new
  build's `/g.txt` and navigates to the bare route, dropping the group id.
  `sw.js` serves such a page its own build's cache until it reloads
  (`previousFor`).
- **An installed Android app's status bar is the manifest's `theme_color`,
  fixed at install**; `<meta name="theme-color">` only picks the icons' contrast
  over it. Adaptive tags give white icons on a paper bar, hence one colour, ink,
  in both. To tell layers apart, give each a unique colour and reinstall.
- **Never `black-translucent` on iOS 26** (WebKit bug 301108): an unreachable
  strip at the foot and a blur over the top bar. `"default"` avoids both.
- **The installed iPhone app blurs and dims under the status bar** unless a
  `position: fixed` element at least 6px tall sits within 4px of the top: then
  the bar wears its colour, unblurred. Body's background colours it but keeps
  the blur, and both status-bar meta tags are ignored (iOS 27, found by hand).
  Any fixed layer reaching the top — a dialog's scrim, the photo zoom — takes
  the bar over while open.
- **Next 16 asks for a route with `HEAD` before prefetching it** (a static
  export only). A worker that answers only `GET` sends each to the network, and
  offline no prefetch happens; `headFor` answers from the precache.
