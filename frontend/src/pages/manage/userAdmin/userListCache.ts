import { getCachedPrincipal } from "../../../utils/api";
import type { RbacUser } from "./types";

/**
 * The last Users list of each database, kept for this browser tab only. Pages show it at once and
 * then refresh it; nothing is saved from it. Kept per signed-in person, so someone else signing in
 * on the same tab never sees another person's list.
 */
type Entry = { users: RbacUser[]; groups: unknown[]; groupUsers: unknown[] };
const KEY = "vivi.userAdmin.list.v1:";
const memory = new Map<string, Entry>();

/** Empty when nobody is known to be signed in: then nothing is kept or shown. */
const cacheKey = (tenantId: string) => {
  const principal = getCachedPrincipal()?.principal;
  const userId = String(principal?.userId ?? "").trim();
  const id = String(tenantId ?? "").trim();
  if (!userId || !id) return "";
  return `${KEY}${userId}|${String(principal?.impersonatedBy ?? "").trim()}|${id}`;
};

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

export function readUserList(tenantId: string): Entry | null {
  const id = cacheKey(tenantId);
  if (!id) return null;
  const known = memory.get(id);
  if (known) return known;
  try {
    const raw = storage()?.getItem(id);
    const parsed = raw ? (JSON.parse(raw) as Entry) : null;
    if (!parsed || !Array.isArray(parsed.users)) return null;
    memory.set(id, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function saveUserList(tenantId: string, entry: Entry): void {
  const id = cacheKey(tenantId);
  if (!id) return;
  memory.set(id, entry);
  try {
    storage()?.setItem(id, JSON.stringify(entry));
  } catch {
    /* Full or blocked storage: the copy in memory still works. */
  }
}

export function cachedUser(tenantId: string, userId: string): RbacUser | null {
  const id = String(userId ?? "").trim();
  if (!id) return null;
  return readUserList(tenantId)?.users.find((user) => String(user.id) === id) ?? null;
}
