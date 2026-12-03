/**
 * App-shell precache — never the API: Dexie is the offline data layer, and a
 * cached `/api/*` would be a second, disagreeing truth (docs/pwa.md).
 *
 * All four are stamped in by `scripts/precache.mjs` from the files on disk.
 * Never hand-maintain a route list here: it drifts from the app.
 */
const REVISION = "__PRECACHE_REVISION__";
/** The source this build came from, version aside (scripts/app-hash.mjs). */
const APP = "__PRECACHE_APP__";
const ASSETS = ["__PRECACHE_ASSETS__"];
/**
 * `{ [url]: [urls with the same bytes] }`. Next writes one screen's payload
 * under two names and the root layout's under every screen, so a third of the
 * export is repeats: each is fetched once and stored under all its names.
 */
const COPIES = { __PRECACHE_COPIES__: [] };
const CACHE_NAME = `bida-shell-${REVISION}`;
const SHELL_PREFIX = "bida-shell-";
/** `{ builds: { [clientId]: cacheName | null } }` for open pages on earlier builds. */
const LEGACY = "bida-legacy";
/** The pull ahead's stash (docs/sync.md#the-pull-ahead); names shared with lib/db/stash.ts. */
const PULLS = "bida-pull";

/**
 * Next fetches RSC payloads on every in-app tap: a screen's whole
 * (`/g.txt?id=…&_rsc=…`) or its pieces (`/g/__next._tree.txt?id=…`). The query
 * is only app state, so payloads are matched on the path alone and the whole
 * app navigates from cache.
 */
function isPayload(url) {
  return url.pathname.endsWith(".txt");
}

/**
 * The screen a payload belongs to: `/g.txt` and `/g/__next.g.__PAGE__.txt` are
 * both `/g`, and the root's are `/index.txt` and `/__next._tree.txt`.
 */
function routeOf(url) {
  let path = url.pathname.slice(0, -".txt".length);
  if (/\/__next\.[^/]*$/.test(path)) path = path.slice(0, path.lastIndexOf("/"));
  return path === "/index" ? "/" : path || "/";
}

function routeWithQuery(url) {
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const query = params.toString();
  return routeOf(url) + (query ? `?${query}` : "");
}

/**
 * Never `caches.match`, which searches every cache: `controllerchange` fires
 * before `activate`, so a reloaded page would be answered from the previous
 * build's cache and drawn with pieces missing.
 */
function lookup(key, cacheName = CACHE_NAME) {
  return caches.open(cacheName).then((cache) => cache.match(key, { ignoreSearch: true }));
}

/**
 * This worker activates by itself, so pages booted on earlier builds are still
 * open, and their next tap asks for files only their build's cache holds.
 * `activate` records each open page's build (not just "the previous one") and
 * keeps those caches until the pages reload (lib/update.ts). Persisted, since
 * an idle worker can be stopped any time.
 */
let legacy;

function readRecord() {
  return caches
    .open(LEGACY)
    .then((cache) => cache.match("/legacy"))
    .then((res) => (res ? res.json() : null))
    .then((rec) => (rec && rec.builds ? rec : { builds: {} }))
    .catch(() => ({ builds: {} }));
}

function legacyRecord() {
  legacy ??= readRecord();
  return legacy;
}

/**
 * The cache an earlier-build page is answered from: a name, `null` when that
 * build's cache is gone, or `undefined` for a page on this build.
 */
async function previousFor(clientId) {
  if (!clientId) return undefined;
  const { builds } = await legacyRecord();
  const cache = builds[clientId];
  if (cache === undefined || cache === CACHE_NAME) return undefined;
  return cache;
}

/**
 * A page on an earlier build gets its own payload, or an error — never this
 * build's. The router's `catch` falls back to the URL it asked for.
 */
async function payloadFor(url, request, clientId) {
  const previous = await previousFor(clientId);
  if (previous !== undefined) {
    const own = previous && (await lookup(url.pathname, previous));
    return own ? asAsked(own) : Response.error();
  }
  return asAsked(await cacheFirst(url.pathname, request, clientId));
}

/**
 * A payload answered under the URL it was asked for. Next hard-navigates to a
 * foreign-build payload's `res.url`, and out of a cache that is the key — a
 * bare path, the group gone. Which build a page runs is a guess (`activate`),
 * so this is what keeps a wrong one from landing on "missing its password": a
 * constructed response has no URL, and the page reads the request's.
 */
function asAsked(res) {
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/**
 * The two pages a link from outside opens — an invite, an in-app browser's way
 * out. Fetched fresh when online, so a link runs the build that wrote it and
 * not whatever this phone last cached, which may predate the link's format;
 * the cache answers only when the network can't (docs/pwa.md).
 */
const FROM_OUTSIDE = /^\/(join|handover)(\.html)?$/;

async function fresh(request, fallback) {
  try {
    const res = await fetch(request);
    if (res.ok) return res;
  } catch {}
  return fallback();
}

async function cacheFirst(cacheKey, request, clientId) {
  const previous = await previousFor(clientId);
  if (previous) {
    const old = await lookup(cacheKey, previous);
    if (old) return old;
  }
  const cached = await lookup(cacheKey);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(cacheKey, res.clone());
  }
  return res;
}

