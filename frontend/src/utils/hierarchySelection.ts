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

type Tree = Array<Node & { organisations?: Array<Node & { databases?: Array<Node & { sites?: Node[] }> }> }>;
export type SelectedIds = { dealerId: string; orgId: string; dbId: string; siteId: string };

/** True when every chosen level is still in the tree. Levels that are not chosen are ignored. */
export function treeHasSelection(tree: Tree, ids: SelectedIds): boolean {
  if (!ids.dealerId) return true;
  const dealer = tree.find((row) => row.id === ids.dealerId);
  if (!dealer || !ids.orgId) return Boolean(dealer);
  const org = dealer.organisations?.find((row) => row.id === ids.orgId);
  if (!org || !ids.dbId) return Boolean(org);
  const db = org.databases?.find((row) => row.id === ids.dbId);
  if (!db || !ids.siteId) return Boolean(db);
  return Boolean(db.sites?.some((row) => row.id === ids.siteId));
}

/** Reloads in a row that must come back without the chosen site before it is treated as removed. */
const RELOADS_BEFORE_REMOVED = 4;

/**
 * A reload can come back incomplete. Keep the tree on screen when the new one lacks the user's choice: always
 * while the popup is open, and until several reloads in a row agree when it is closed.
 */
export function keepShownTree(input: { shown: Tree; loaded: Tree; ids: SelectedIds; popupOpen: boolean; misses: number }): boolean {
  if (treeHasSelection(input.loaded, input.ids) || !treeHasSelection(input.shown, input.ids)) return false;
  return input.popupOpen || input.misses + 1 < RELOADS_BEFORE_REMOVED;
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
