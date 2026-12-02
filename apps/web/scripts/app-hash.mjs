// Doc: docs/pwa.md
/**
 * A hash of what the app is built from, not of what the build wrote: every push
 * inlines a new version number, which renames chunks and so the precache, even
 * when only docs or tests changed. Two builds with one hash are the same app
 * under two numbers, and a page open on one has no reason to reload onto the
 * other (lib/update.ts). Read by `next.config.mjs` and `precache.mjs` alike.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
/** Not the root `package.json`: its version is the very thing to look past. */
const INPUTS = ["apps/web", "packages/core", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];
const INERT = /\.test\.tsx?$|\.md$/;

export function appHash() {
  let files;
  try {
    files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...INPUTS],
      { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0");
  } catch {
    // Unknowable: never equal to anything, so every build reloads as before.
    return randomUUID();
  }
  const hash = createHash("sha256");
  for (const file of [...new Set(files)].filter((f) => f && !INERT.test(f)).sort()) {
    hash.update(`${file}\0`);
    try {
      hash.update(readFileSync(join(ROOT, file)));
    } catch {
      hash.update("(deleted)");
    }
    hash.update("\0");
  }
  // What the build inlines besides the source, but for our own stamps.
  for (const [key, value] of Object.entries(process.env).sort()) {
    if (key.startsWith("NEXT_PUBLIC_") && !key.startsWith("NEXT_PUBLIC_BIDA_")) hash.update(`${key}=${value}\0`);
  }
  return hash.digest("hex").slice(0, 12);
}
