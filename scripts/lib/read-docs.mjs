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
const IMPORT = /^import\b[\s\S]*?["'][^"'\n]+["'];?[ \t]*$/gm;

/** A file whose only change is to what it imports brings no doc in: a moved helper is no change of subject. */
const withoutImports = (text) => text.replace(IMPORT, "").replace(/\n{2,}/g, "\n").trim();
export const importsOnly = (now, was) => now !== null && was !== null && withoutImports(now) === withoutImports(was);
const EXEMPT = new Set(["docs/claude-corner.md"]);

/**
 * `changed` is repo-relative paths; `read(path)` answers a file's text, or
 * null for one the change deleted, and `before(path)` its text before the
 * change, or null for one the change added. Each doc comes with the source files whose
 * `Doc:` line named it — none when the change edits the doc itself — so a doc
 * that made no sense to read points at the file holding two subjects.
 */
export function docsTouched(changed, read, before = () => null) {
  const docs = new Map();
  const via = (doc) => docs.get(doc) ?? docs.set(doc, new Set()).get(doc);
  for (const path of changed) {
    if (/^docs\/.+\.md$/.test(path)) {
      via(path).add(null);
      continue;
    }
    if (!/\.(m?[jt]sx?|css|sh)$/.test(path)) continue;
    // The pointer sits at the head; a doc quoted further down is not the file's own.
    const now = read(path);
    const was = before(path);
    if (importsOnly(now, was)) continue;
    const head = now?.split("\n").slice(0, 8).join("\n") ?? "";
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

// Top-level only: a module's names are what a doc can mention; a local `line` is not one.
const DECLARED = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|enum)\s+([A-Za-z_$][\w$]{3,})/;

/**
 * The names a diff (`git diff -U0`) declares, drops, or edits inside: each
 * hunk's enclosing function, which git writes after its `@@`, and every name
 * declared on a line it adds or removes. Tests are left out — a doc names
 * what the app does, not how it is checked.
 */
export function namesChanged(diff, ignore = () => false) {
  const names = new Set();
  let skip = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git")) {
      const path = line.match(/ b\/(.+)$/)?.[1] ?? "";
      skip = !/\.(m?[jt]sx?)$/.test(path) || /\.test\.|\.test-helper\./.test(path) || ignore(path);
      continue;
    }
    if (skip || line.startsWith("+++") || line.startsWith("---")) continue;
    const head = line.match(/^@@[^@]*@@ ?(.*)$/);
    const text = head ? head[1] : /^[+-]/.test(line) ? line.slice(1) : null;
    const name = text?.match(DECLARED)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

/**
 * The other homes of a fact: docs naming, in backticks, something the diff
 * changed. Asked of every doc but those already listed, since a fact left
 * stale is in the doc nobody thought to open.
 */
export function docsNaming(names, docs, read, skip) {
  const found = [];
  for (const doc of docs) {
    if (skip.has(doc) || EXEMPT.has(doc)) continue;
    const text = read(doc) ?? "";
    const hits = names.filter((n) => text.includes(`\`${n}\``) || text.includes(`\`${n}(`));
    if (hits.length) found.push({ doc, names: hits.sort() });
  }
  return found;
}