/**
 * In a static export Next 16 asks for a route with HEAD before prefetching it,
 * to see whether it is redirected. Passed through, every prefetch waited on the
 * network first, and offline none happened at all.
 */
async function headFor(url, request) {
  const cached = await lookup(url.pathname);
  if (!cached) return fetch(request);
  return new Response(null, { status: cached.status, headers: cached.headers });
}

/** Stores each fetched file again under the names that share its bytes (`COPIES`). */
async function storeCopies(cache, copies) {
  for (const [url, names] of Object.entries(copies)) {
    for (const name of names) {
      const res = await cache.match(url);
      if (res) await cache.put(name, res);
    }
  }
}

/** Returns the URLs that failed. */
async function addAll(cache, urls) {
  const failed = [];
  for (let i = 0; i < urls.length; i += 12) {
    const batch = urls.slice(i, i + 12);
    const results = await Promise.allSettled(batch.map((url) => cache.add(url)));
    results.forEach((r, j) => r.status === "rejected" && failed.push(batch[j]));
  }
  return failed;
}

/**
 * Copies `/_next/static/` files an earlier build already holds — their names
 * carry a content hash, so same URL, same bytes. Without it every deploy
 * refetched the whole app on every phone. Returns what is left to fetch.
 */
async function reuseFromEarlierBuilds(cache, urls) {
  const earlier = await Promise.all(
    (await caches.keys())
      .filter((k) => k.startsWith(SHELL_PREFIX) && k !== CACHE_NAME)
      .map((k) => caches.open(k)),
  );
  const left = [];
  for (const url of urls) {
    let hit;
    if (url.startsWith("/_next/static/")) {
      for (const old of earlier) if ((hit = await old.match(url))) break;
    }
    if (hit) await cache.put(url, hit);
    else left.push(url);
  }
  return left;
}

/**
 * All-or-nothing, with one retry: this worker activates the moment it installs,
 * and a precache with holes would replace a complete one. A failed install
 * leaves the running worker alone.
 *
 * It never waits for the last client to close: one forgotten tab (iOS keeps
 * them alive) would pin a phone on an old build indefinitely.
 */
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const missing = await addAll(cache, await addAll(cache, await reuseFromEarlierBuilds(cache, ASSETS)));
      if (missing.length) {
        // Or the next `activate` mistakes this half-filled cache for a real build.
        await caches.delete(CACHE_NAME);
        throw new Error(`precache incomplete: ${missing.length} of ${ASSETS.length} missing`);
      }
      await storeCopies(cache, COPIES);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("message", (event) => {
  // Sent by a page whose new worker stalled in waiting (lib/update.ts), and by older builds' offer.
  if (event.data && event.data.type === "skip-waiting") self.skipWaiting();
  if (event.data && event.data.type === "clients" && event.ports[0]) {
    event.waitUntil(describeClients(event.source, event.ports[0]));
  }
});

/**
 * Every open copy of the app, for /diag — and `app`, for a page deciding
 * whether this worker is worth reloading onto (lib/update.ts). For /diag: a frozen background tab holding a
 * lock is the prime suspect for a database that stops answering. Paths only,
 * since the report gets pasted into messages.
 */
async function describeClients(source, port) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  port.postMessage({
    build: REVISION,
    app: APP,
    clients: all.map((c) => ({
      self: !!source && c.id === source.id,
      path: new URL(c.url).pathname,
      visibility: c.visibilityState,
      focused: c.focused,
      lifecycle: c.lifecycleState,
    })),
  });
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const [keys, open, before] = await Promise.all([
        caches.keys(),
        self.clients.matchAll({ type: "window", includeUncontrolled: true }),
        readRecord(),
      ]);
      // `caches.keys()` is in creation order: the newest other shell is the
      // best guess for a page we have not met.
      const newest = keys.filter((k) => k.startsWith(SHELL_PREFIX) && k !== CACHE_NAME).pop() ?? null;
      const builds = {};
      // Every open window booted before this worker. `null` where the guess
      // points nowhere: `cacheFirst` would otherwise hand it this build's payload.
      for (const client of open) {
        const cache = before.builds[client.id] ?? newest;
        builds[client.id] = cache && cache !== CACHE_NAME && keys.includes(cache) ? cache : null;
      }
      const rec = { builds };
      legacy = Promise.resolve(rec);
      const store = await caches.open(LEGACY);
      await store.put("/legacy", new Response(JSON.stringify(rec)));
      const keep = new Set([CACHE_NAME, LEGACY, PULLS, ...Object.values(builds).filter(Boolean)]);
      await Promise.all(keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k)));
    })(),
  );
});

