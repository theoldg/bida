"use client";
// Doc: docs/receipt-scanning.md

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { clipAmountToCurrency } from "./amount-input";
import { copy } from "../lib/copy";
import { Icon, type IconName } from "./icons";
import { getDraft, saveDraft, tabAfterScan, type EntryDraft } from "../lib/draft";
import {
  minorToDecimalString, normalizeScan, readBill, scanCurrency, type ScanResult,
} from "@bida/core";
import {
  scanReceipt,
  ScanKeyError, ScanLimitError, ScanOfflineError, ScanRejectedError, ScanUnavailableError,
  ScanUnreliableError, TurnstileBlockedError,
} from "../lib/scan";
import { beginScan, clearScan, failScan, landScan, takeLanded, useLiveScan, type LiveScan } from "../lib/scan/live";
import { unfoldAll } from "../lib/scan/items";
import { ScanBusy } from "./scan-bar";
import type { ScanAs } from "../lib/scan/credential";
import { warmTurnstile } from "../lib/scan/turnstile";
import { warmBillFinder } from "../lib/scan/find-bill";
import { watchCamera } from "../lib/scan/camera";
import { Dialog, NoticeDialog } from "./dialog";
import { money } from "../lib/format";
import type { CurrencyCode } from "@bida/core";

export type { ScanState } from "../lib/scan/live";

/** Only the model's own refusal is quoted; the rest the app says in its own voice. */
function scanErrorText(err: unknown): string | null {
  if (err instanceof ScanOfflineError) return copy.scan.offline;
  if (err instanceof TurnstileBlockedError) return copy.scan.unverified[err.side];
  // A phone on its own key never reaches a budget of ours.
  if (err instanceof ScanKeyError) return copy.scan.key[err.why];
  if (err instanceof ScanLimitError) {
    return err.scope === "global" ? copy.scan.limit.global : copy.scan.limit.you;
  }
  if (err instanceof ScanUnavailableError) return copy.scan.busy;
  if (err instanceof ScanRejectedError) return err.message;
  if (err instanceof ScanUnreliableError) return copy.scan.problem[err.problem];
  return null;
}

/** A reading that missed its total, held while the person decides, with what filling the draft needs. */
type Held = NonNullable<ScanUnreliableError["mismatch"]> & {
  draftCurrency: string;
  tabAtStart: EntryDraft["splitTab"];
  photo: string | null;
};

/**
 * A reading onto the draft: what a scan may overwrite, and what it never does.
 * `amountText` stands in for the printed total. Null when the draft has gone;
 * otherwise whether the bill brought lines.
 */
function fillDraft(
  groupId: string,
  result: ScanResult,
  draftCurrency: string,
  tabAtStart: EntryDraft["splitTab"],
  photo: string | null,
  amountText?: string,
): boolean | null {
  const currency = scanCurrency(result, draftCurrency);
  const patch = normalizeScan(result, currency, Date.now());
  // Not the raw result: a negative line is a discount, not something to tick.
  const bill = readBill(result, currency);
  // Pre-split into portions, so folding on the grid is a view, never an edit.
  const receiptItems = unfoldAll(bill.items.map((li) => (
    { label: li.label, labelEn: li.labelEn, amount: li.amount, quantity: li.quantity }
  )), currency).items;
  // Fresh: the round trip is long enough to have been typed through, or abandoned.
  const latest = getDraft(groupId);
  if (!latest) return null;
  // Only over an empty title or the previous scan's guess, never one somebody typed.
  const keepsTyped = latest.description.trim().length > 0
    && latest.description !== latest.scannedDescription;
  const scanTab = tabAfterScan(latest, tabAtStart, receiptItems.length > 0);
  const amount = amountText ?? patch.amountText;
  saveDraft(groupId, clipAmountToCurrency({
    ...latest,
    ...(patch.description !== undefined && !keepsTyped
      ? { description: patch.description, scannedDescription: patch.description }
      : {}),
    ...(amount !== undefined ? { amountText: amount } : {}),
    ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
    // A scan always looks the rate up again, for whatever currency and day
    // it settled on — even over a typed one (`rateLookupWanted`).
    rateDay: undefined,
    ...(patch.occurredAt !== undefined
      ? {
        occurredAt: patch.occurredAt,
        dateOnly: patch.dateOnly === true,
        // A date-only receipt brought no clock, so the draft keeps the one it had.
        recordedAt: patch.dateOnly ? latest.recordedAt : patch.occurredAt,
      }
      : {}),
    receiptItems: receiptItems.length > 0 ? receiptItems : null,
    // Only a tip written after the total; one printed above it is a charge.
    receiptTip: bill.extras.tip,
    receiptTax: null,
    receiptCharges: bill.extras.charges.length > 0 ? bill.extras.charges : null,
    receiptDiscounts: bill.extras.discounts.length > 0 ? bill.extras.discounts : null,
    // Whatever was kept must describe the bill now on the draft.
    receiptInvolved: null,
    receiptAssignments: null,
    ...(scanTab !== undefined ? { splitTab: scanTab } : {}),
    // The photo that was read replaces whatever the form held.
    ...(photo ? { receiptPhoto: photo } : {}),
  }));
  return receiptItems.length > 0;
}

