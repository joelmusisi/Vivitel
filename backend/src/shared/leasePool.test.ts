import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLeasePool } from "./leasePool";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("lease pool", () => {
  it("lets a waiting call in when a place is given back", async () => {
    const pool = createLeasePool({ max: 1, leaseMs: 30_000, waitMs: 20_000 });
    const release = await pool.acquire();
    let entered = false;
    const second = pool.acquire().then((done) => ((entered = true), done));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(entered).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(entered).toBe(true);
    (await second)();
  });

  it("recovers by itself when cancelled requests never give their places back", async () => {
    const pool = createLeasePool({ max: 6, leaseMs: 30_000, waitMs: 20_000 });
    for (let i = 0; i < 6; i += 1) await pool.acquire();
    const refused = pool.acquire().catch((error) => error.message);
    await vi.advanceTimersByTimeAsync(20_100);
    expect(await refused).toMatch(/timed out/);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pool.acquire()).resolves.toBeTypeOf("function");
  });

  it("never frees another call's place when a late call gives its own back", async () => {
    const pool = createLeasePool({ max: 1, leaseMs: 1_000, waitMs: 0 });
    const late = await pool.acquire();
    await vi.advanceTimersByTimeAsync(1_001);
    await pool.acquire();
    late();
    await expect(pool.acquire()).rejects.toThrow(/timed out/);
  });
});
