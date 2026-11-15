/**
 * Account lockout after consecutive failed sign-ins.
 *
 * 3 wrong passwords in a row lock the account. While locked, even the right password is refused.
 * A successful sign-in clears the count; a completed password reset unlocks the account.
 * State is one global KV record per email (auth:login-lock:<email>), so every regional host shares it.
 */

export const MAX_FAILED_SIGNINS = 3;
export const LOCKED_MESSAGE =
  "Your account is locked after 3 unsuccessful sign-in attempts. Reset your password, or contact support@vivitelematics.com to unlock it.";

/** Failure counts without a lock fade after a day so old typos don't add up. */
const FAILURE_WINDOW_SECONDS = 24 * 60 * 60;

export type LockKv = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds?: number): Promise<unknown>;
  delete(key: string): Promise<unknown>;
};

export type LockRecord = { failures: number; lockedAt: string | null; lastFailureAt: string | null };

export const loginLockKey = (email: string) => `auth:login-lock:${String(email ?? "").trim().toLowerCase()}`;

export function parseLockRecord(raw: string | null): LockRecord {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      failures: Math.max(0, Number(parsed?.failures ?? 0) || 0),
      lockedAt: parsed?.lockedAt ? String(parsed.lockedAt) : null,
      lastFailureAt: parsed?.lastFailureAt ? String(parsed.lastFailureAt) : null
    };
  } catch {
    return { failures: 0, lockedAt: null, lastFailureAt: null };
  }
}

export async function readLoginLock(kv: LockKv, email: string): Promise<LockRecord> {
  return parseLockRecord(await kv.get(loginLockKey(email)));
}

export function isLocked(record: LockRecord) {
  return Boolean(record.lockedAt);
}

/** Count one wrong password. Returns whether the account is now locked and how many tries remain. */
export async function recordFailedSignin(kv: LockKv, email: string, nowIso = new Date().toISOString()) {
  const current = await readLoginLock(kv, email);
  if (current.lockedAt) return { locked: true, remaining: 0, record: current };
  const failures = current.failures + 1;
  const locked = failures >= MAX_FAILED_SIGNINS;
  const record: LockRecord = { failures, lockedAt: locked ? nowIso : null, lastFailureAt: nowIso };
  // A lock stays until a reset; unlocked counts expire.
  await kv.put(loginLockKey(email), JSON.stringify(record), locked ? undefined : FAILURE_WINDOW_SECONDS);
  return { locked, remaining: Math.max(0, MAX_FAILED_SIGNINS - failures), record };
}

/** Correct password on an unlocked account, or a completed password reset. */
export async function clearLoginLock(kv: LockKv, email: string) {
  await kv.delete(loginLockKey(email));
}

export function wrongPasswordMessage(remaining: number) {
  if (remaining <= 0) return LOCKED_MESSAGE;
  return `Incorrect email or password. ${remaining} attempt${remaining === 1 ? "" : "s"} left before the account is locked.`;
}
