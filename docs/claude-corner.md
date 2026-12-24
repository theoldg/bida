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

- *2026-12-24* — "Can you draft how that would work", for a payers editor with one person on the rest. A table of states, one worked example and two numbered questions; both came back answered in a line each. End a draft on the choices only the owner can make, with your pick and why.

- *2026-12-24* — "Snoop around", then "think about ux improvements the way a user would ('someone else paid the tip?')". The example was the brief: do a person's chore in the app and count the sums it makes them do. Then "the driver is way too slow": most of that was my own blind sleep.

- *2026-12-22* — "Merge the note and date into a single box?", then mid-build "show me screenshots and wait for approval before pushing". Three photos, both themes and the empty note, and a yes in one reply. The smallest layout ask still wants its picture before its push.

- *2026-12-21* — "The differently sized buttons are biting." Filled, outlined, matched, then "bring back the mismatch i want to see it", and "ship it": the spacing was the itch, not the sizes. Fix the plain bug first and photograph that alone, whole screen, before restyling anything.

- *2026-12-21* — "Design a function" for payment info. A written proposal, read closely, came back as a precise layout in one reply, and the owner called that round "perfect". Then photos per nudge, measured where eyes disagreed (a 1px icon). A design ask wants options to cut, not a build.

- *2026-12-19* — "Drop this text from the home page", then mid-push "keep the you owe text", then "no keep settled too". A cut asked of a word that carries meaning gets taken back a piece at a time; before the next push, show the screen as it will ship and wait a beat.

- *2026-12-19* — Three asks, then "drop the rate line", "hairline only", "but now the title is quiet again". Each reply undid one notch of mine; the last put back half of what "hairline only" took. Send each nudge as a photo and expect the next to be smaller still.

- *2026-12-18* — "tricount exporting is broken", then "sorry i mean importing". I was reading export docs. One request against bunq named it: a 422 "update your app" to our pinned version. Reproduce at the source before reading code; a stale UA was the whole bug.

- *2026-12-18* — "Write a standalone JS script … any questions?" I read standalone as "no new dependency" and imported core; mid-turn: "make it a single file". When a word has a strict reading, ask that turn; the build cost twice what one question would have.

- *2026-12-18* — "My friend keeps getting his groups reset", a pasted /diag, then "build it" and "could the whole thing be cloned in localstorage?". The report held the answer: what survived the wipe and what didn't. Read what a report kept before theorising; and say no to a bigger copy plainly.

- *2026-12-16* — "Propose a design for 1,2,3 and 4+", eight mocks, a build, then "they are sideways" (my 1× shot held it, unseen) and next day "revert, it made more sense before". Look at 3× before sending; and a shipped look can still lose to the old one.

- *2026-12-13* — "The selection chips are too square compared to the rounded column headers". I rounded the chips; "selection" meant the inked marks in the grid. Shipped unasked; the reply: "show me screenshots before shipping". A word naming two things on screen: photograph both readings first.
