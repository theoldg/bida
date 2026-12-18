import { describe, expect, it } from "vitest";
import { fakeD1 } from "./d1.test-helper";
import { bookReport, isReportId, newReportId, reportKey } from "./reports";

/** The month's ceiling is the only thing between a public button and an R2 bill. */
describe("sent reports", () => {
  const NOW = Date.UTC(2026, 11, 18);

  it("books up to the month's ceiling, then refuses, and a new month starts again", async () => {
    const db = fakeD1();
    expect(await bookReport(db, 2, NOW)).toBe(true);
    expect(await bookReport(db, 2, NOW)).toBe(true);
    expect(await bookReport(db, 2, NOW)).toBe(false);
    expect(await bookReport(db, 2, Date.UTC(2027, 0, 1))).toBe(true);
  });

  it("names objects only under reports/, with ids that can't walk the bucket", () => {
    const id = newReportId();
    expect(isReportId(id)).toBe(true);
    expect(reportKey(id)).toBe(`reports/${id}.txt`);
    expect(isReportId("../g1/x1")).toBe(false);
    expect(isReportId("abcdefg0")).toBe(false);
  });
});
