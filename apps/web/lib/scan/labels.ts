// Doc: docs/scan-reading.md
import type { BillExtras } from "@bida/core";

interface Labelled { label: string; labelEn?: string | null }

/**
 * The original is the default: the receipt in hand says those words, and a
 * silent "Tagine" → "Lamb stew" can't be checked against it.
 */
export function billLabel(line: Labelled, english: boolean): string {
  return english ? line.labelEn || line.label : line.label;
}

export function billLabels<T extends Labelled>(lines: readonly T[], english: boolean): readonly T[] {
  return english ? lines.map((line) => ({ ...line, label: billLabel(line, true) })) : lines;
}

export function billExtrasIn(extras: BillExtras, english: boolean): BillExtras {
  return english
    ? { ...extras, charges: [...billLabels(extras.charges, true)], discounts: [...billLabels(extras.discounts, true)] }
    : extras;
}

export function hasTranslation<T extends Labelled>(
  ...lines: readonly (readonly T[] | null | undefined)[]
): boolean {
  return lines.some((set) => set?.some((line) => !!line.labelEn && line.labelEn !== line.label));
}
