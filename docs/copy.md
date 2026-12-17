# Every word, in `lib/copy.ts`

*For: anyone writing or changing words a person reads, in English or Polish.
Part of the [frontend](frontend.md) docs.*

Screens import `copy` and hold no literal a person can read — `aria-label`,
`placeholder` and `title` included; `pnpm run rules` fails a build that types
one back in ([ADR-0033](decisions/0033-every-word-in-one-file.md)). Say it once
and say it short: the screen already shows the amount, the name and the button,
so the sentence beside them carries only what they can't. No em dashes in copy,
ever (the owner: they read as machine-written); `copy.none`'s lone dash, a
blank figure, is the one exception, and `rules` enforces both halves.

**Polish is `lib/copy-pl.ts`**, translated with the owner a section at a time;
`"???"` is a line not yet done. It is reached only from the Language
switch in `/diag`'s secret settings, which writes `bida.lang` and reloads, since `copy` is picked once as the
app loads. That load is a hydration mismatch: the export is prerendered
in English, so React finds text it did not write (error #418) and renders the
page again on the client; shipping Polish means choosing it before React runs. Every page is a client component (`rules`): a server one is prerendered in English and never drawn again, so no switch reaches it. A Polish sentence can't always take a value English hands it (a name
in another case, a past tense with a gender), so a string that needs a
different argument changes its signature in both files.

Dates are words too: `lib/format.ts` spells them from `copy.time` (the app's
own names, a 24-hour clock, `monthsOf` for a month inside a date), never
`Intl.DateTimeFormat`, or a French phone reads "sam. 5 avril" under
"Yesterday". Money still follows the phone's locale.

A string whose wording depends on which way the entry runs is `Voiced<T>` —
`{ expense, income }`, keyed by the entry's kind. Money going out is *paid* and
money coming in is *received*, and a screen that switches only its title
describes the entry the person is not looking at. Every sentence on
`/g/payers` is voiced, as are the history's payer lines.
