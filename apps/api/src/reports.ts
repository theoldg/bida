// Doc: docs/diag.md#sending-a-report
/**
 * A `/diag` report a phone chose to send: plain text, one R2 object under
 * `reports/` in the photos bucket, which a lifecycle rule expires after 30
 * days. Unlike everything else the Worker stores, it is readable — the person
 * pressing Send was told so (docs/decisions/0036-the-server-cannot-read-a-group.md).
 */

/** Five kept pages run to ~150 KB; past this it is not a report. */
export const MAX_REPORT_BYTES = 256_000;

/**
 * Reports a calendar month (UTC), counted in `photo_usage` beside the photos'
 * own: a month of them at the ceiling is ~0.5 GB, inside the room the photo
 * budgets leave under R2's free 10 GB, and a few thousand writes of the
 * 100k they leave under its 1M (docs/photos.md#the-budget).
 */
export const REPORT_BUDGETS: Record<"production" | "dev", number> = { production: 2000, dev: 200 };

/** Read aloud from a phone, so no 0/o or 1/l to confuse. */
const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

export function newReportId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

export function isReportId(id: string): boolean {
  return new RegExp(`^[${ALPHABET}]{8}$`).test(id);
}

export function reportKey(id: string): string {
  return `reports/${id}.txt`;
}

/** One statement, so two sends racing can't both take the month's last. */
export async function bookReport(db: D1Database, budget: number, now: number): Promise<boolean> {
  const row = await db.prepare(`
    INSERT INTO photo_usage (key, value) SELECT ?1, 1 WHERE 1 <= ?2
    ON CONFLICT(key) DO UPDATE SET value = value + 1 WHERE value < ?2
    RETURNING value
  `).bind(`reports:${new Date(now).toISOString().slice(0, 7)}`, budget).first<{ value: number }>();
  return row !== null;
}