/**
 * A notification another phone wrote, already decrypted: `{ title, body, url,
 * tag }`. Something is always shown — iOS revokes a subscription that stays
 * silent. `tag` is the group id, so a group's latest replaces its last.
 */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Unreadable: the default title still shows something.
  }
  const title = typeof data.title === "string" && data.title ? data.title : "bida";
  const tag = typeof data.tag === "string" && data.tag ? data.tag : undefined;
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag,
      // A replacement is news, so it buzzes again. Chrome refuses `renotify` without a tag.
      renotify: !!tag,
      // The status bar's glyph; without it Android shows the browser's own.
      badge: "/notify-badge.png",
      // Blank: the app icon would repeat the badge, and no icon draws a grey letter.
      icon: "/notify-blank.png",
      data: { url: sameOriginPath(data.url) },
    }),
    tag
      ? pullAhead(tag)
        .catch((err) => `failed: ${err && err.message ? err.message : String(err)}`)
        .then((outcome) => notePull(tag, outcome))
        .catch(() => undefined)
      : undefined,
  ]));
});

/**
 * Pull the notified group and stash the sealed answer for the app to apply
 * before it draws (`applyStash`). Never the only copy: a lost stash leaves the
 * ops to the ordinary pull. Resolves to what happened, for `notePull`.
 */
async function pullAhead(groupId) {
  const cache = await caches.open(PULLS);
  const base = `/pull/${encodeURIComponent(groupId)}`;
  const found = await cache.match(`${base}/cursor`);
  if (!found) return "no cursor";
  const cursor = await found.json();
  if (typeof cursor.token !== "string" || typeof cursor.since !== "number") return "bad cursor";
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/ops`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cursor.token}` },
    body: JSON.stringify({ ops: [], since: cursor.since }),
  });
  if (!res.ok) return `http ${res.status}`;
  const text = await res.text();
  await cache.put(`${base}/ops`, new Response(text, {
    headers: { "Content-Type": "application/json" },
  }));
  let count = "?";
  try {
    count = String(JSON.parse(text).ops.length);
  } catch {
    // The page opens it, or not; the count is only for the note.
  }
  return `${count} ops`;
}

/** The pull ahead's own notes, for /diag; names shared with lib/db/stash.ts. */
const PULL_LOG = "/pull-log";
const PULL_LOG_KEEP = 8;

/**
 * One line per pull ahead, newest last: nothing the worker does reaches the
 * page's timeline, and without this a report cannot say whether a notification
 * pulled at all. Read-modify-write, so two landing together can lose a line.
 */
async function notePull(groupId, outcome) {
  const cache = await caches.open(PULLS);
  const found = await cache.match(PULL_LOG);
  let notes = [];
  try {
    notes = found ? await found.json() : [];
  } catch {
    // A torn log starts again.
  }
  if (!Array.isArray(notes)) notes = [];
  notes.push({ at: Date.now(), group: groupId, outcome });
  await cache.put(PULL_LOG, new Response(JSON.stringify(notes.slice(-PULL_LOG_KEEP)), {
    headers: { "Content-Type": "application/json" },
  }));
}

/** A notification must never open another site. */
function sameOriginPath(url) {
  if (typeof url !== "string") return "/";
  try {
    const parsed = new URL(url, self.location.origin);
    return parsed.origin === self.location.origin ? parsed.pathname + parsed.search : "/";
  } catch {
    return "/";
  }
}

/**
 * The open app moves itself (components/register-sw.tsx): `client.navigate` is
 * a full load, and a tap on every notification read as the app reloading. A
 * page that doesn't answer — another build's, or frozen — is navigated as before.
 */
function routedIn(client, url) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 1000);
    channel.port1.onmessage = () => { clearTimeout(timer); resolve(true); };
    try {
      client.postMessage({ type: "open", url }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const client = open.find((c) => "focus" in c);
      if (client) {
        await client.focus();
        if (!(await routedIn(client, url)) && "navigate" in client) await client.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" && request.method !== "HEAD") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  // The crop model is versioned in its path: the HTTP cache keeps its 2.5 MB across deploys.
  if (url.pathname.startsWith("/scanic/")) return;

  if (request.method === "HEAD") {
    event.respondWith(headFor(url, request));
    return;
  }

  // A payload opened as a page is a screenful of RSC: Next 15 navigated to one
  // when a tap's fetch failed, and a history entry from then still can. Sent to
  // its screen, query kept (`?id=` is the group); only a screen, so a real
  // `.txt` like the font licence opens as itself.
  if (request.mode === "navigate" && isPayload(url) && ASSETS.includes(routeOf(url))) {
    event.respondWith(Response.redirect(routeWithQuery(url), 302));
    return;
  }

  if (isPayload(url)) {
    event.respondWith(payloadFor(url, request, event.clientId));
    return;
  }

  if (request.mode === "navigate") {
    // A miss with no network: the front door beats the browser's error page.
    const cached = () => cacheFirst(url.pathname, request).catch(() => lookup("/"));
    event.respondWith(FROM_OUTSIDE.test(url.pathname) ? fresh(request, cached) : cached());
    return;
  }

  event.respondWith(cacheFirst(request, request, event.clientId));
});
