/**
 * Accounts whose email differs from `email` only by domain (emily@x.com vs emily@x.ca).
 * Admins editing one of them are warned, because the person may sign in with the other
 * and never see the access change.
 */
export function findSimilarAccounts<T extends { id: string; email: string }>(
  users: T[],
  email: string,
  excludeId = ""
): T[] {
  const target = String(email ?? "").trim().toLowerCase();
  const at = target.lastIndexOf("@");
  if (at <= 0) return [];
  const local = target.slice(0, at);
  const exclude = String(excludeId ?? "").trim();
  return users.filter((user) => {
    if (exclude && user.id === exclude) return false;
    const other = String(user.email ?? "").trim().toLowerCase();
    if (!other || other === target) return false;
    const otherAt = other.lastIndexOf("@");
    return otherAt > 0 && other.slice(0, otherAt) === local;
  });
}
