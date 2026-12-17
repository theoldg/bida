# Who had what

*For: anyone changing the grid a bill is divided on, or how its tip, charges
and discounts spread. Part of the [receipt-scanning](receipt-scanning.md) docs;
the UX rulings are [ADR-0016](decisions/0016-receipts.md), and the reading the
grid starts from is [scan-reading.md](scan-reading.md).*

## The grid

`normalizeScan` uses none of `lineItems`, `charges` or `discounts`. `/g/entry/items` does —
reached by tapping the Items tab's button — "Edit who-had-what" once every
line has somebody (`billAssigned`), "Assign who-had-what" until then, Save
refusing on it —
building the grid that becomes a `receipt` split — its own mode, which is why
no screen has to ask a second field whether a split came off a bill
([ADR-0016](decisions/0016-receipts.md)). The screen is **one scroller**: who
was there, the grid and the running per-person totals pass through it together,
and what is held back is what you are working against — the row of initials
across the top and the column of names down the left, so neither a column nor a
row can go anonymous on a bill that outruns the screen in both directions. The
chips are set once before anything is assigned and the totals are read at the
end, so freezing either costs the grid height it needs more (at eight people
on a 360×640 phone, over half the screen). Only Done stays put, being the way
out: docked (`.whodock`), under the totals while the bill fits and at the foot
once it scrolls. Column widths are declared in a `<colgroup>` under `table-layout: fixed`,
never measured from the cells, or every dot moves each time a run is opened;
the table carries a `min-width`, or the columns are squashed below their
content rather than overflowing the scroller. The frozen name column needs an
opaque background restated wherever a row state sets one (`tr.part td` outranks
`.itemlabel`), or a translucent band paints twice down the names. Prose sharing
the scroller is `width: 100%` plus `position: sticky; left: 0` — inside a
scroller that is the *visible* width, so it is one screenful, pinned; a sentence
in a `colSpan` cell would wrap at the table's width instead.
The last chip still lit is disabled: somebody is always there. A finger
resting 100ms on a cell raises the person's name over it (`WhoTag`), so a
scroll starting sooner raises none; a tap raises one anyway, held for a beat
and then faded, each tap's its own so quick ones overlap. One that would run
off the edge is pulled in, its tooth still over the cell — the press tile is under the thumb, so *whose tick
was that* is said above it. Inking the column's initial was tried and
dropped: it answered where the eye wasn't. A member removed since the bill was saved has no chip, and leaves it.
A quick split's chips press nothing and have no eyebrow (`fixedTable`): its
people are changed on `/quick` behind, so they are only the key to the
initials, drawn flat. Back there keeps the ticks; somebody taken off the list
takes theirs.
A new table starts on whoever stayed the bill's night, as Evenly does
([entry.md](entry.md)), with "Based on “…”" under the chips until one is
pressed; on everyone where no stay reaches it. **Nothing starts assigned**: ticking what you
had is the work, so the grid asks for it rather than handing you a bill already
split evenly to untick your way out of. **A tap on the line itself — the name
and amount — is everybody, or nobody**: the two answers a whole row of a bill
usually wants (a shared bottle; a dish that turns out to be one person's), in
one tap rather than one per column. It overwrites whatever was there, because a
control meaning "all of them" cannot also mean "all of them, except what you
already said", and a second tap puts it back to nobody. It takes a folded run
whole, portions and all — including one somebody is split across, which a
*cell* refuses, since the ambiguity there is which portion the tap meant and a
line has none. Done is never held grey: pressed on a bill
with a line nobody has been given, it refuses — every unassigned line's name and
amount bloom, the grid scrolling to the nearest of them first unless one is
already wholly in view, the button is spent for that travel and the flash — and
the sentence saying why appears in the dock over Done, a red band like the entry
form's, flashing with the lines, until the last line has somebody
([refusals.md](refusals.md#a-refused-action-points-first)). It waits for that press because on
arrival nothing is assigned yet, and a red line printed then scolds a grid for
being untouched.

## A repeated line is portions

**×N never edits the bill.** A printed "Salad ×2" is split into portions as
the bill arrives (`unfoldAll`) — there have to be rows before there is anything
to assign — and a bill saved before that is split as the grid opens. The
button only opens and closes a *view* of them (`foldedLine`), and the history
reads a bill as printed (`printedBill`), so a split line is never "6 items → 7
items". So folding
never throws away which portion was whose, and cannot move a cent
either: three portions of 5.67/5.67/5.66 shared two ways do not round like one
17.00 line. A folded run whose portions went to different people wears the
split mark on everyone who had any of it, and a tap on one of those cells opens
the line rather than guessing which portion it meant — the run is scrolled into
view whole and the tapped column is pointed at
([design-system.md](design-system.md)). One mark for every share, not a count:
a pip a portion (`design/split-mark/`) was built and taken back, the plain pair
reading better; the icons are kept for a later use. A run nobody is split across is the
single line it is drawn as, and edits like one: the tap lands on every portion.
A restored draft opens with every run folded, which is the compact reading of
it. A line of more than `MAX_PORTIONS` (100) is never split: it stays one row
wearing its ×N, shared like any other line.

## Tip, charges and discounts

**Tip, charge and discount are one family — `BillExtras`.** They are the lines a
bill charges for that nobody ordered, so none of them can be ticked for on the
grid: each is spread across everyone at the table in proportion to what they
*did* order, and the discount is the one that comes off. A **charge** is what
the bill adds to its lines — service, tax on top, a tip printed above its total — kept as a
named list (`receiptCharges`); an older bill's single unnamed `receiptTax` reads
as the first of them. `readBill` (core) gathers every deduction into
`discounts` first, wherever it arrived — a negative line item, a negative
charge, the field itself — so the arithmetic downstream sees positive lines and
a list of figures that come off, and never a sign to get the wrong way round.
**The tip is the table's, unless the bill shows one already decided**: a tip
written after the total arrives in the field, and otherwise it starts empty, so
a printed service charge isn't mistaken for a tip already decided. It is typed
on the grid or over the total of the [typed bill](receipt-scanning.md#typing-a-bill-in)
— one field, two places to reach it. Charges and discounts are drawn on the
grid as rows with no cells (`copy.items.extra`), and a caption under them says
so — naming only the kinds this bill actually has (`copy.items.extraNote`). It
sits in the table rather than in the footer below it, because it explains
those rows and the footer's line is what to do next. Neither is edited here:
the typed bill is where a misread one is fixed, or an item read as one.

**Deductions and charges are kept apart, not summed.** They divide identically
either way, so this is for the reader: "Discounts −9.25" cannot tell a
two-for-one from a loyalty card. Several of a kind collapse into one row
("Discounts", "Charges") wearing the same `×N` the repeated items wear, and
open into the names the bill printed — display only, since the rows aren't
assignable either way. Each person's own copy of the bill names
them one by one too (`billCharges`, `receiptBreakdown`).

Proportional is the reading [ADR-0016](decisions/0016-receipts.md) settles on,
and the argument is "buy 1 get 1 free" — ham pizza 10, cheese pizza 8,
discount 8. The credit exists because *both* pizzas were
bought, so giving all of it to the cheaper one leaves the other person paying
full price for a promotion their order created. Pro rata (5.56 / 4.44) is the
same rule a whole-bill loyalty deduction follows, scoped to what it came off,
which is why the code has one rule and not two. A whole-bill discount, pooled
this way, leaves every ratio between people exactly where the items put them —
it is only the total that moves. The grid has no way to say whose a particular credit
is; if per-item scope is ever wanted, the seam is `readBill`: stop pooling, and
give a deduction the lines it came off.

`quantity` never multiplies anything — `amount` is already the line's printed
total. It says how many portions that line is **unfolded** into, and — with
the number of people on the row — how much of it each of them had.

## The bill, read back

The grid is kept on the expense, so the entry screen can read it back:
`receiptBreakdown` returns the split weights *and* the lines they were summed
from, and each person's row on a scanned expense opens onto their own copy of
the bill — "Beer ×2", "Fries ×1 1/2", "Tagine ×1/3", a whole one bare (`lineQty`), then the charges and the tip,
muted, below what was ordered. Nothing is ruled or washed anywhere in it: not
between the people, not between a person's items and their extras, because a
name, a figure and a shift to muted ink already say where one thing ends. Each
line carries a printed bill's dotted leader out to its figure. It is the same
reading a quick split ends on (ADR-0035), where nothing folds — the answer is
the bill — and each total, the figure somebody types into a bank app, copies
with a tap, the small copy glyph left of it so totals and lines keep one column. Weights and lines come out of one pass, so a row and the lines
under it cannot disagree.

## A split by days

A rental, counted by the night and called days on every screen, is the same kind of screen
with a calendar in place of a bill: `/g/entry/days` (`components/stay-grid.tsx`),
reached from the Days tab, which only reads the stay out (each person's days
and share) over the way in, which counts nothing: the rows already do. It wears the grid's own parts: the
chips with their initials (who stayed at all), the initials over the columns,
a row a night with what one head paid that night under its date ("÷3 · 57.14"),
the totals under the table, Done docked. A stay is one ink bar down its column,
crossing the rules, with a grip at each end. A row's middle is that night: a bar starts there, and its last night runs on into the morning below —
where its end is held — so the stay ends on a departure row of its own, a date
with no night to pay for.

**Only an end drags** (`dragStayEnd`), and a finger only once it has rested
on one (`DRAG_HOLD_MS`, 300ms, under a row menu's 500): a grid this tall is
scrolled far more than it is painted, and a finger moved past `SLOP_PX` before
then is a scroll. Its column washes in over the hold as a held row's does,
never a flash, and stays while the end is carried; picked up, it ticks and the
page's scroll is refused, as a row's held menu does. Carried into a band at the
grid's top or bottom (`EDGE_PX`), it scrolls the grid on frames while the finger
rests: slow as it enters, to aim at a row, quickening past the edge, eased in
so a finger arriving deep doesn't throw it, and not at all for an end picked
up in a band until the finger moves; a mouse picks it up at once, and
its unmoved press is still a tap. A tap anywhere else flips one night. **A touch drag ends in no click**, where a
mouse's ends in one on its first cell, so the click after a drag is swallowed
for a moment, never by a flag left waiting: that flag ate the next tap. A total opens that person's dates to type, the
way in for a month-long stay nobody wants to drag: dates outside the stay widen
it, with nobody else on the nights added. A date changed keeps who was there on
every date still in range, and the nights it adds start empty — or as they
were, for a night this screen dropped and gets back; only a stay nobody has
chosen in yet (everyone, throughout) fills them with everyone. A night nobody stayed is refused on Done
as an unassigned line is, and in the form's dock ("Nobody is there on Fri 15
May"): its cost would otherwise fall on everyone else, unasked.

**Read back**, a saved stay's rows on the entry screen open as a bill's do
(`MemberBill`), to the sum the share is (`stayLines`, `lib/stay-bill.ts`): a
line per head count, "3 days ÷3 · 66.67 … 200.01" — the calendar's own
caption, and the figure exactly nights × it, so every line checks by hand. The
split rounds once over the whole stay, so what the lines miss of the share is
a "rounding" line of its own, never a cent hidden in one of them. The heading
carries the price a day. Under
the rows, Details opens `/g/entry/stay`: the calendar read-only, its head the
editing one's controls held `inert`, so Edit opens onto the same picture. Edit
seeds the draft from the saved entry on the tap and goes straight into the
calendar (`&from=stay`) — never through the form, which flashed by and left a
stop for Back — whose back climbs to the details and whose Done is Save,
writing the entry itself.

The arithmetic is core's ([data-model.md](data-model.md#splits--the-only-tricky-arithmetic)).

## Gotchas

- **`receiptItems.length` is not how many items the bill has.** A line of
  several is kept as portions, so "Salad ×2" is two rows; say a count with
  `printedBill`'s lines, never the array's length.
- **What a bill is worth is asked of `receiptBill` or, saved, `savedBill`
  (lib/draft.ts), never of `receiptBreakdown` under them.** Dividing a line
  leaves a remainder cent, and only `tiebreakSeed` says whose it is, and a
  screen choosing its own seed quotes a cent the form then saves on someone
  else. The wrappers take the rows and name the seed themselves, so a caller
  cannot get it wrong, and `pnpm rules` fails on a screen that reaches past them.
- **Two things that mean different things to a person are two things in the
  code, however alike their arithmetic.** `receipt` is its own `SplitMode`, not
  `shares` with a flag; old ops carrying the flag are upgraded on the way out of
  the op log (`upgradeReceiptSplit`). That upgrade also takes unflagged `shares`
  beside a bill written before `RECEIPT_MODE_SINCE`, so a write must flag parts
  typed there (`partsBesideBill`).
- **An older bill's `receiptTax` is its first charge wherever a bill is read**
  — ask `receiptExtras`, or history read a bill saved over as a tax gone and a
  nameless charge come.
- `validateSplit(0, spec)` reads as **fully allocated**, not incomplete
  (`allocated === total === 0`). The verdict is `splitProblemText`'s
  (`lib/format.ts`), which leaves a zero total to the amount field once rather
  than per call site.
- **Don't write a derived value into the draft for another screen's effect to
  resync.** That resync is only as reliable as the next mount happening before
  anyone reads the value, and a screen that writes the input then navigates away
  (`/g/entry/items`'s "Done") beats it. Recompute inline instead — and where one
  tab derives what another tab merely reads, closing it needs an explicit
  handoff, or leaving Receipt zeroes the amount.
