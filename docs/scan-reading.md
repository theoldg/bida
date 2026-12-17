# What a scan reads

*For: anyone changing the prompt, the schema, or what the app does with an
answer. Part of the [receipt-scanning](receipt-scanning.md) docs; the grid the
line items go on is [who-had-what.md](who-had-what.md), and how the prompt
reaches the model is [scan-worker.md](scan-worker.md).*

## What the model decides, and what it must not

It reads. It doesn't compute — the one multiplication in the whole reading is
`lineMinor`'s, here, on figures the bill stated.

| It returns | Type |
|---|---|
| title | string → `description` — the merchant's name, minus the parts that aren't the name ("Bar Zahra - Sarl M. Benali" → "Bar Zahra"), plus two or three words of what was bought where the name alone wouldn't say ("Lidl - barbecue"). Nothing added when the merchant already says it, when the lines are too mixed, or when none are printed: a bare name beats a wrong guess. |
| total | plain decimal notation, `parseMinor()`-ready: `"42.50"`, `"1234.50"` — the model normalizes whatever separators the receipt prints, never local code. Only ever a figure the bill itself states: null where it states none, and never added up ([what a reading is checked against](#what-a-reading-is-checked-against)) |
| discounts | every deduction the receipt prints, one entry each — `{ label, labelEn, amount }`, the amount written **without** a minus sign — a loyalty deduction, a voucher, a two-for-one credit, whether it printed against one item or against the whole bill; empty when it takes nothing off. A note that a line's price *already includes* a discount ("Uwzgl. opust: -15,00 st. c 42,98") is not one |
| charges | every figure the receipt adds to the lines to reach its total, shaped like `discounts` — a service charge, a tip printed above the total. Never a tax |
| taxes | every tax the receipt prints, shaped like `discounts` plus `included` — the model's guess whether the prices already hold it. Only a guess: [the total decides](#tax-inside-or-on-top) |
| tip | a tip printed or written *after* the total ("+ Tip: 3.00" on a card slip), else null: a tip somebody has already decided. Outside the total, so `checkScan` reconciles without it; `normalizeScan` adds it to the amount, and it opens in the grid's and the typed bill's tip field ([who-had-what.md](who-had-what.md#tip-charges-and-discounts)) |
| currency | ISO 4217 if legible, else null |
| date | `YYYY-MM-DD` if legible, else null — trusted as printed, no date parser here. The date rule carries today's date (the Worker's UTC day, or the phone's on its own key) so a date printed without a year isn't given whichever year its weekday also fits |
| lineItems | `{ label, labelEn, amount, unitAmount, quantity }[]` — every row with a figure of its own in the amount column, and no other: a modifier, a set's part or a note printed without one is left out, not returned unpriced and refused as unreadable. Printed label (a label the printer wrapped over several rows is one item), English translation (null if already English; a shortening it can't be sure of stays as printed — "LikierSopMix" → "Sop liqueur mix", never a guessed "Sopot"), a count only when the bill actually states one (e.g. "2x", a qty column) — never inferred from repeated lines or defaulted to 1 — and one or both figures, in the same normalized notation as `total`. `amount` is what the whole line came to, which is what a till prints; `unitAmount` is the price of one, copied beside it where the till prints it, uncorrected, [for one purpose](#one-faded-figure), and `lineMinor` multiplies it by the count only where no `amount` came back |
| english | whether the bill is written in English — true clears every `labelEn` on it in `readBill`. Asked line by line, the model "translates" an English bill's shorthand ("Chkn wrap" → "Chicken wrap") and the translate toggle turns up with nothing to translate; asked once for the whole bill, it doesn't |
| error | a short, lightly humorous sentence if the photo isn't a receipt or is unreadable (e.g. "Too blurry — I've read tea leaves with better odds."), else null — every other field is null/empty when set. In Staś mode the same sentence, delivered as an insult aimed at the photographer ([scan-worker.md](scan-worker.md#staś-mode)) |

**Nothing comes back in the printer's capitals.** A till shouts every string it
prints, and the title, the line-item labels and the discount labels are all
written the way a name is written instead: "BAR ZAHRA" → "Bar Zahra", "POULET
ROTI" → "Poulet roti", keeping the casing a brand owns ("IKEA", "H&M",
"lululemon"). Nor in the till's VAT letters: the rate code a Polish or German
receipt prints after a name ("PIWO KASZTEL 4X0.5.A") is dropped from the label.
Those two are the only things the reading changes about a label —
the words, their language and their spelling are the receipt's, or the person
checking the grid against the paper is comparing two different bills.

**Both labels are kept**, `label` and `labelEn` together, all the way onto the
expense. The bill reads as printed everywhere by default, and the translation
icon in the who-had-what bar switches every line to English — the grid, each
person's copy of the bill on the entry screen, the link a quick split is
handed over as, and the names [typed over](receipt-scanning.md#typing-a-bill-in). It is drawn only where the model gave a translation on some
line (`hasTranslation`), so never on a bill it called English, and **saved with
the expense** (`receiptEnglish`): tapping it is an edit like any other, in the
history, and every phone reads that bill the way it was left. A line the model left untranslated keeps its printed label rather than
going blank. `billLabel` (`web/lib/scan/labels.ts`) is the only place either is
chosen; the draft's own labels are never overwritten, or splitting a line would
write the translation back as the bill's own words.

`normalizeScan()` in `packages/core/src/scan.ts` turns the rest into an
`EntryDraft` patch: `total` passes straight through as `amountText` — the
prompt already asks the model for `parseMinor()`-ready notation, so there's no
separator-guessing to do locally. Conversion to minor units stays where it
already is — `parseMinor` on save. The scan asks for no category: an expense
carries a `categoryId`, but nothing in the app makes a category or maps a name
to an id (Categories is deferred —
[product.md](product.md#deliberately-not-in-the-mvp)). Two prompt lines and a
schema property would add it.

Two fields the model doesn't get the last word on:

- **The currency** is uppercased and then has to pass `isCurrencyCode` — three
  ASCII letters, the only thing `Intl.NumberFormat` accepts. Anything else is
  dropped and the draft keeps the currency it had. Dropped, not repaired:
  clipping "USDT" to "USD" banks a number in a currency nobody named.
- **The date** becomes local midnight of the printed day, built from the
  `YYYY-MM-DD` parts — unless the printed day is *today*, which takes the
  moment of the scan instead, since that is roughly when you paid. Local
  midnight, not UTC: the app reads instants back in local time everywhere, so
  a UTC-midnight stamp files a receipt under the previous day west of
  Greenwich. `normalizeScan` takes that clock as an argument, like everything
  else in core, and returns `dateOnly` beside the stamp: the printed day is all
  a backdated receipt knows, and the entry carries that as a fact rather than
  leaving midnight to be read as an hour. The rule is not the scan's — an entry
  dated by hand onto another day loses its time the same way
  ([data-model.md](data-model.md#a-day-without-a-time)).

**Never the model's job:** arithmetic, the FX rate (frozen manually, ADR-0005),
who paid, or how it splits. It reads what's printed and leaves the ledger alone.

**A scan is a guess, and it defers to a person.** The title lands in
`description` only when that field is empty or still holds the *previous*
scan's title (`EntryDraft.scannedDescription`), so a rescan can correct
itself without renaming an expense somebody named. The adapting is the model's
— it holds the whole page, and the alternative is a local rule guessing at
which half of "Hotel Amira, 12 Rue Bab Doukkala" is the name. It is a title,
not a reading, which is why the field is `title` and not `merchant`: nothing
downstream treats it as the merchant of record.

**A scan never navigates.** Pushing to the who-had-what grid would make every
scan a commitment to itemise a bill somebody may only want the total off; the
grid is one tap away on the Items tab, and going is the person's decision
(ADR-0016). The tab's own complaint waits for a save attempt, the way the
missing amount does: a bill that read perfectly well should not be met in red.
Nor does a bill
with no lines claim that tab — there is nothing to assign, so it leaves the
split where it was. **Nor does one that has lines, if the tab moved while the
model read** (`tabAfterScan`, lib/draft.ts): tapping Evenly is a decision about
how this expense divides, and an answer landing two seconds later and dragging
the form back to Items overrules a person with a stale intention. Started from
Items and left there, it claims Items; started from `/g/scan`, which has no tab
bar to move off, it claims Items too. `/g/scan` is the near-exception: holding a filled draft
and no form to show it on, it hands over with `replace` (back from the form is
the ledger), and only if it is still on screen, since a scan outlives the
screen that started it. It seeds the draft under the key the form uses for a
blank expense, which is what makes the form adopt it rather than seed over it.

A scan always looks the entry's rate up again, for whatever currency and day
it settled on (`useEntryRate` watches the *draft*, not the act of picking, so a
scan from either screen reaches it); only a currency new to the group with the
feed out of reach opens the rate dialog
([ADR-0005](decisions/0005-money-and-currency.md)).

**Whether the photo is readable is the model's call too.** It sets `error` to a
short sentence — a light joke at its own expense, never the photographer's, that
still names what to re-shoot — instead of guessing at the other fields.
`scanReceipt()` throws `ScanRejectedError` carrying that sentence, and the form
prints it verbatim.

**Whether it adds up is not the model's call.** `checkScan` (core) is an
absolute arithmetic bar, and `scanReceipt` throws `ScanUnreliableError` at the
first thing it finds: a total it can't read (`no-total`), a line or an extra it
can't read (`unreadable-line`), or lines plus the charges less the discounts
missing the total by any amount, a non-positive total included (`mismatch`). No
tolerance: a bill the app can't reconcile prices the who-had-what grid against a
total the receipt never printed, silently.

**A mismatch is asked about, not refused.** "It doesn't add up" prints the
items' sum, the printed total and the difference on a slip — measured against
the reading nearest the total (`reconcile`), or a tax the model guessed wrong
would show as the gap — and offers three ways on: **Split the difference** fills
the form as a scan that added up would, plus a line named "Scanning error" for
the gap (a charge when the total is higher, a discount when lower), so the
printed total stands and the gap is shared like any charge, in sight on the bill
and in its history; **Edit items** fills the draft the same way without that
line, amount the items' sum, and opens the bill editor; **Scan again** just
closes, back to the screen's own doors. The gap is never closed silently: a
person saw it and chose. A total that can't be read, or a line, is still
refused (`copy.scan.problem`), with nothing to show. A deduction counted twice — once as a negative
line and once in `discount` — lands here too, which is the safe way for that
particular misreading to fail.

### What a reading is checked against

The bar above needs a total that is **evidence**: a figure the bill itself
stated. A till roll prints one, so a photograph with none is a cropped
photograph and is refused (`checkScan`). The model is never asked to supply
one: a model told the lines must equal the total closes the gap by adjusting a
line, and a bill that has been *made* to add up is the one error this function
cannot see.

#### Tax inside or on top

Whether a printed tax is already in the prices is the one judgement the model
kept getting wrong both ways — "Fuel includes GST" charged again, a bare "TXTL
2.30" dropped — and no prompt fixed one side without breaking the other. So it
reports every tax with its guess, and `reconcile` lets the printed total decide:
the model's own reading first, then every tax on top, then every tax inside,
and the first that comes to the total exactly is kept — the taxes on top become
charges, the rest are dropped. Never a mix the model didn't read: searching
subsets is how a bill gets *made* to add up. The two readings can't both match
unless the tax is nothing, so this adds no tolerance; with no lines to check
against, the guess stands.

#### One faded figure

A thermal till fades, and a washed-out 8 reads as a 6 to any reader — the
printout says 4.96 under "2 x 2.49". So a photograph returns the printed unit
price beside the printed line total, **each copied as printed, neither
corrected from the other**, and before `checkScan` the phone runs
`correctOneLine` (under each tax reading in turn, inside `reconcile`): when the lines miss the total, it tries each line whose
count × unit price disagrees with its amount, one at a time, and takes the
product only if that alone squares the bill to the cent. **At most one line**,
and only when exactly one would do; no combinations are searched. The stated
total is what vouches for the correction, so a bill that already adds up is
never touched, and a weighed line
("0.482 kg @ 2.99") has no whole count and is left as printed.

Two conditions of the *phone* are told apart from that, because neither has
anything to do with the photo and the generic message would send people back to
re-shoot a receipt that was fine: a `429`/`503` from Gemini throws
`ScanUnavailableError` ("Gemini is busy"), and — **scanning being the one act in
the app that needs a network** — an offline phone throws `ScanOfflineError`,
checked before the downscale and again on a rejecting `fetch`, which is the
captive portal `navigator.onLine` calls online. The words are `copy.scan.*`
([ADR-0033](decisions/0033-every-word-in-one-file.md)); `scanErrorText` maps
error to sentence. Anything else falls back to the generic message.

## Gotchas

- **A discount printed as already included is not a discount.** Rossmann notes
  "Uwzgl. opust: -15,00 st. c 42,98" under a line already net; listed, it comes
  off twice. The prompt quotes it in Polish: an English paraphrase lost to the
  note's own minus sign.
- **`mismatch` on a bill that plainly adds up means the photo was taken at an
  angle.** The shear pulls the amount column out of line with the labels, and a
  wrapped continuation row ends up taking an amount of its own — one line lost
  or one counted twice. Re-shot square-on, the same receipt reads fine, so the
  prompt describes a sheared page and the copy asks for the flatter photo.
  What the prompt must never carry is the arithmetic it is checked against: a
  model told the lines have to equal the total closes the gap by adjusting a
  line, and a bill that has been made to add up is the one error `checkScan`
  cannot see.
- **A rule written for one field governs one field.** A casing rule written
  for the *title* leaves every label in the till's capitals; one left last
  under a prompt opening "Transcribe" lost to every "as printed" above it. Give
  it its own rule, near the top, naming every field it covers.
- **Gemini writes a schema's properties alphabetically** unless it carries
  `propertyOrdering`: `error` came after the fields it empties, `total` after
  the lines it must not be summed from. `ordered()` lists them in schema order.
- **A model field that reaches `formatMinor` is a crash waiting to happen.**
  `Intl.NumberFormat` throws on anything but three ASCII letters, the form
  formats on every render — one "€" in the scan's `currency` white-screens the
  form.
