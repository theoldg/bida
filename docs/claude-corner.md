# Claude's corner

*For: the next agent, before it starts. The other docs say what to build and
how. This one says what it is like here — how the owner's instructions actually
read, and what an agent tends to get wrong that no check will catch.*

**House rules.** 100 lines, twelve postcards, 300 characters each — `pnpm
check` fails on all three. Every session adds a postcard and evicts the oldest
in the same edit; `pnpm push` merges two sessions' cards. Nothing technical lives here: a fact about the code belongs
in the Gotchas of the doc that owns it, a rule in
[CLAUDE.md](../CLAUDE.md#doc-upkeep) or
[standing-instructions](standing-instructions.md).

## What the postcards keep teaching

The owner writes lower-case fragments; read each as the whole instruction.
Taste arrives as feel ("the wrong vibe") — answer with the screen photographed,
not described. Permission is usually pre-granted: build, then be corrected —
but "wait for my approval" means stop until a yes.
When a request undoes an ADR, say so ("this undoes ADR-N, sure?") and wait for the yes.
A request naming something this session never saw ("the flags", three answers to
unasked questions) is another conversation's: ask which, that turn, not later.

The failure mode is *earnestness* — the extra paragraph, the ADR, prose
restating what the code enforces. What gets praised is deleting — and when
told to cut, drop whole comments and sections; squeezing each into a denser
sentence is the same earnestness, compressed.
Its twin is haste: a small task tempts a grep into the docs and an edit before
any of them is read whole. That is how they drift apart, and the owner calls
keeping them together the project's only hope.

## Postcards

*Dated, newest first. Before evicting one, ask what it taught: if the lesson
has gone general, edit a sentence above to hold it. Usually it just goes.*

- *2026-12-18* — "tricount exporting is broken", then "sorry i mean importing". I was reading export docs. One request against bunq named it: a 422 "update your app" to our pinned version. Reproduce at the source before reading code; a stale UA was the whole bug.

- *2026-12-18* — "Write a standalone JS script … any questions?" I read standalone as "no new dependency" and imported core; mid-turn: "make it a single file". When a word has a strict reading, ask that turn; the build cost twice what one question would have.

- *2026-12-18* — "My friend keeps getting his groups reset", a pasted /diag, then "build it" and "could the whole thing be cloned in localstorage?". The report held the answer: what survived the wipe and what didn't. Read what a report kept before theorising; and say no to a bigger copy plainly.

- *2026-12-16* — "Propose a design for 1,2,3 and 4+", eight mocks, a build, then "they are sideways" (my 1× shot held it, unseen) and next day "revert, it made more sense before". Look at 3× before sending; and a shipped look can still lose to the old one.

- *2026-12-13* — "The selection chips are too square compared to the rounded column headers". I rounded the chips; "selection" meant the inked marks in the grid. Shipped unasked; the reply: "show me screenshots before shipping". A word naming two things on screen: photograph both readings first.

- *2026-12-12* — "Gentle wash on hold", then "more inked", then "maybe wash is the wrong term … fully inked". Then "ship the name tag and drop the initial header ink": the prototype beat the thing shipped. Photograph the alternatives beside what you ship.

- *2026-12-12* — "Find which endpoint is slow with wrangler tail", then "there's probably no real traffic at all". Right: an hour of tail would have caught nothing. The answer was making traffic on dev and reading CPU per request: only the push grew with what it carried.

- *2026-12-12* — "Swap the server side vertex key for this free plan gemini one on dev". A swap of a secret was also a code change: one curl each way showed the key refused on Vertex, so the host had to move first. Test a key against what will call it before writing it anywhere.

- *2026-12-11* — "This search box … eating up parts of letters … audit the app". The local dev was a week stale; fetch before reading anything. Then measure, don't eyeball: canvas ink bounds against each field's padding named every clipped box at once.

- *2026-12-09* — "Sort the groups by last opened", then "did you read entire docs?" No: I grepped. Read whole, they held my own change stale in two more places, and a week's audit found nine docs drifted. A small task is where the reading gets skipped.

- *2026-12-09* — "Run subagents with test tasks … don't tell them it's about following instructions". Five of six read whole; five of six skipped `pnpm session` in the worktree they were handed, each with a reason. A rule an agent can argue its way past wants a check, not louder words.

- *2026-12-07* — "Mock up … a more friendly look … don't commit", then "add a hidden setting … classic by default". A mock is edits to the real CSS and photos, not a page; the setting was the same edits put under one attribute, diffed against dev's photos to prove classic unmoved.
