/**
 * Keeps settings saved under one plain browser key apart per account.
 *
 * Pages read and write the plain key. When the account changes (sign-out, sign-in,
 * impersonation), the values of the account that leaves are put away under its own id and
 * the values of the account that arrives are put back. Nothing is deleted.
 */

import { readActiveUserId } from "./tenantContext";
import { USER_PREF_KEYS } from "./userAppPrefs";

const OWNER_KEY = "vivi.accountPrefs.owner";

/** Belong to one person: nothing of these stays behind for the next one. */
export const ACCOUNT_KEYS: readonly string[] = [
  "vivi.chat.name",
  "vivi.chat.email",
  "vivi.chat.conversationId",
  "vivi.chat.agent",
  "vivi.reports.contacts",
  "vivi.reports.favorites",
  "vivi.reports.subscriptions",
  "vivi.home.dashboard.datePreset",
  "vivi.home.dashboard.fromDate",
  "vivi.home.dashboard.toDate",
  "vivi.orgModal.browseMode",
  "vivi.orgModal.searchBy",
  "vivi.deviceHealthStatus.diagGroups",
  "vivi.assets.filterCollapsed",
  "vivi.historyColumnOrder",
  "vivi.historyStart",
  "vivi.historyEnd",
  "vivi.historyTime",
  "vivi.lockedAsset",
  "vivi.dbProfile.selected",
  "vivi.streams.backgroundEnabled",
  ...Object.values(USER_PREF_KEYS)
];

/** Also used by the sign-in page: the last look stays until the next account's own is put back. */
export const APPEARANCE_KEYS: readonly string[] = ["vivi.theme", "vivi.language"];

const parkedKey = (key: string, userId: string) => `${key}:account:${userId}`;

/** Make the plain keys hold `userId`'s values ("" = nobody signed in). */
export function adoptAccountPrefs(userId: string): void {
  if (typeof window === "undefined") return;
  const store = window.localStorage;
  const next = String(userId ?? "").trim();
  try {
    // Before this existed there was no owner: the values belong to the account signed in now.
    const owner = store.getItem(OWNER_KEY) ?? readActiveUserId();
    if (owner === next) {
      store.setItem(OWNER_KEY, next);
      return;
    }
    if (owner) {
      for (const key of [...ACCOUNT_KEYS, ...APPEARANCE_KEYS]) {
        const value = store.getItem(key);
        if (value === null) store.removeItem(parkedKey(key, owner));
        else store.setItem(parkedKey(key, owner), value);
        if (!APPEARANCE_KEYS.includes(key)) store.removeItem(key);
      }
    }
    if (next) {
      for (const key of [...ACCOUNT_KEYS, ...APPEARANCE_KEYS]) {
        const value = store.getItem(parkedKey(key, next));
        if (value !== null) store.setItem(key, value);
      }
    }
    store.setItem(OWNER_KEY, next);
  } catch {
    // Storage blocked or full: the plain keys stay as they were.
  }
}
