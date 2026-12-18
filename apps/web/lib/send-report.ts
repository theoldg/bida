// Doc: docs/diag.md#sending-a-report
/**
 * The one way a `/diag` report leaves the phone without a person carrying it:
 * the Send button, after its dialog says where it goes. Answers the code to
 * read out, or throws.
 */
export async function sendReport(report: string): Promise<string> {
  const res = await fetch("/api/reports", {
    method: "POST",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: report,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  const { id } = await res.json() as { id?: unknown };
  if (typeof id !== "string") throw new Error("no code in the answer");
  return id;
}