export interface ReceiptScan {
  /** Undefined while idle. */
  live: LiveScan | undefined;
  /** What this screen says under its control. */
  refusal: string | null;
  disabled: boolean;
  /** True once per scan that brought lines back; the form's way into the grid flashes on it. */
  takeLanded: () => boolean;
  openCamera: () => void;
  openLibrary: () => void;
  openTyping: () => void;
  /** The hidden file inputs, and the camera's refusal. Render once per screen, outside anything a reading rearranges. */
  inputs: React.ReactNode;
}

/**
 * Read a bill into the draft. Shared by every scanning screen so there is one
 * rule about what a scan may overwrite. A scan never navigates: it fills the
 * draft and stops. `onScanned` is skipped when the scan outlived its screen, so
 * nothing yanks anybody back. Progress lives in `lib/scan/live.ts`, so leaving
 * the screen isn't mistaken for the scan ending.
 */
export function useReceiptScan(
  groupId: string | undefined,
  /** Not always the group's own key: a quick split has none (`useScanAs`). Undefined disables the camera. */
  scanAs: ScanAs | undefined,
  /** Returns the path it moves to, when it moves: "Edit items" waits for that move to land. */
  onScanned?: () => string | void,
  /** The bill typed by hand, a screen of its own; none hides that door. */
  billHref?: string,
): ReceiptScan {
  const router = useRouter();
  const cameraInput = useRef<HTMLInputElement>(null);
  const libraryInput = useRef<HTMLInputElement>(null);
  const live = useLiveScan(groupId);
  const [noCamera, setNoCamera] = useState(false);
  const [mismatch, setMismatch] = useState<Held>();

  const onScreen = useRef(true);
  useEffect(() => () => { onScreen.current = false; }, []);

  // Refs, so a round trip reads this render's values rather than the starting render's.
  const latestOnScanned = useRef(onScanned);
  latestOnScanned.current = onScanned;
  const latestScanAs = useRef(scanAs);
  latestScanAs.current = scanAs;

  const read = useCallback(async (
    send: (sender: ScanAs, currency: string, keep: (jpegBase64: string) => void) => Promise<ScanResult>,
  ) => {
    if (!groupId || !latestScanAs.current) return;
    const current = getDraft(groupId);
    if (!current) return;
    const tabAtStart = current.splitTab;
    beginScan(groupId);
    let photo: string | null = null;
    try {
      const sender = latestScanAs.current;
      await sender.prepare?.();
      const result = await send(sender, current.currency, (jpeg) => { photo = `data:image/jpeg;base64,${jpeg}`; });
      const lines = fillDraft(groupId, result, current.currency, tabAtStart, photo);
      if (lines === null) { clearScan(groupId); return; }
      if (lines) landScan(groupId); else clearScan(groupId);
      if (onScreen.current) latestOnScanned.current?.();
    } catch (err) {
      // A reading that misses its total is asked about, not refused, on the screen that asked.
      if (err instanceof ScanUnreliableError && err.mismatch && onScreen.current) {
        clearScan(groupId);
        setMismatch({ ...err.mismatch, draftCurrency: current.currency, tabAtStart, photo });
        return;
      }
      failScan(groupId, scanErrorText(err));
    }
  }, [groupId]);

  /** The reading the dialog held, settled: onto the form with its difference named, or into the editor. */
  function settle(how: "split" | "edit") {
    if (!groupId || !mismatch) return;
    const { reading, gapMinor, totalMinor, currency, draftCurrency, tabAtStart, photo } = mismatch;
    setMismatch(undefined);
    const gap = { label: copy.scan.gap.line, labelEn: null, amount: minorToDecimalString(Math.abs(gapMinor), currency) };
    const settled: ScanResult = how === "edit" ? reading
      : gapMinor > 0 ? { ...reading, charges: [...reading.charges, gap] }
      : { ...reading, discounts: [...reading.discounts, gap] };
    // What the lines come to, which is what the editor's Done writes anyway.
    const amountText = how === "edit" ? minorToDecimalString(totalMinor - gapMinor, currency) : undefined;
    const lines = fillDraft(groupId, settled, draftCurrency, tabAtStart, photo, amountText);
    if (lines === null) return;
    // The screen's own landing first — `/g/scan` swaps itself for the form — so
    // the editor's Done goes back onto the form, wherever the scan began. Pushed
    // before that swap lands, the editor would cancel it.
    const moving = latestOnScanned.current?.();
    if (how !== "edit" || !billHref) return;
    const to = billHref;
    if (!moving) { router.push(to); return; }
    const landed = new URL(moving, location.href).pathname;
    const since = Date.now();
    const wait = () => {
      if (location.pathname === landed || Date.now() - since > 3000) router.push(to);
      else requestAnimationFrame(wait);
    };
    wait();
  }

  const onPhoto = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await read((sender, currency, keep) => scanReceipt(file, sender.id, sender.secret, currency, keep));
  }, [read]);

  const said = live?.state === "error" ? live.error ?? copy.scan.failed : null;

  // The crop model downloads while the camera is up, not after the shutter.
  function openCamera() {
    void warmBillFinder();
    const input = cameraInput.current;
    if (!input) return;
    watchCamera(input, () => setNoCamera(true));
    input.click();
  }

  return {
    live,
    refusal: said,
    disabled: !scanAs,
    takeLanded: () => (groupId ? takeLanded(groupId) : false),
    openCamera,
    openLibrary: () => { void warmBillFinder(); libraryInput.current?.click(); },
    openTyping: () => { if (billHref) router.push(billHref); },
    inputs: (
      <>
        <input ref={cameraInput} type="file" accept="image/*" capture="environment"
          style={{ display: "none" }} onChange={(e) => void onPhoto(e)}
          aria-label={copy.scan.camera} />
        <input ref={libraryInput} type="file" accept="image/*"
          style={{ display: "none" }} onChange={(e) => void onPhoto(e)}
          aria-label={copy.scan.library} />
        {mismatch ? (
          <GapDialog totalMinor={mismatch.totalMinor} gapMinor={mismatch.gapMinor} currency={mismatch.currency}
            // Back to the screen's own doors: camera, upload or typing, the person's pick.
            onAgain={() => setMismatch(undefined)}
            onSplit={() => settle("split")}
            onEdit={billHref ? () => settle("edit") : undefined}
            onClose={() => setMismatch(undefined)} />
        ) : null}
        {noCamera ? (
          <NoticeDialog title={copy.scan.noCamera.title} button={copy.act.ok} onClose={() => setNoCamera(false)}>
            <p>{copy.scan.noCamera.body}</p>
          </NoticeDialog>
        ) : null}
      </>
    ),
  };
}

