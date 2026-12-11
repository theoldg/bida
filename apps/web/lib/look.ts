// Doc: docs/design-system.md#type
/**
 * Rounded or classic (globals.css's last block), in `localStorage` like the
 * theme, so the head script can say it before paint. Chosen in Settings.
 * Rounded unless "classic" is stored: before rounded was the default a classic
 * phone stored nothing, so every phone starts out rounded, whatever it had.
 */
export type Look = "classic" | "rounded";

const KEY = "bida.look";

export function chosenLook(): Look {
  try {
    return localStorage.getItem(KEY) === "classic" ? "classic" : "rounded";
  } catch {
    return "rounded";
  }
}

export function setLook(look: Look): void {
  if (look === "rounded") document.documentElement.dataset.look = "rounded";
  else delete document.documentElement.dataset.look;
  try {
    localStorage.setItem(KEY, look);
  } catch { /* private mode: it holds until the next load */ }
}
