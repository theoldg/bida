// Doc: docs/testing.md#watching-a-push
/**
 * The docs a change touches, which `pnpm push` will not ship until the agent
 * says it read each one whole (CLAUDE.md, non-negotiable 1). Asked of the
 * diff, not of the agent's memory: every doc the change edits, and the doc
 * each changed source file's `Doc:` line names. A list it can only recite is
 * one nobody checks; a list worked out from the diff names the doc it forgot.
 *
 * Claude's corner is left out: `pnpm session` prints it whole to every
 * session, and every push touches it.
 */

const DOC_LINE = /\bDoc:\s*(docs\/[\w./-]+?\.md)/g;
const EXEMPT = new Set(["docs/claude-corner.md"]);

/**
 * `changed` is repo-relative paths; `read(path)` answers a file's text, or
 * null for one the change deleted. Each doc comes with the source files whose
 * `Doc:` line named it — none when the change edits the doc itself — so a doc
 * that made no sense to read points at the file holding two subjects.
 */
export function docsTouched(changed, read) {
  const docs = new Map();
  const via = (doc) => docs.get(doc) ?? docs.set(doc, new Set()).get(doc);
  for (const path of changed) {
    if (/^docs\/.+\.md$/.test(path)) {
      via(path).add(null);
      continue;
    }
    if (!/\.(m?[jt]sx?|css|sh)$/.test(path)) continue;
    // The pointer sits at the head; a doc quoted further down is not the file's own.
    const head = read(path)?.split("\n").slice(0, 8).join("\n") ?? "";
    for (const [, doc] of head.matchAll(DOC_LINE)) via(doc).add(path);
  }
  return [...docs].filter(([d]) => !EXEMPT.has(d)).sort(([a], [b]) => a.localeCompare(b))
    .map(([doc, from]) => ({ doc, namedBy: from.has(null) ? [] : [...from].sort() }));
}

/** `--read` as typed: commas or spaces, with or without `docs/` and `.md`, anchors ignored. */
export function parseRead(list) {
  return new Set(list.split(/[\s,]+/).filter(Boolean)
    .map((d) => d.replace(/#.*$/, ""))
    .map((d) => (d.startsWith("docs/") ? d : `docs/${d}`))
    .map((d) => (d.endsWith(".md") ? d : `${d}.md`)));
}
