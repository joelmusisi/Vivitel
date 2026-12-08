/**
 * Limits how many calls run at once in one Worker copy.
 *
 * A cancelled request (page closed or reloaded) stops without running its `finally`, so a place may never be
 * given back. Every place is therefore a lease that ends by itself. Waiting requests look for a free place with
 * their own timer: one request must not depend on another one to wake it.
 */
export type LeasePoolOptions = { max: number; leaseMs: number; waitMs: number; pollMs?: number };

export function createLeasePool(options: LeasePoolOptions) {
  const leases = new Map<symbol, number>();
  const take = (): symbol | null => {
    const now = Date.now();
    for (const [id, endsAt] of leases) if (endsAt <= now) leases.delete(id);
    if (leases.size >= options.max) return null;
    const id = Symbol("lease");
    leases.set(id, now + options.leaseMs);
    return id;
  };
  return {
    /** Returns the function that gives the place back. */
    async acquire(): Promise<() => void> {
      const giveUpAt = Date.now() + options.waitMs;
      for (;;) {
        const id = take();
        if (id) return () => void leases.delete(id);
        if (Date.now() >= giveUpAt) throw new Error("Traccar request queue timed out");
        await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 50));
      }
    }
  };
}
