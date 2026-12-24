# `pnpm drive` — the app as text

*For: anyone reproducing a bug, stressing a screen, or watching two phones
disagree, without a phone or a screenshot. It is the harness
[browser-checks.md](browser-checks.md#scriptslibharnessmjs--what-the-browser-checks-share) describes, driven by hand.*

A live session you send one command at a time, and that answers with the screen
written out in words. **It is how an agent looks at the app** — the default for
anything short of the full photo set or a checked-in test
([standing-instructions](standing-instructions.md#workflow)):

- **One screen** — a change you just made, in either theme. Below.
- **A bug** — reproduce it step by step, with the state a replay would lose.
- **A feature to stress** — any nontrivial behaviour, before calling it done;
  what it turns up is usually the test worth writing.
- **A blind walk** — the app as a stranger gets it (the reader, below).

```bash
pnpm drive start                                     # returns once the session answers, in seconds
pnpm drive do "as ana goto /demo" "click \"Han\"" "click \"Continue as Han\"" "click \"Add an entry\""
pnpm drive stop
```

**After an edit, `start` again.** A running session keeps its phones, what they
hold and the screen each is on, and reloads them onto the new build; a draft is
lost, as at any reload. Until then `do` says the source has moved. Never sleep
on it: `start` returning is the ready signal, and a build that fails is its
error. `forget` or `stop` is for wanting a clean phone.

A chain prints its last screen whole and each step before it as one line —
where it landed and anything the page complained about; `do --all` prints
every screen.

**Start from `/demo`, not from a group built by hand**: it is a real group
with four people and every kind of entry, one answer away — it asks which of
the four you are first (`goto /demo` · `click "Luke"` · `click "Continue as Luke"`). Building one
through `/new` costs a command per person ([below](#looking-at-one-screen)).

| | |
|---|---|
| `as <who>` | switch phone, creating it on first mention |
| `goto <path>` · `back` · `forward` · `reload` | move around |
| `click <n>` · `fill <n> <text>` · `select <n> <label>` · `press <Key> [times]` | act on the numbered control the last screen handed you |
| `"<name>"` for `<n>` | the control printed under that name, ignoring case — `fill "Add someone" Bruno`; a row printed `Ana \| €30.00` answers to `"Ana"`. A name matching two controls is refused, not guessed |
| `type <n> <text>` | key it in one character at a time, after what is there as a thumb would — `fill` sets a value in one go, which never runs the amount field's regrouping or its caret |
| `\n` in a `fill` or `type` | the newline a one-line command cannot hold, written the way the dump writes one back |
| `hold <n>` | long-press — the only way to the row menus |
| `down <n>` · `up` | press a control and keep it pressed — to `shot` its pressed look |
| `offline on\|off` | cut this phone's network, or restore it |
| `theme light\|dark` | the phone's colour scheme — every screen has both looks to get right |
| `size <w> [h]` | the phone's screen, 390×844 until changed — 360 wide is the narrowest a layout has to hold, and the fold moves with the height |
| `receipt <name> [photo]` · `receipt list` · `receipt off` | hand this phone a canned bill, so the next reading answers with it — a photograph or one typed in; a photo path rides it in place of a 1×1 blank, for looking at the crop and the photo kept |
| `clipboard` | read what the page copied — how the invite link travels |
| `file <path>` | answer the next file chooser with a file from disk, once — how an export from Splitwise or anywhere else reaches **Import a group** |
| `shot [name]` | save a screenshot to `.drive/shots/` — for what words can't settle: colour, crowding, where the eye lands. At 1×; start with `DRIVE_SCALE=3` for one a person will look at |
| `screen` · `wait <ms>` | look again, or give something time to settle |
| `forget` | throw this phone away and start it factory-fresh |
| `html [n]` | markup and computed style, for calibrating the reader |

**Two devices are two names.** Each phone is its own `newContext()` — its own
IndexedDB, the part a single-context test cannot simulate — and `serveWorker()`
puts a real Worker and D1 behind them, so `ana` and `bruno` sync through the API
rather than a mock: `ana` creates the group, `clipboard` yields the invite
link, `bruno` opens it on a phone with no storage at all — the "never used the
app before" device ([sync.md](sync.md#gotchas)).

**A figure shown beside a balance has to be able to reach it.** What a blind
walk finds that tests don't is a screen stating part of an arithmetic as the
whole (a summary missing the transfer leg, say) — the arithmetic itself is
right.

**A scan can be driven without a camera or a key.** `receipt <name>` arms the
phone rather than the screen — the same family as `offline` — and the scan
button is still the app's own, pressed by number: the hidden file input opens a
real chooser, this answers it with a real (1×1) image the client really
downscales, and only the round trip to Gemini is faked. With the third door,
which types a bill in by hand, it is the way to the who-had-what grid — by
either door, the entry form's or a quick split's — since a bill lives in an
in-memory draft and cannot be seeded by poking storage.

The bills are `scripts/fixtures/receipts/*.json`, shared with `pnpm shots`, and
each declares in `exercises` the verdict it is for — `ok`, `rejected`,
`mismatch`, `busy`. One of them (`two-for-one`) carries two deductions and two
charges, which are the grid's rows with no cells. That claim is checked against `checkScan` itself by
`lib/scan/fixtures.test.ts` on every `pnpm check`, so a bill that quietly stops
adding up fails the suite instead of testing nothing. Adding one is a file; the
test tells you if its arithmetic is wrong.

**It runs as a daemon** because replaying the whole story to take one more step
loses what makes these bugs bugs — IndexedDB, the service worker, a group's
accumulated history. Its state lives in `.drive/` (or `DRIVE_DIR`), gitignored,
its output in `.drive/log`. An hour with no command ends it. It serves a copy of
`out/`, so no other build disturbs it, and one session owns the folder: two
sessions at once want a `DRIVE_DIR` each.

**It is maintained like the app.** A quirk you hit in it — a misread line, a
press that lands wrong, a command that should exist — is yours to fix in the
same push, without asking
([standing-instructions](standing-instructions.md#workflow)).
No check runs it — using it is what keeps it alive.

## Looking at one screen

```bash
pnpm drive start
pnpm drive do "goto /demo" "click \"Luke\"" "click \"Continue as Luke\""  # a group with history
pnpm drive do "click 11" "fill 3 90"  # numbers from the answer above
pnpm drive do "shot split" "theme dark" "shot split-dark"
```

`/demo` is a real group — four people, every kind of entry, a split off a
bill ([product.md](product.md)) — so most screens are two or three commands
from it; `/new` or `/quick` start from nothing. The PNGs land in
`.drive/shots/`.

## What the reader shows you

Its first use is the one it is shaped by — handing an agent the app the way a
stranger gets it, so it has to work the screen out rather than read the source.
So it offers no vocabulary from the app: no `g-name`, no `newGroup`, only
numbers. Five rules separate it from dumping `innerText`:

- **Layout decides the lines, not tags.** The app writes `<span>` with
  `display:block`, which a tag list read as `Split3 people`.
- **What a sheet covers is not on the screen.** With one open, only what is
  inside it is numbered; the rest is counted as out of reach, and the text under
  the scrim is dropped. `:modal` answers this for a `<dialog>`; the row menu is
  a fixed veil with a `role="menu"` beside it and no dialog at all, so a scrim
  is also recognised by hit-testing the centre of the screen. **The fold is
  asked after the scrim, not before it**, or a row below the screen keeps its
  number with the menu open.
- **A phone is 844px tall** until `size` says otherwise. What is below the fold is marked a scroll away.
- **Something on top covers a point, not a control.** A FAB crosses the
  last ledger row; the row is pressable everywhere it isn't. So the hit test
  asks about the middle and the four edges, a press is aimed at whichever
  answered, and only a control with no point left is out of reach.
- **CSS is also text.** `text-transform` is what a person reads (`LEDGER`, not
  `Ledger`), `text-overflow` is what they never get to (`…`), and
  visually-hidden text is read out by screen readers but is not on the page, so
  it is left out.

**A control that says it is the chosen one** — a picked row, the page you are
on — wears `(chosen)`. Inside a set the `(•)` says it instead, and saying it
twice reads as two claims. What is only painted that way says nothing here, on
purpose: that is the finding.

**Where the keyboard is pointing.** A numbered control wears `(focused)`; when
focus is anywhere else — a sheet that opened without landing it on a row — the
dump says so. `press` is how you reach what a tap cannot, and a key sent nowhere
looks exactly like a control that ignored it.

**Alternatives are read as one question.** A `tablist`, `listbox`, `radiogroup`,
or same-tag siblings painted in two ways come out as a set with the chosen one
marked `(•)`. When only the styling says which, the header says so — a segmented
control that never tells a screen reader which segment is live is a finding, and
this is where it surfaces. Members of one set are labelled alike, which is what
separates a segmented control from a control standing between two fields: the
transfer's two sides and the swap button between them are three buttons painted
two ways, and must not read as a question whose answer is the swap. Styling
answers only from three members up: in a pair
each differs from the other and nothing makes one the odd one out, so a pair with
nothing in ARIA is read as `nothing marked as chosen` rather than guessed at.

## Gotchas

- **Numbers are only good until the next screen**, like a person looking away.
  Every answer renumbers; never reuse a number across two commands blind —
  a quoted name survives the renumbering, so chain with names. A
  failed command stops the rest of its `do` for the same reason — the commands
  behind it were written against a screen that never arrived, and the answer
  says `not run` rather than pressing whatever is wearing the number now.
- **Read a whole answer, not its tail.** The banner that says what state a phone
  is in — offline, changes waiting, link rejected — is the first line, above the
  back arrow, and `| tail` cuts exactly it.
- **`offline on` cuts the page load too.** Cut the network after a phone has the
  app, not before, or you are testing a blank tab rather than the offline app.
- **`html` is the one deliberate cheat.** It is for building the reader, not for
  using it; reading it during a blind run defeats the point.
