// Doc: docs/diag.md
/**
 * Classic or rounded (globals.css's last block), in `localStorage` like the
 * theme, so the head script can say it before paint. Set only from
 * `/diag/secret` while the owner tries it.
 */
export type Look = "classic" | "rounded";

const KEY = "bida.look";

export function chosenLook(): Look {
  try {
    return localStorage.getItem(KEY) === "rounded" ? "rounded" : "classic";
  } catch {
    return "classic";
  }
}

export function setLook(look: Look): void {
  if (look === "rounded") document.documentElement.dataset.look = "rounded";
  else delete document.documentElement.dataset.look;
  try {
    if (look === "rounded") localStorage.setItem(KEY, "rounded");
    else localStorage.removeItem(KEY);
  } catch { /* private mode: it holds until the next load */ }
}
