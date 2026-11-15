import { describe, expect, it } from "vitest";
import {
  LOCKED_MESSAGE,
  clearLoginLock,
  isLocked,
  readLoginLock,
  recordFailedSignin,
  wrongPasswordMessage,
  type LockKv
} from "./loginLockout";

const memoryKv = () => {
  const store = new Map<string, { value: string; ttl?: number }>();
  const kv: LockKv = {
    get: async (k) => store.get(k)?.value ?? null,
    put: async (k, v, ttl) => void store.set(k, { value: v, ttl }),
    delete: async (k) => void store.delete(k)
  };
  return { kv, store };
};

describe("sign-in lockout", () => {
  it("locks on the 3rd consecutive failure and stays locked", async () => {
    const { kv, store } = memoryKv();
    expect((await recordFailedSignin(kv, "Ann@Client.test")).remaining).toBe(2);
    expect((await recordFailedSignin(kv, "ann@client.test")).remaining).toBe(1);
    const third = await recordFailedSignin(kv, "ann@client.test");
    expect(third.locked).toBe(true);
    expect(isLocked(await readLoginLock(kv, "ann@client.test"))).toBe(true);
    // The lock has no expiry; unlocked counts fade after a day.
    expect(store.get("auth:login-lock:ann@client.test")?.ttl).toBeUndefined();
    expect((await recordFailedSignin(kv, "ann@client.test")).locked).toBe(true);
  });

  it("a success or a reset clears the count", async () => {
    const { kv, store } = memoryKv();
    await recordFailedSignin(kv, "bob@client.test");
    expect(store.get("auth:login-lock:bob@client.test")?.ttl).toBe(86400);
    await clearLoginLock(kv, "bob@client.test");
    expect((await readLoginLock(kv, "bob@client.test")).failures).toBe(0);
  });

  it("tells people how many tries are left, then how to unlock", () => {
    expect(wrongPasswordMessage(2)).toBe("Incorrect email or password. 2 attempts left before the account is locked.");
    expect(wrongPasswordMessage(1)).toBe("Incorrect email or password. 1 attempt left before the account is locked.");
    expect(wrongPasswordMessage(0)).toBe(LOCKED_MESSAGE);
    expect(LOCKED_MESSAGE).toContain("support@vivitelematics.com");
    expect(LOCKED_MESSAGE).toContain("Reset your password");
  });
});
