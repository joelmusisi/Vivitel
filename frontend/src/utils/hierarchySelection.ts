/** Rules that keep the chosen dealer / organisation / database / site still while the tree reloads. */
type Node = { id: string; name?: string };

const token = (value: unknown) => String(value ?? "").trim().toLowerCase();

/**
 * Highlighted row of one level in the open popup. An empty level starts on its first row. A row the user
 * picked is never swapped for another one, even if a reload comes back without it.
 */
export function heldRowId(rows: Node[], currentId: string): string {
  return currentId || rows[0]?.id || "";
}

/**
 * True when the saved site is not in the tree that was just loaded and something else would take its place.
 * One such tree can be a partial answer, so callers wait for a second one before replacing the selection.
 */
export function savedSiteIsMissing(saved: { siteId: string; siteName: string }, resolved: Node | null | undefined): boolean {
  if (!token(saved.siteId) && !token(saved.siteName)) return false;
  if (!resolved) return true;
  if (token(saved.siteId) && token(resolved.id) === token(saved.siteId)) return false;
  return !token(saved.siteName) || token(resolved.name) !== token(saved.siteName);
}