/** "It doesn't add up": the two figures, and the three ways to settle them. */
function GapDialog({ totalMinor, gapMinor, currency, onAgain, onSplit, onEdit, onClose }: {
  totalMinor: number;
  gapMinor: number;
  currency: CurrencyCode;
  onAgain: () => void;
  onSplit: () => void;
  /** None where the screen has no editor to open. */
  onEdit?: () => void;
  onClose: () => void;
}) {
  const t = copy.scan.gap;
  return (
    <Dialog title={t.title} onClose={onClose}>
      <div className="dbody">
        <div className="scanpaper gappaper">
          <span><i>{t.items}</i><i>{money(totalMinor - gapMinor, currency)}</i></span>
          <span><i>{t.printed}</i><i>{money(totalMinor, currency)}</i></span>
          <hr />
          <span className="tot"><i>{t.difference}</i><i>{money(Math.abs(gapMinor), currency)}</i></span>
        </div>
        <p>{t.likely}</p>
      </div>
      <div className="drow dstack">
        <button type="button" className="btn btn-s" onClick={onSplit}>
          <Icon name="divide" size={14} />{t.split}
        </button>
        {onEdit ? (
          <button type="button" className="btn btn-s" onClick={onEdit}>
            <Icon name="edit" size={14} />{t.edit}
          </button>
        ) : null}
        <button type="button" className="btn btn-p" onClick={onAgain}>
          <Icon name="cam" size={14} />{t.again}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * One act with three doors (camera, library, the items by hand), so one box,
 * never buttons side by side. `typeIn={false}` where the tap that got here was
 * the camera. `lg` where the screen exists for scanning, inked; `s` on the
 * Items tab, grey, since the entry form's one ink is Save. `overBill` where a
 * read bill is held and a button above it is the way on: the doors replace
 * it, so they say so ("Rescan") and stand a row shorter, grey under its ink.
 */
export function ScanPair({
  scan, register, overBill = false, typeIn = true, flash = "", onFlashEnd,
}: {
  scan: ReceiptScan;
  register: "lg" | "s";
  overBill?: boolean;
  typeIn?: boolean;
  flash?: string;
  onFlashEnd?: (e: React.AnimationEvent) => void;
}) {
  const { live, disabled } = scan;
  const busy = live?.state === "scanning";
  // So pressing doesn't wait on Cloudflare. Keyed on `busy`: a scan spends the token.
  useEffect(() => { if (!disabled && !busy) warmTurnstile(); }, [disabled, busy]);
  const half = `btn${register === "lg" ? " btn-lg" : ""}`;
  const box = `btn-pair${overBill ? " pair-sm" : register === "lg" ? " pair-p" : ""}${flash}`;
  // A door left beside "Reading…" would invite a second reading.
  if (busy && live) {
    return <ScanBusy live={live} box={box} button={half} onFlashEnd={onFlashEnd} />;
  }

  const door = (icon: IconName, label: string, onClick: () => void) => (
    <button type="button" className={half} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={14} />
      {label}
    </button>
  );

  return (
    <div className={box} onAnimationEnd={onFlashEnd}>
      {door("cam", overBill ? copy.scan.rescan : copy.scan.snap, scan.openCamera)}
      {door("image", overBill ? copy.scan.reupload : copy.scan.upload, scan.openLibrary)}
      {typeIn ? door("edit", overBill ? copy.scan.byHand.edit : copy.scan.byHand.open, scan.openTyping) : null}
    </div>
  );
}
